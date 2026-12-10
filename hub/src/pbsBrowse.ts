import { randomBytes } from 'node:crypto';
import { posix as path } from 'node:path';
import { Readable } from 'node:stream';
import { crc32 } from 'node:zlib';
import type { FastifyBaseLogger } from 'fastify';
import { pbsBrowse } from './db.js';
import { pbsCall, pbsOpen } from './pbs.js';
import { PbsAgentError, deletePbsToken, ensurePbsToken } from './pbsAgent.js';
import { ARCHIVE_RE, PbsMountError, groupOf, groupSnapshots, mountAclPath, sourceLabel, sourceOf } from './pbsMount.js';
import { streamErrorMessage } from './tlsApi.js';
import type { PbsAgentLink, PbsMountSource } from './types.js';

// File explorer of a backup (#365): the catalog of a .pxar archive of a snapshot is read on the API of the PBS
// (catalog, pxar-file-download), nothing is mounted. The token is volatile, like the one of a mount: DatastoreReader on
// the namespace of the group, created by the agent of the PBS when the window opens, revoked when it closes (or
// after IDLE_MS without use, or at the next sweep after a restart of the hub: its id is kept in Mongo until revoked).
// For quick looks: a few files, small. Anything big goes through the mount (pbsMount.ts).

export class PbsBrowseError extends Error {}

export const BROWSE_USER = 'homelab-browse@pbs';
export const MAX_SESSIONS = 5;
export const IDLE_MS = 10 * 60_000;
export const LIST_LIMIT = 500; // entries returned for a directory (the rest: filter, or open a subdirectory)
export const MAX_FILES = 100;
export const MAX_BYTES = 100 << 20; // all the files of one download

interface Session {
  id: string;
  userId: string;
  source: PbsMountSource;
  groupId: string;
  store: string;
  ns: string;
  type: string;
  backupId: string;
  link: PbsAgentLink;
  tokenId: string;
  tokenSecret: string;
  conn: { url: string; fingerprint: string; tokenId: string; tokenSecret: string };
  lastUsed: number;
}

const sessions = new Map<string, Session>();

export type BrowseEntry = { name: string; kind: 'dir' | 'file' | 'link' | 'other'; size: number | null; mtime: number | null };

interface ApiCatalogEntry {
  filepath?: string; // base64
  text?: string;
  type?: string;
  size?: number;
  mtime?: number;
}

const KINDS: Record<string, BrowseEntry['kind']> = { d: 'dir', f: 'file', l: 'link', h: 'file' };

// The directory entries of the catalog as the window shows them: dirs first, then by name; filtered by a part of
// the name; at most `limit` of them (matched: how many there were before the cut).
export function shapeEntries(list: ApiCatalogEntry[], q = '', limit = LIST_LIMIT) {
  const needle = q.trim().toLowerCase();
  const all: BrowseEntry[] = list.map((e) => {
    const name = e.text ?? (e.filepath ? path.basename(Buffer.from(e.filepath, 'base64').toString('utf8')) : '');
    return { name, kind: KINDS[e.type ?? ''] ?? 'other', size: typeof e.size === 'number' ? e.size : null, mtime: typeof e.mtime === 'number' ? e.mtime : null };
  });
  const kept = all.filter((e) => e.name && (!needle || e.name.toLowerCase().includes(needle)));
  kept.sort((a, b) => Number(b.kind === 'dir') - Number(a.kind === 'dir') || a.name.localeCompare(b.name, 'fr', { numeric: true }));
  return { entries: kept.slice(0, limit), total: all.length, matched: kept.length };
}

// A path inside an archive as the window sends it: absolute, normalized, no ".." and no control character.
export function cleanPath(p: unknown): string {
  if (typeof p !== 'string' || !p.startsWith('/') || p.length > 4096 || /[\0-\x1f\x7f]/.test(p)) throw new PbsBrowseError('chemin invalide');
  if (p.split('/').includes('..')) throw new PbsBrowseError('chemin invalide');
  const n = path.normalize(p).replace(/(.)\/+$/, '$1');
  return n;
}

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

function sessionOf(id: string, userId: string): Session {
  const s = sessions.get(id);
  if (!s || s.userId !== userId) throw new PbsBrowseError('exploration expirée : la rouvrir');
  s.lastUsed = Date.now();
  return s;
}

function snapshotQuery(s: Session, time: number, archive: string, p: string) {
  if (!Number.isInteger(time) || time <= 0) throw new PbsBrowseError('snapshot invalide');
  if (!ARCHIVE_RE.test(archive)) throw new PbsBrowseError('archive invalide');
  return new URLSearchParams({
    'backup-type': s.type,
    'backup-id': s.backupId,
    'backup-time': String(time),
    ...(s.ns ? { ns: s.ns } : {}),
    // the catalog holds the archives at its root: /<archive>/<path in the archive>
    filepath: b64(`/${archive}${p === '/' ? '' : p}`),
  });
}

const datastorePath = (s: Session, call: 'catalog' | 'pxar-file-download') => `/admin/datastore/${encodeURIComponent(s.store)}/${call}`;

const reason = (err: unknown) => (err instanceof PbsAgentError || err instanceof PbsMountError || err instanceof PbsBrowseError ? err.message : (err as Error).message);

// --- open / close ----------------------------------------------------------------------------

export async function openBrowse(input: { source: PbsMountSource; groupId: string }, userId: string) {
  const src = await sourceOf(input.source);
  const g = await groupOf(input.source, input.groupId);
  const snapshots = await groupSnapshots(input.source, input.groupId);
  if (!snapshots.some((s) => s.archives.some((a) => !a.encrypted))) throw new PbsBrowseError(snapshots.length ? 'toutes les archives sont chiffrées : leur contenu n’est pas lisible sans la clé' : 'aucun snapshot à explorer');
  if (sessions.size >= MAX_SESSIONS) throw new PbsBrowseError('trop d’explorations ouvertes : en fermer une');
  const store = src.storeOf(g);
  const tokenId = `${BROWSE_USER}!b${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
  // recorded before the token exists: whatever happens next, a sweep revokes it
  await pbsBrowse.insertOne({ _id: tokenId, link: src.link, createdAt: new Date() });
  try {
    const token = await ensurePbsToken(src.link, tokenId, [{ path: mountAclPath(store, g.ns), role: 'DatastoreReader' }]);
    const id = randomBytes(16).toString('hex');
    sessions.set(id, {
      id,
      userId,
      source: input.source,
      groupId: input.groupId,
      store,
      ns: g.ns,
      type: g.type,
      backupId: g.backupId,
      link: src.link,
      tokenId,
      tokenSecret: token.tokenSecret,
      conn: { url: src.url, fingerprint: src.fingerprint, tokenId, tokenSecret: token.tokenSecret },
      lastUsed: Date.now(),
    });
    return { session: id, label: g.managed?.name ?? g.comment ?? g.backupId, store, ns: g.ns, source: input.source, sourceLabel: sourceLabel[input.source], snapshots };
  } catch (err) {
    void revoke(tokenId, src.link).catch(() => {});
    throw new PbsBrowseError(`exploration impossible : ${reason(err)}`);
  }
}

// Revokes the token (the record stays when it cannot be done now: the sweep tries again).
async function revoke(tokenId: string, link: PbsAgentLink) {
  await deletePbsToken(link, tokenId);
  await pbsBrowse.deleteOne({ _id: tokenId });
}

export async function closeBrowse(id: string, userId: string, log?: FastifyBaseLogger) {
  const s = sessions.get(id);
  if (!s || s.userId !== userId) return;
  sessions.delete(id);
  try {
    await revoke(s.tokenId, s.link);
  } catch (err) {
    log?.warn({ err, token: s.tokenId }, 'token of the explorer not revoked now: left to the sweep');
  }
}

// Every minute: idle explorations closed, tokens of no open exploration (hub restarted, failed revocation) revoked.
export async function sweepBrowse(log?: FastifyBaseLogger, now = Date.now()) {
  for (const s of [...sessions.values()]) if (now - s.lastUsed > IDLE_MS) await closeBrowse(s.id, s.userId, log);
  const open = new Set([...sessions.values()].map((s) => s.tokenId));
  for (const rec of await pbsBrowse.find({}).toArray()) {
    if (open.has(rec._id)) continue;
    // a token being created (recorded, not yet in a session): left alone for a few minutes
    if (now - rec.createdAt.getTime() < 5 * 60_000) continue;
    try {
      await revoke(rec._id, rec.link);
      log?.info({ token: rec._id }, 'token of the explorer revoked');
    } catch (err) {
      log?.warn({ err, token: rec._id }, 'token of the explorer not revoked');
    }
  }
}

export function startBrowseSweeper(log: FastifyBaseLogger) {
  const run = () => sweepBrowse(log).catch((err) => log.warn({ err }, 'sweep of the explorer tokens failed'));
  const first = setTimeout(run, 20_000);
  const timer = setInterval(run, 60_000);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}

// --- listing ---------------------------------------------------------------------------------

async function catalog(s: Session, time: number, archive: string, dir: string) {
  const q = snapshotQuery(s, time, archive, dir);
  try {
    return await pbsCall<ApiCatalogEntry[]>(s.conn, 'GET', `${datastorePath(s, 'catalog')}?${q}`, undefined, 'DatastoreReader', 90_000);
  } catch (err) {
    throw new PbsBrowseError(`lecture du catalogue impossible : ${reason(err)}`);
  }
}

export async function listDir(id: string, userId: string, input: { time: number; archive: string; path: string; q?: string }) {
  const s = sessionOf(id, userId);
  const dir = cleanPath(input.path);
  return { path: dir, ...shapeEntries(await catalog(s, input.time, input.archive, dir), input.q) };
}

// --- download --------------------------------------------------------------------------------

// Zip without compression, streamed (data descriptors: sizes and CRC known after each file).
const DOS_EPOCH = 1980;
function dosTime(sec: number | null) {
  const d = new Date((sec ?? Date.now() / 1000) * 1000);
  const y = Math.max(DOS_EPOCH, d.getUTCFullYear());
  return { time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1), date: ((y - DOS_EPOCH) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate() };
}

function u16(n: number) {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
}
function u32(n: number) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
}

export async function* zipStream(files: { name: string; mtime: number | null; open: () => Promise<AsyncIterable<Buffer>> }[]) {
  const central: Buffer[] = [];
  let offset = 0;
  const emit = (b: Buffer) => {
    offset += b.length;
    return b;
  };
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const { time, date } = dosTime(f.mtime);
    const start = offset;
    // flags: bit 3 (sizes after the data), bit 11 (names in UTF-8)
    yield emit(Buffer.concat([u32(0x04034b50), u16(20), u16(0x0808), u16(0), u16(time), u16(date), u32(0), u32(0), u32(0), u16(name.length), u16(0), name]));
    let crc = 0;
    let size = 0;
    for await (const chunk of await f.open()) {
      crc = crc32(chunk, crc);
      size += chunk.length;
      yield emit(chunk);
    }
    yield emit(Buffer.concat([u32(0x08074b50), u32(crc), u32(size), u32(size)]));
    central.push(Buffer.concat([u32(0x02014b50), u16(20), u16(20), u16(0x0808), u16(0), u16(time), u16(date), u32(crc), u32(size), u32(size), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(start), name]));
  }
  const cd = Buffer.concat(central);
  yield Buffer.concat([cd, u32(0x06054b50), u16(0), u16(0), u16(central.length), u16(central.length), u32(cd.length), u32(offset), u16(0)]);
}

// Which of these files the snapshot does not have as files (the directory or the file is gone, or it became a directory
// or a link), and the size of the ones it has: the window shows it when another snapshot is chosen.
export async function checkPaths(id: string, userId: string, input: { time: number; archive: string; paths: string[] }) {
  const s = sessionOf(id, userId);
  const paths = [...new Set(input.paths.map(cleanPath))];
  if (paths.length > MAX_FILES * 2) throw new PbsBrowseError('trop de chemins');
  const dirs = new Map<string, Promise<ApiCatalogEntry[] | null>>();
  const missing: string[] = [];
  const sizes: Record<string, number> = {};
  for (const p of paths) {
    const dir = path.dirname(p);
    // a directory the snapshot does not have makes the PBS answer an error: its files are missing
    if (!dirs.has(dir)) dirs.set(dir, catalog(s, input.time, input.archive, dir).catch(() => null));
    const e = (await dirs.get(dir)!)?.find((x) => (x.text ?? '') === path.basename(p));
    if (!e || KINDS[e.type ?? ''] !== 'file') missing.push(p);
    else sizes[p] = e.size ?? 0;
  }
  return { missing, sizes };
}

export interface BrowseDownload {
  stream: Readable;
  filename: string;
  contentType: string;
  size: number | null;
  files: number;
  bytes: number;
}

export async function downloadFiles(id: string, userId: string, input: { time: number; archive: string; paths: string[] }): Promise<BrowseDownload> {
  const s = sessionOf(id, userId);
  const paths = [...new Set(input.paths.map(cleanPath))];
  if (!paths.length) throw new PbsBrowseError('aucun fichier choisi');
  if (paths.length > MAX_FILES) throw new PbsBrowseError(`trop de fichiers (${paths.length}) : ${MAX_FILES} au plus`);
  // each one looked up in the catalog of its directory: a file (not a directory or a link), its size known
  const dirs = new Map<string, Promise<ApiCatalogEntry[]>>();
  const files: { path: string; size: number; mtime: number | null }[] = [];
  for (const p of paths) {
    const dir = path.dirname(p);
    if (!dirs.has(dir)) dirs.set(dir, catalog(s, input.time, input.archive, dir));
    const e = (await dirs.get(dir)!).find((x) => (x.text ?? '') === path.basename(p));
    if (!e) throw new PbsBrowseError(`introuvable dans ce snapshot : ${p}`);
    if (KINDS[e.type ?? ''] !== 'file') throw new PbsBrowseError(`${p} n’est pas un fichier : seuls les fichiers se téléchargent`);
    files.push({ path: p, size: e.size ?? 0, mtime: e.mtime ?? null });
  }
  const bytes = files.reduce((n, f) => n + f.size, 0);
  if (bytes > MAX_BYTES) throw new PbsBrowseError(`${(bytes / (1 << 20)).toFixed(0)} Mo à télécharger : ${MAX_BYTES >> 20} Mo au plus, pour plus gros utiliser le montage d’un snapshot`);

  const fetchFile = async (f: { path: string }) => {
    const q = snapshotQuery(s, input.time, input.archive, f.path);
    const r = await pbsOpen(s.conn, `${datastorePath(s, 'pxar-file-download')}?${q}`, 60_000);
    if (r.status !== 200) throw new PbsBrowseError(`téléchargement refusé par le PBS (HTTP ${r.status})${await streamErrorMessage(r.res)}`);
    return r;
  };
  if (files.length === 1) {
    const r = await fetchFile(files[0]);
    return { stream: r.res, filename: path.basename(files[0].path), contentType: 'application/octet-stream', size: files[0].size, files: 1, bytes };
  }
  const gen = zipStream(
    files.map((f) => ({
      name: f.path.replace(/^\/+/, ''),
      mtime: f.mtime,
      open: async () => {
        const r = await fetchFile(f);
        return (async function* () {
          try {
            for await (const c of r.res) yield c as Buffer;
          } finally {
            r.abort();
          }
        })();
      },
    })),
  );
  return { stream: Readable.from(gen), filename: `${s.backupId}-${input.time}.zip`, contentType: 'application/zip', size: null, files: files.length, bytes };
}

