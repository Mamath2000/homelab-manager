import { ObjectId } from 'mongodb';
import { isOnline, sendToAgent } from './agents.js';
import { defaultClientImage } from './agentBinaries.js';
import { parseCalendar, validTimeZone } from './calendar.js';
import { sha256 } from './crypto.js';
import { backupJobs, backups, hosts, jobs } from './db.js';
import { publish } from './events.js';
import { jobDto } from './jobs.js';
import { groupKey, loadPbsSettings, pollPbs, retryAfterMin } from './pbs.js';
import { isSealed, open, seal } from './secrets.js';
import type { BackupArchive, BackupDoc, BackupJobDoc, BackupJobKind, DatabaseDump, DumpInfo, HostDoc, JobDoc, PbsSettings } from './types.js';
import { databasePasswordAad, openCredential } from './storedSecrets.js';

// Backups of directories defined here and run by the agent of each host with proxmox-backup-client:
// the hub sends the whole definition of a host (backup_sync) whenever it changes and at each
// connection; the agent schedules the runs by itself and reports each result (backup_result), which
// the hub acknowledges. The hub creates the job, so it knows the group it writes on the PBS: that
// group is attached to the host by construction.

// Default time zone of the backup jobs: the one of the hub (TZ of the container), else Europe/Paris.
export const DEFAULT_TIMEZONE = process.env.TZ && validTimeZone(process.env.TZ) ? process.env.TZ : 'Europe/Paris';
// namespace of the backups of the hosts: the only one their token may write (see pbsAgent.ts)
export const HOSTS_NS = 'Hosts';

export const ARCHIVE_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const BACKUP_ID_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;
export const STORE_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;
export const NS_RE = /^([A-Za-z0-9_][A-Za-z0-9._-]{0,31})(\/[A-Za-z0-9_][A-Za-z0-9._-]{0,31}){0,7}$/;
export const IMAGE_RE = /^[a-z0-9][a-z0-9._/-]*(:[A-Za-z0-9._-]+)?(@sha256:[0-9a-f]{64})?$/;
export const DB_NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,47}$/;
export const CONTAINER_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
export const MONGO_USER_RE = /^[A-Za-z0-9][A-Za-z0-9_.@-]{0,127}$/;
// the agent empties sub-directories of the work directory: never under these
const FORBIDDEN_WORK_ROOTS = ['/proc', '/sys', '/dev', '/run', '/boot', '/etc', '/usr', '/bin', '/sbin', '/lib', '/lib64'];

export interface JobInput {
  name: string;
  archives: BackupArchive[];
  excludes: string[];
  store: string;
  ns?: string; // ignored: always HOSTS_NS
  backupId?: string; // creation only
  schedule: string; // ignored when connectEveryDays is set
  connectEveryDays?: number; // run on connection of the agent, at most every N days (1 to 365), instead of the schedule
  timezone?: string; // ignored: the time zone of the hub at creation
  enabled: boolean;
  kind?: BackupJobKind; // absent: directories
  database?: DatabaseDump | null; // postgres, mongodb
}

// Absolute, normalised path, without ':' (separator of the archive spec and of docker volumes).
export function validPath(p: string) {
  if (!p.startsWith('/') || /[:\n\0]/.test(p)) return false;
  const parts = p.split('/').slice(1);
  if (p !== '/' && parts.some((x) => x === '' || x === '.' || x === '..')) return false;
  return true;
}

// Windows (backup_windows.go): absolute path on a drive letter, normalised (VSS works on local volumes only).
export function validWindowsPath(p: string) {
  if (!/^[A-Za-z]:\\/.test(p) || /[\n\0/]/.test(p)) return false;
  const parts = p.slice(3).split('\\');
  if (p.length > 3 && parts.some((x) => x === '' || x === '.' || x === '..')) return false;
  return true;
}

// longest delay between two runs on connection
export const MAX_CONNECT_DAYS = 365;

// most dumps kept on the host (maxKeep in agent/database.go)
export const MAX_KEEP = 30;

export type DatabaseKind = 'postgres' | 'mongodb' | 'nextcloud';
// nextcloud: jobs of the Nextcloud AIO plugin (nextcloud.ts), dumps and config prepared by the agent
export const isDatabaseKind = (k: BackupJobKind | undefined): k is DatabaseKind => k === 'postgres' || k === 'mongodb' || k === 'nextcloud';

// Kind and database settings of a stored job, the first form (prepare, cleanup) included.
export function jobKind(j: Pick<BackupJobDoc, 'kind' | 'prepare'>): BackupJobKind {
  return j.kind ?? j.prepare?.type ?? 'directories';
}
export function jobDatabase(j: Pick<BackupJobDoc, 'kind' | 'database' | 'prepare'>): DatabaseDump | null {
  const kind = jobKind(j);
  if (!isDatabaseKind(kind)) return null;
  const legacy = j.prepare && { ...j.prepare, keep: typeof j.prepare.keep === 'number' ? j.prepare.keep : j.prepare.cleanup ? 0 : 1 };
  return normDatabase(kind, j.database ?? legacy ?? null);
}

// Only the fields of its kind.
export function normDatabase(kind: BackupJobKind, d: DatabaseDump | null | undefined): DatabaseDump | null {
  if (!d || !isDatabaseKind(kind)) return null;
  const base = { databases: d.databases.map((x) => x.trim()).filter(Boolean), workDir: d.workDir.trim(), keep: d.keep };
  if (kind === 'nextcloud') return { mode: d.mode, ...base, databases: [] };
  return kind === 'postgres'
    ? { mode: d.mode, ...base }
    : {
        container: d.container?.trim() ?? '',
        ...(d.username?.trim() ? { username: d.username.trim() } : {}),
        ...(d.password ? { password: d.password } : {}),
        ...(d.authSource?.trim() ? { authSource: d.authSource.trim() } : {}),
        ...base,
      };
}

export function keepDatabasePassword(next: DatabaseDump | null, current: DatabaseDump | null | undefined) {
  if (
    next &&
    current?.password &&
    !next.password &&
    next.username === current.username &&
    (next.authSource || 'admin') === (current.authSource || 'admin')
  ) {
    return { ...next, password: current.password };
  }
  return next;
}

export function sealDatabasePassword(database: DatabaseDump | null, id: ObjectId | string): DatabaseDump | null {
  if (!database?.password || isSealed(database.password)) return database;
  return { ...database, password: seal(database.password, databasePasswordAad(id)) };
}

export function rebindDatabasePassword(database: DatabaseDump | null, from: ObjectId | string, to: ObjectId | string) {
  if (!database?.password || from.toString() === to.toString()) return database;
  const password = open(database.password, databasePasswordAad(from));
  return { ...database, password: seal(password, databasePasswordAad(to)) };
}

export function agentDatabase(j: BackupJobDoc, kind: BackupJobKind): DatabaseDump | null {
  const database = jobDatabase(j);
  if (kind !== 'mongodb' || !database?.password) return database;
  return { ...database, password: open(database.password, databasePasswordAad(j._id)) };
}

function publicDatabase(kind: BackupJobKind, database: DatabaseDump | null): DatabaseDump | null {
  if (kind !== 'mongodb' || !database) return database;
  const { password: _password, ...safe } = database;
  return safe;
}

// Archives of a database job, one per dump (sub-directory of workDir): same as dumpArchives in agent/database.go.
export function dumpArchives(kind: DatabaseKind, d: DatabaseDump): BackupArchive[] {
  const names =
    kind === 'nextcloud'
      ? d.mode === 'config'
        ? ['nc-config']
        : ['pg-globals', 'pg-nextcloud']
      : kind === 'postgres'
        ? d.mode === 'cluster'
          ? ['pg-cluster']
          : ['pg-globals', ...d.databases.map((x) => `pg-${x}`)]
        : d.databases.map((x) => `mongo-${x}`);
  return names.map((name) => ({ name, path: `${d.workDir}/${name}` }));
}

// Error message, or null. Same rules as validateDatabaseSettings in agent/database.go; chosen false: the
// listing of the databases of the server, before any is chosen.
export function checkDatabase(kind: DatabaseKind, d: DatabaseDump, chosen = true): string | null {
  const w = d.workDir;
  if (!validPath(w) || w.split('/').length < 3) return 'répertoire de travail invalide (absolu, au moins deux niveaux, ex. /mnt/backup)';
  if (FORBIDDEN_WORK_ROOTS.some((r) => w === r || w.startsWith(`${r}/`))) return `répertoire de travail interdit sous ${w.split('/').slice(0, 2).join('/')}`;
  if (!Number.isInteger(d.keep) || d.keep < 0 || d.keep > MAX_KEEP) return `dumps gardés sur l'hôte : 0 à ${MAX_KEEP}`;
  const seen = new Set<string>();
  for (const x of d.databases) {
    if (!DB_NAME_RE.test(x)) return `nom de base invalide : ${x} (lettres, chiffres, - et _)`;
    if (seen.has(x)) return `base en double : ${x}`;
    seen.add(x);
  }
  if (kind === 'mongodb') {
    if (!!d.username !== !!d.password) return 'MongoDB : user et mot de passe requis ensemble';
    if (d.username && !MONGO_USER_RE.test(d.username)) return 'MongoDB : nom d’utilisateur invalide';
    if (d.password && ((!d.password.startsWith('hmenc:v1:') && d.password.length > 1024) || /[\r\n\0]/.test(d.password))) return 'MongoDB : mot de passe invalide';
    if (d.authSource && !DB_NAME_RE.test(d.authSource)) return 'MongoDB : authSource invalide';
  } else if (d.username || d.password || d.authSource) {
    return 'les réglages d’authentification sont réservés à MongoDB';
  }
  if (kind === 'nextcloud') {
    if (d.container || d.databases.length) return 'Nextcloud : conteneurs et base trouvés sur l\'hôte';
    return d.mode === 'database' || d.mode === 'config' ? null : 'Nextcloud : mode database ou config';
  }
  if (kind === 'postgres') {
    if (d.container) return 'PostgreSQL : serveur local uniquement';
    if (d.mode === 'databases') return d.databases.length || !chosen ? null : 'PostgreSQL par base : au moins une base';
    if (d.mode === 'cluster') return d.databases.length ? 'PostgreSQL cluster : tout le cluster, pas de liste de bases' : null;
    return 'PostgreSQL : mode par base ou cluster';
  }
  if (d.mode) return 'MongoDB : pas de mode';
  if (!CONTAINER_RE.test(d.container ?? '')) return 'MongoDB : nom du conteneur invalide';
  return d.databases.length || !chosen ? null : 'MongoDB : au moins une base';
}

// What the agent sends: the directories of a directories job, the dumps of a database job.
export function jobArchives(j: Pick<JobInput, 'archives' | 'kind' | 'database'>) {
  return isDatabaseKind(j.kind) && j.database ? dumpArchives(j.kind, j.database) : j.archives;
}

// Error message, or null. Same rules as validateBackupSpec in agent/backup.go; windows: the host runs the
// directory CLI of Nimbus Backup (backup_windows.go): one directory, no exclusion, no database.
export function checkJob(j: JobInput, creating: boolean, windows = false): string | null {
  if (!j.name.trim()) return 'nom requis';
  const kind = j.kind ?? 'directories';
  if (windows) {
    if (kind !== 'directories') return 'Windows : sauvegarde de répertoires uniquement';
    if (j.archives.length !== 1) return 'Windows : un seul répertoire par sauvegarde';
    if (j.excludes.length) return "Windows : pas d'exclusion";
  }
  if (isDatabaseKind(kind)) {
    if (!j.database) return 'réglages de la base requis';
    // a database job holds its dumps only
    if (j.archives.length || j.excludes.length) return 'une sauvegarde de base ne contient que ses dumps (ni répertoire ni exclusion)';
    const err = checkDatabase(kind, j.database);
    if (err) return err;
  } else if (kind !== 'directories') {
    return 'type de sauvegarde inconnu';
  } else if (j.database) {
    return 'réglages de base sur une sauvegarde de répertoires';
  }
  if (!jobArchives(j).length) return 'au moins un répertoire';
  const names = new Set<string>();
  for (const a of jobArchives(j)) {
    if (!ARCHIVE_NAME_RE.test(a.name)) return `nom d'archive invalide : ${a.name} (lettres, chiffres, - et _)`;
    if (names.has(a.name)) return `nom d'archive en double : ${a.name}`;
    names.add(a.name);
    if (windows ? !validWindowsPath(a.path) : !validPath(a.path)) {
      return windows ? `chemin invalide : ${a.path} (absolu sur un lecteur, ex. C:\\Users\\moi\\Documents, sans « .. » ni \\ final)` : `chemin invalide : ${a.path} (absolu, sans « : », « .. » ni / final)`;
    }
  }
  for (const e of j.excludes) if (!e || e.length > 256 || /[\n\0]/.test(e)) return 'exclusion invalide';
  if (!STORE_RE.test(j.store)) return 'datastore invalide';
  if (j.ns !== undefined && j.ns !== HOSTS_NS) return `namespace fixé : ${HOSTS_NS}`;
  if (creating && !BACKUP_ID_RE.test(j.backupId ?? '')) return 'identifiant de sauvegarde invalide (lettres, chiffres, . - _)';
  if (j.connectEveryDays !== undefined) {
    if (!Number.isInteger(j.connectEveryDays) || j.connectEveryDays < 1 || j.connectEveryDays > MAX_CONNECT_DAYS) return `à la connexion : un délai de 1 à ${MAX_CONNECT_DAYS} jours`;
  } else if (!parseCalendar(j.schedule)) {
    return 'planification non reconnue (ex. 03:00, sun 01:00, mon..fri 22:30, daily)';
  }
  if (j.timezone && !validTimeZone(j.timezone)) return 'fuseau horaire inconnu';
  return null;
}

// host:port of the PBS for the repository of the client
export function pbsServer(pbs: Pick<PbsSettings, 'url'>) {
  const u = new URL(pbs.url);
  return `${u.hostname}:${u.port || '8007'}`;
}

// The PBS the agent of a host checks against its local policy (policy.go, pbsAllowed): the fingerprint of the
// main PBS, or its address when its certificate is of a public CA. null: no PBS for this host.
export function expectedPbsPin(host: Pick<HostDoc, 'accessNetwork'>, pbs: Pick<PbsSettings, 'url' | 'tailscaleUrl' | 'fingerprint'>): string | null {
  const url = host.accessNetwork === 'tailscale' ? pbs.tailscaleUrl ?? '' : pbs.url;
  if (!url) return null;
  return pbs.fingerprint ? pbs.fingerprint.trim().toUpperCase() : `server ${pbsServer({ url })}`;
}

// The agent will refuse the main PBS: absent from backup.pbsFingerprints, or another PBS pinned. Unlocking is done
// on the host only (the hub cannot change the policy).
export function pbsPinRefused(host: Pick<HostDoc, 'accessNetwork' | 'policy'>, pbs: Pick<PbsSettings, 'url' | 'tailscaleUrl' | 'fingerprint'>): boolean {
  const p = host.policy;
  const fp = expectedPbsPin(host, pbs);
  if (!p || !fp) return false;
  if (p.pbsFingerprints.length) return !p.pbsFingerprints.includes(fp);
  return p.pinPbs && !!p.pinnedPbs && p.pinnedPbs !== fp;
}

// An agent too old for database jobs would back up nothing: such jobs are held back until it is
// updated (shown as not applied).
export function heldBack(host: Pick<HostDoc, 'capabilities'>, j: Pick<BackupJobDoc, 'kind' | 'prepare' | 'connectEveryDays'>) {
  const kind = jobKind(j);
  const caps = host.capabilities ?? [];
  // an agent that does not know jobs on connection would refuse the whole definition (no schedule)
  if (j.connectEveryDays && !caps.includes('backup_connect')) return true;
  // an agent that does not know the kind would refuse the whole definition
  if (kind === 'nextcloud') return !caps.includes('backup_nextcloud');
  return isDatabaseKind(kind) && !caps.includes('backup_database');
}

// Definition sent to the agent: empty (no job) when there is nothing to run, so that it stops.
export function buildSpec(host: Pick<HostDoc, 'pbsCredential' | 'capabilities' | 'accessNetwork' | 'backupClientPath'>, list: BackupJobDoc[], pbs: PbsSettings) {
  // the hosts of the Tailscale access network reach the PBS at its own address
  const url = host.accessNetwork === 'tailscale' ? pbs.tailscaleUrl ?? '' : pbs.url;
  const usable = !!host.pbsCredential && !!url;
  const credential = openCredential(host.pbsCredential);
  const body = {
    server: usable ? pbsServer({ url }) : '',
    fingerprint: pbs.fingerprint,
    tokenId: usable ? host.pbsCredential!.tokenId : '',
    tokenSecret: usable ? credential!.tokenSecret : '',
    image: pbs.clientImage || defaultClientImage(),
    // Windows: the CLI installed by hand; only when set, so that the hashes of the other hosts do not change
    ...(host.backupClientPath ? { clientPath: host.backupClientPath } : {}),
    // second pass of a failed run; only when set and known to the agent, so that the other hashes do not change
    ...(usable && retryAfterMin(pbs) > 0 && (host.capabilities ?? []).includes('backup_retry') ? { retryAfterMin: retryAfterMin(pbs) } : {}),
    jobs: usable
      ? list.filter((j) => !heldBack(host, j)).map((j) => {
          const kind = jobKind(j);
          const db = isDatabaseKind(kind);
          return {
            id: j._id.toHexString(),
            name: j.name,
            archives: db ? [] : j.archives,
            excludes: db ? [] : j.excludes,
            store: j.store,
            ns: j.ns,
            backupId: j.backupId,
            schedule: j.connectEveryDays ? '' : j.schedule,
            tz: j.timezone,
            enabled: j.enabled,
            // only when set: the hashes of the other jobs do not change
            ...(j.connectEveryDays ? { connectEveryDays: j.connectEveryDays } : {}),
            // database jobs only: the definitions (and hashes) of the directories jobs do not change
            ...(db ? { kind, database: agentDatabase(j, kind) } : {}),
          };
        })
      : [],
  };
  // the hash covers the secret too: a new token is a new definition
  return { hash: sha256(JSON.stringify(body)), ...body };
}

// Sends its definition to the agent of a host, when connected and able to back up.
export async function syncHost(hostId: ObjectId) {
  const host = await hosts.findOne({ _id: hostId });
  // backup_setup: an agent that takes definitions (it may not have the client yet: the image to use)
  const caps = host?.capabilities ?? [];
  if (!host || !(caps.includes('backup_setup') || caps.includes('backup')) || !isOnline(hostId.toHexString())) return false;
  const spec = buildSpec(host, await backupJobs.find({ hostId }).toArray(), await loadPbsSettings());
  return sendToAgent(hostId.toHexString(), { type: 'backup_sync', backup: spec });
}

export async function syncAll() {
  for (const h of await hosts.find({ capabilities: { $in: ['backup', 'backup_setup'] } }, { projection: { _id: 1 } }).toArray()) await syncHost(h._id);
}

// State of the PBS client of a host, from the capabilities of its agent.
export function clientState(caps: string[] = []) {
  return {
    // cli: the directory CLI of a Windows host, at the path set on the host
    mode: caps.includes('backup:native') ? ('native' as const) : caps.includes('backup:docker') ? ('docker' as const) : caps.includes('backup:cli') ? ('cli' as const) : null,
    install: (['apt', 'docker'] as const).filter((m) => caps.includes(`backup_install:${m}`)),
    // database jobs: kinds the agent found usable here (null: agent to update)
    databases: caps.includes('backup_database') ? (['postgres', 'mongodb'] as const).filter((t) => caps.includes(`backup_database:${t}`)) : null,
    // Nextcloud AIO plugin: the agent knows its jobs and the instance runs on the host
    nextcloud: caps.includes('backup_nextcloud') && caps.includes('backup_database:nextcloud'),
    // size estimate of the directories of a job form (agent to update when false)
    estimate: caps.includes('backup_estimate'),
    // agent that knows about backups at all (older ones: to update)
    supported: caps.includes('backup_setup') || caps.includes('backup'),
  };
}

// Hash of the definition the hub would send now, to tell whether the agent applied it.
export async function currentHash(host: HostDoc) {
  return buildSpec(host, await backupJobs.find({ hostId: host._id }).toArray(), await loadPbsSettings()).hash;
}

export async function onSynced(hostId: ObjectId, hash: string | undefined, error: string | undefined) {
  await hosts.updateOne({ _id: hostId }, { $set: { backupSync: { hash: error ? '' : (hash ?? ''), at: new Date(), error: error || null } } });
  await refreshManaged();
  publish('backups', {});
}

interface AgentResult {
  id: string;
  jobId: string;
  runId?: string;
  trigger: string;
  start: number;
  end: number;
  ok: boolean;
  error?: string;
  log: string;
  dumps?: unknown;
}

// Sizes of the dumps reported by the agent: kept only when well formed.
export function dumpsOf(v: unknown): DumpInfo[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : -1);
  const out = v
    .filter((d) => d && typeof d.archive === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(d.archive))
    .slice(0, 60)
    .map((d) => ({ archive: d.archive as string, ...(typeof d.database === 'string' && d.database ? { database: d.database as string } : {}), dbSize: num(d.dbSize), dumpSize: num(d.dumpSize) }));
  return out.length ? out : undefined;
}

// After a successful run, the PBS verifies the new snapshot when its datastore has verify-new: read
// again a little later, the poll right after the run comes before the verification ends.
const REPOLL_AFTER = [2 * 60_000, 10 * 60_000];

// Error of a failed run: the last "Error: …" line of the client, more telling than its exit code.
export function runError(r: Pick<AgentResult, 'ok' | 'error' | 'log'>) {
  if (r.ok) return null;
  const lines = r.log.split('\n').map((l) => l.trim()).filter((l) => /^Error: /.test(l));
  return lines.length ? lines[lines.length - 1].slice(7) : (r.error ?? 'échec');
}

export function isResult(r: unknown): r is AgentResult {
  const x = r as AgentResult;
  return (
    !!x &&
    typeof x.id === 'string' &&
    /^[0-9a-f]{32}$/.test(x.id) &&
    typeof x.jobId === 'string' &&
    typeof x.start === 'number' &&
    typeof x.end === 'number' &&
    typeof x.ok === 'boolean' &&
    typeof x.log === 'string'
  );
}

// Result of a run reported by the agent: recorded as a job (Activité) and as the last run of the
// backup job, then acknowledged so that the agent forgets it. A result received twice (lost ack)
// is recorded once.
export async function onResult(host: HostDoc, r: AgentResult) {
  const ack = () => sendToAgent(host._id.toHexString(), { type: 'backup_result_ack', reqId: r.id });
  if (!ObjectId.isValid(r.jobId)) return ack();
  const bj = await backupJobs.findOne({ _id: new ObjectId(r.jobId), hostId: host._id });
  if (!bj) return ack(); // job deleted meanwhile
  const status = r.ok ? 'success' : 'failed';
  const error = runError(r);
  const log = r.log.slice(-64 * 1024);
  let jobId: ObjectId | null = null;
  if (r.runId && ObjectId.isValid(r.runId)) {
    // run on demand: its job exists, possibly closed by a disconnection meanwhile
    jobId = new ObjectId(r.runId);
    const updated = await jobs.findOneAndUpdate(
      { _id: jobId, hostId: host._id, action: 'backup_run' },
      { $set: { status, exitCode: r.ok ? 0 : 1, error: error || undefined, finishedAt: new Date(r.end) } },
      { returnDocument: 'after' },
    );
    if (updated) publish('job', jobDto(updated));
  } else if (!(await jobs.findOne({ resultId: r.id } as never))) {
    const doc: JobDoc & { resultId: string } = {
      _id: new ObjectId(),
      hostId: host._id,
      hostName: host.name,
      action: 'backup_run',
      packages: [],
      backupJobId: bj._id,
      backupJobName: bj.name,
      trigger: r.trigger === 'retry' ? 'retry' : 'schedule',
      status,
      createdAt: new Date(r.start),
      finishedAt: new Date(r.end),
      exitCode: r.ok ? 0 : 1,
      ...(error ? { error } : {}),
      log,
      resultId: r.id,
    };
    await jobs.insertOne(doc);
    jobId = doc._id;
    publish('job', jobDto(doc));
  }
  if (!bj.lastRun || r.start >= bj.lastRun.start) {
    const dumps = dumpsOf(r.dumps);
    await backupJobs.updateOne({ _id: bj._id }, { $set: { lastRun: { start: r.start, end: r.end, ok: r.ok, error, trigger: r.trigger, jobId, ...(dumps ? { dumps } : {}) } } });
  }
  ack();
  await refreshManaged();
  publish('backups', {});
  // the new snapshot is on the PBS: read it now rather than at the next poll
  if (r.ok) {
    pollPbs().catch(() => {});
    for (const ms of REPOLL_AFTER) setTimeout(() => pollPbs().catch(() => {}), ms).unref();
  }
}

// Groups written by the backup jobs: attached to their host (placeholder until the first snapshot),
// with what the state needs (schedule, last run, definition applied by the agent).
export async function refreshManaged() {
  const list = await backupJobs.find().toArray();
  const hostDocs = new Map((await hosts.find({ _id: { $in: [...new Set(list.map((j) => j.hostId.toHexString()))].map((id) => new ObjectId(id)) } }).toArray()).map((h) => [h._id.toHexString(), h]));
  const pbs = await loadPbsSettings();
  const keys = new Set<string>();
  const hashes = new Map<string, string>();
  for (const j of list) {
    const host = hostDocs.get(j.hostId.toHexString());
    if (!host) continue;
    const hid = host._id.toHexString();
    if (!hashes.has(hid)) hashes.set(hid, buildSpec(host, list.filter((x) => x.hostId.equals(host._id)), pbs).hash);
    const key = groupKey(j.store, j.ns, 'host', j.backupId);
    keys.add(key);
    const managed = {
      jobId: j._id.toHexString(),
      name: j.name,
      tz: j.timezone,
      schedule: j.schedule,
      ...(j.connectEveryDays ? { connectEveryDays: j.connectEveryDays } : {}),
      enabled: j.enabled,
      lastRun: j.lastRun ? { at: j.lastRun.end, ok: j.lastRun.ok, error: j.lastRun.error ?? null, ...(j.lastRun.dumps ? { dumps: j.lastRun.dumps } : {}) } : null,
      kind: jobKind(j),
      database: publicDatabase(jobKind(j), jobDatabase(j)),
      plugin: j.plugin ?? null,
      synced: !!host.backupSync && host.backupSync.hash === hashes.get(hid) && !heldBack(host, j),
      since: j.createdAt.getTime(),
    };
    await backups.updateOne(
      { _id: key },
      {
        $set: { hostId: host._id, source: 'managed', managed },
        $unset: { pve: '' },
        $setOnInsert: { store: j.store, ns: j.ns, type: 'host', backupId: j.backupId, count: 0, lastBackup: 0, size: null, verify: null, times: [], seenAt: new Date(0), placeholder: true },
      },
      { upsert: true },
    );
  }
  await backups.deleteMany({ source: 'managed', placeholder: true, _id: { $nin: [...keys] } });
  await backups.updateMany({ source: 'managed', _id: { $nin: [...keys] } }, { $set: { hostId: null }, $unset: { source: '', managed: '' } });
}

// Group a new job would write: refused when another job writes it, or when it already holds snapshots
// made by something else (external, orphan, PVE image): two writers on one group would mix their
// snapshots. A group pruned from the PBS (gone) is free again.
export async function groupConflict(hostId: ObjectId, store: string, ns: string, backupId: string, exceptJob?: ObjectId, ownCache = false) {
  const key = groupKey(store, ns, 'host', backupId);
  const other = await backupJobs.findOne({ store, ns, backupId, ...(exceptJob ? { _id: { $ne: exceptJob } } : {}) });
  if (other) return 'un autre job écrit déjà ce groupe';
  const g = await backups.findOne({ _id: key });
  if (g?.hostId && !g.hostId.equals(hostId)) return 'ce groupe du PBS est rattaché à un autre hôte';
  // a group left by a job of this host, kept in its cache (job deleted, then restored), is not an external backup
  if (g && isExternalGroup(g, ownCache, g.owner ? await hostTokenId(hostId) : undefined)) return 'ce groupe existe déjà sur le PBS (sauvegarde externe) : choisis un autre identifiant';
  return null;
}

// A group no job of the hub manages is an external backup, unless the PBS says it belongs to the token of this
// very host (a datastore merge or a migration copies the groups of the host: its token owns them again).
export function isExternalGroup(g: Pick<BackupDoc, 'source' | 'gone' | 'owner'>, ownCache: boolean, hostTokenId?: string) {
  if (g.source === 'managed' || g.gone || ownCache) return false;
  return !(hostTokenId && g.owner === hostTokenId);
}

async function hostTokenId(hostId: ObjectId) {
  return (await hosts.findOne({ _id: hostId }, { projection: { pbsCredential: 1 } }))?.pbsCredential?.tokenId;
}

export function jobView(j: BackupJobDoc) {
  return {
    id: j._id.toHexString(),
    hostId: j.hostId.toHexString(),
    name: j.name,
    archives: j.archives,
    excludes: j.excludes,
    store: j.store,
    ns: j.ns,
    backupId: j.backupId,
    group: groupKey(j.store, j.ns, 'host', j.backupId),
    schedule: j.schedule,
    connectEveryDays: j.connectEveryDays ?? null,
    timezone: j.timezone,
    enabled: j.enabled,
    kind: jobKind(j),
    database: publicDatabase(jobKind(j), jobDatabase(j)),
    plugin: j.plugin ?? null,
    createdAt: j.createdAt,
    updatedAt: j.updatedAt,
    lastRun: j.lastRun ? { ...j.lastRun, jobId: j.lastRun.jobId ? j.lastRun.jobId.toHexString() : null } : null,
  };
}

// Jobs left by hosts deleted before their jobs went with them (homelab#380): run at startup.
export async function purgeOrphanJobs(log?: { info: (o: object, msg: string) => void }) {
  const orphans = await backupJobs.find({ hostId: { $nin: await hosts.distinct('_id') } }, { projection: { name: 1, store: 1, ns: 1 } }).toArray();
  if (!orphans.length) return;
  await backupJobs.deleteMany({ _id: { $in: orphans.map((j) => j._id) } });
  log?.info({ jobs: orphans.map((j) => `${j.name} (${j.store}/${j.ns})`) }, 'backup jobs of deleted hosts removed');
}
