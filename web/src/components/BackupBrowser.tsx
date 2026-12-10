import { useEffect, useMemo, useState } from 'react';
import clsx from 'clsx';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { AlertTriangle, ChevronRight, Download, File as FileIcon, Folder, FolderUp, Link2, ListChecks, Lock, Search, X } from 'lucide-react';
import { BROWSE_MAX_BYTES, BROWSE_MAX_FILES, api, type BrowseEntry, type BrowseOpen, type PbsMountSource } from '../lib/api';
import { formatBytes } from '../lib/backups';
import { dateTime } from '../lib/format';
import { useToast } from '../lib/toast';
import { Badge, Button, Modal, Spinner } from './ui';

// File explorer of a backup (hub/src/pbsBrowse.ts, #365): browses the catalog of a snapshot read on the PBS, picks
// files (in several directories) and downloads them: one file as it is, several as a zip. For quick looks (a
// configuration file, a directory that exists); big volumes go through the mount (PbsMount.tsx).

const join = (dir: string, name: string) => (dir === '/' ? `/${name}` : `${dir}/${name}`);
const parent = (p: string) => p.replace(/\/[^/]*$/, '') || '/';
const snapshotDate = (t: number) => dateTime(t * 1000);

interface Picked {
  size: number;
}

// mounted only while open: every opening starts from a clean state (and creates its own token)
export function BackupBrowser({ open, groupId, source, onClose }: { open: boolean; groupId: string | null; source: PbsMountSource; onClose: () => void }) {
  return open && groupId ? <Explorer key={groupId} groupId={groupId} source={source} onClose={onClose} /> : null;
}

function Explorer({ groupId, source, onClose }: { groupId: string; source: PbsMountSource; onClose: () => void }) {
  const toast = useToast();
  const [session, setSession] = useState<BrowseOpen | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [time, setTime] = useState<number | null>(null);
  const [archive, setArchive] = useState<string | null>(null);
  const [path, setPath] = useState('/');
  const [filter, setFilter] = useState('');
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Map<string, Picked>>(new Map());
  const [showPicked, setShowPicked] = useState(false);
  const [busy, setBusy] = useState(false);

  // the token of the PBS lives as long as the window: created here, revoked when it closes
  useEffect(() => {
    let cancelled = false;
    let id: string | null = null;
    api
      .pbsBrowseOpen(source, groupId)
      .then((r) => {
        if (cancelled) {
          api.pbsBrowseClose(r.session).catch(() => {});
          return;
        }
        id = r.session;
        const snap = r.snapshots.find((x) => x.archives.some((a) => !a.encrypted));
        const arch = snap?.archives.find((a) => !a.encrypted && a.name === 'root.pxar.didx') ?? snap?.archives.find((a) => !a.encrypted);
        setSession(r);
        setTime(snap?.time ?? null);
        setArchive(arch?.name ?? null);
      })
      .catch((err: Error) => !cancelled && setOpenError(err.message));
    return () => {
      cancelled = true;
      if (id) api.pbsBrowseClose(id).catch(() => {});
    };
  }, [groupId, source]);

  // the filter is sent once typing stops
  useEffect(() => {
    const t = setTimeout(() => setQ(filter.trim()), 300);
    return () => clearTimeout(t);
  }, [filter]);

  const snapshot = session?.snapshots.find((s) => s.time === time);
  const list = useQuery({
    queryKey: ['pbs-browse', session?.session, time, archive, path, q],
    // a directory the snapshot does not have: the nearest parent it has (the answer carries the path really listed)
    queryFn: async () => {
      let p = path;
      for (;;) {
        try {
          return await api.pbsBrowseList(session!.session, time!, archive!, p, q);
        } catch (err) {
          if (p === '/') throw err;
          p = parent(p);
        }
      }
    },
    enabled: !!session && time != null && !!archive,
    placeholderData: keepPreviousData,
    retry: false,
  });

  const data = list.data;
  // the directory shown: the one asked, or the nearest parent the snapshot has
  const shown = data?.path ?? path;
  const notice = data && data.path !== path ? `Le dossier ${path} n’existe pas dans ce snapshot : affichage de ${data.path}.` : null;

  // the files chosen, looked up in the snapshot shown: the ones it does not have are flagged (and the sizes there used)
  const pickedKeys = useMemo(() => [...picked.keys()].sort(), [picked]);
  const check = useQuery({
    queryKey: ['pbs-browse-check', session?.session, time, archive, pickedKeys],
    queryFn: () => api.pbsBrowseCheck(session!.session, time!, archive!, pickedKeys),
    enabled: !!session && time != null && !!archive && pickedKeys.length > 0,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const missing = useMemo(() => new Set(check.data?.missing ?? []), [check.data]);

  const total = useMemo(() => [...picked.entries()].reduce((n, [p, v]) => n + (missing.has(p) ? 0 : (check.data?.sizes[p] ?? v.size)), 0), [picked, missing, check.data]);
  const dirs = useMemo(() => new Set([...picked.keys()].map(parent)).size, [picked]);
  const overFiles = picked.size - missing.size > BROWSE_MAX_FILES;
  const overBytes = total > BROWSE_MAX_BYTES;

  const toggle = (e: BrowseEntry) => {
    const p = join(shown, e.name);
    setPicked((m) => {
      const n = new Map(m);
      if (n.has(p)) n.delete(p);
      else n.set(p, { size: e.size ?? 0 });
      return n;
    });
  };

  const changeSnapshot = (t: number) => {
    const snap = session?.snapshots.find((s) => s.time === t);
    setTime(t);
    // the archive stays when the new snapshot has it, else the first readable one (the selection is for one archive)
    if (snap && !snap.archives.some((a) => a.name === archive && !a.encrypted)) {
      setArchive(snap.archives.find((a) => !a.encrypted)?.name ?? null);
      setPicked(new Map());
      setPath('/');
    }
  };
  const changeArchive = (a: string) => {
    setArchive(a);
    setPicked(new Map());
    setPath('/');
  };

  const download = async () => {
    if (!session || time == null || !archive) return;
    setBusy(true);
    try {
      await api.pbsBrowseDownload(session.session, time, archive, [...picked.keys()].sort());
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const crumbs = shown === '/' ? [] : shown.slice(1).split('/');
  const cut = data && data.matched > data.entries.length;

  const pickedPanel = (
    <div className="flex min-h-0 flex-1 flex-col md:w-80 md:flex-none md:border-l md:border-line">
      <div className="flex items-center justify-between px-3 py-2 text-[11px] font-medium uppercase tracking-wider text-muted">
        <span>Sélection · {picked.size} fichier{picked.size > 1 ? 's' : ''} dans {dirs} dossier{dirs > 1 ? 's' : ''}</span>
        {picked.size > 0 && (
          <button type="button" className="normal-case underline hover:text-zinc-200" onClick={() => setPicked(new Map())}>
            Vider
          </button>
        )}
      </div>
      {missing.size > 0 && (
        <div className="mx-3 mb-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-xs text-amber-200">
          {missing.size} fichier{missing.size > 1 ? 's' : ''} absent{missing.size > 1 ? 's' : ''} de ce snapshot : à retirer pour télécharger, ou changer de snapshot.
          <button type="button" className="mt-1 block underline hover:text-amber-100" onClick={() => setPicked((m) => new Map([...m].filter(([p]) => !missing.has(p))))}>
            Retirer les absents
          </button>
        </div>
      )}
      <ul className="min-h-0 flex-1 overflow-y-auto px-3 pb-3 text-xs">
        {[...picked.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([p, v]) => (
          <li key={p} className={clsx('flex items-center gap-2 py-1', missing.has(p) && 'text-red-300')}>
            <FileIcon className="h-3.5 w-3.5 shrink-0 text-muted" />
            <span className={clsx('min-w-0 flex-1 truncate font-mono', missing.has(p) && 'line-through')} title={missing.has(p) ? `${p} : absent de ce snapshot` : p}>{p.slice(1)}</span>
            <span className="shrink-0 text-muted">{missing.has(p) ? 'absent' : formatBytes(check.data?.sizes[p] ?? v.size)}</span>
            <button type="button" aria-label={`Retirer ${p}`} className="shrink-0 text-muted hover:text-zinc-200" onClick={() => setPicked((m) => { const n = new Map(m); n.delete(p); return n; })}>
              <X className="h-3.5 w-3.5" />
            </button>
          </li>
        ))}
        {picked.size === 0 && <li className="py-2 text-muted">Rien de choisi : coche des fichiers, dans n’importe quels dossiers.</li>}
      </ul>
      <p className="px-3 pb-3 text-[11px] text-muted">Le zip garde l’arborescence. Au plus {BROWSE_MAX_FILES} fichiers et {formatBytes(BROWSE_MAX_BYTES)} : pour du volumineux, monter le snapshot.</p>
    </div>
  );

  return (
    <Modal
      open
      onClose={onClose}
      wide="screen"
      fixed
      title={
        <span className="flex min-w-0 flex-wrap items-center gap-x-2">
          Explorer la sauvegarde
          {session && <span className="truncate text-xs font-normal text-muted">{session.label} · {session.sourceLabel} › {session.store}{session.ns ? ` › ${session.ns}` : ''}</span>}
        </span>
      }
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <span className={clsx('text-xs', overFiles || overBytes || missing.size > 0 ? 'text-amber-300' : 'text-muted')}>
            {picked.size === 0
              ? data ? `${data.total} élément${data.total > 1 ? 's' : ''} dans ce dossier` : ''
              : `${picked.size} sélectionné${picked.size > 1 ? 's' : ''} (${formatBytes(total)}) · ${missing.size > 0 ? `${missing.size} absent${missing.size > 1 ? 's' : ''} de ce snapshot` : overFiles ? `${BROWSE_MAX_FILES} fichiers au plus` : overBytes ? `${formatBytes(BROWSE_MAX_BYTES)} au plus` : `limite ${BROWSE_MAX_FILES} fichiers, ${formatBytes(BROWSE_MAX_BYTES)}`}`}
          </span>
          <span className="flex items-center gap-2">
            <Button size="sm" icon={ListChecks} onClick={() => setShowPicked((v) => !v)} className={clsx('md:hidden', showPicked && 'border-emerald-500/60')} disabled={picked.size === 0 && !showPicked}>
              {showPicked ? 'Retour' : 'Sélection'}
            </Button>
            <Button onClick={onClose}>Fermer</Button>
            <Button variant="primary" icon={Download} loading={busy} disabled={picked.size === 0 || overFiles || overBytes || missing.size > 0} onClick={download}>
              Télécharger{picked.size ? ` (${picked.size})` : ''}
            </Button>
          </span>
        </div>
      }
    >
      {openError ? (
        <p className="flex items-start gap-2 text-sm text-red-400"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{openError}</p>
      ) : !session ? (
        <div className="flex items-center gap-2 text-sm text-muted"><Spinner className="h-4 w-4" /> Ouverture : jeton de lecture créé sur le PBS…</div>
      ) : (
        <div className="flex h-full min-h-0 flex-col">
          <div className="flex flex-wrap items-center gap-2 pb-2">
            <label className="flex items-center gap-2 text-xs text-muted">
              Snapshot
              <select className="input h-9 py-0 text-sm" value={time ?? ''} onChange={(e) => changeSnapshot(Number(e.target.value))}>
                {session.snapshots.map((s) => (
                  <option key={s.time} value={s.time}>
                    {snapshotDate(s.time)}
                    {s.archives.every((a) => a.encrypted) ? ' (chiffré)' : ''}
                  </option>
                ))}
              </select>
            </label>
            {snapshot && (
              <select className="input h-9 py-0 text-sm" value={archive ?? ''} onChange={(e) => changeArchive(e.target.value)} aria-label="Archive">
                {snapshot.archives.map((a) => (
                  <option key={a.name} value={a.name} disabled={a.encrypted}>
                    {a.name.replace(/\.didx$/, '')}
                    {a.encrypted ? ' (chiffrée : illisible sans la clé)' : ''}
                  </option>
                ))}
              </select>
            )}
            <label className="relative min-w-40 flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
              <input className="input h-9 w-full pl-8 text-sm" placeholder="Filtrer ce dossier…" value={filter} onChange={(e) => setFilter(e.target.value)} />
            </label>
            <Badge><Lock className="h-3 w-3" /> lecture seule</Badge>
          </div>
          <nav className="flex flex-wrap items-center gap-1 border-y border-line py-2 text-xs text-muted" aria-label="Chemin">
            <button type="button" className={clsx('hover:text-zinc-200', !crumbs.length && 'font-semibold text-zinc-100')} onClick={() => setPath('/')}>racine</button>
            {crumbs.map((c, i) => (
              <span key={i} className="flex items-center gap-1">
                <ChevronRight className="h-3 w-3" />
                <button type="button" className={clsx('hover:text-zinc-200', i === crumbs.length - 1 && 'font-semibold text-zinc-100')} onClick={() => setPath('/' + crumbs.slice(0, i + 1).join('/'))}>{c}</button>
              </span>
            ))}
          </nav>
          {notice && <p className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">{notice}</p>}
          {cut && (
            <p className="mt-2 flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              Dossier volumineux : {data!.matched} éléments, les {data!.entries.length} premiers sont affichés. Affine avec le filtre ou ouvre un sous-dossier.
            </p>
          )}
          <div className="flex min-h-0 flex-1">
            <div className={clsx('min-h-0 flex-1 overflow-y-auto', showPicked && 'hidden md:block')}>
              {list.error ? (
                <p className="py-4 text-sm text-red-400">{(list.error as Error).message}</p>
              ) : !data ? (
                <div className="py-6"><Spinner className="h-4 w-4" /></div>
              ) : (
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-panel text-left text-[11px] uppercase tracking-wider text-muted">
                    <tr>
                      <th className="py-2 pr-2 font-medium">Nom</th>
                      <th className="px-2 py-2 text-right font-medium">Taille</th>
                      <th className="hidden px-2 py-2 font-medium sm:table-cell">Modifié</th>
                    </tr>
                  </thead>
                  <tbody className={clsx(list.isFetching && 'opacity-60')}>
                    {shown !== '/' && (
                      <tr className="cursor-pointer border-t border-line/60 hover:bg-raised/40" onClick={() => setPath(parent(shown))}>
                        <td className="flex items-center gap-2 py-2 pr-2"><FolderUp className="h-4 w-4 text-muted" /> ..</td>
                        <td /><td className="hidden sm:table-cell" />
                      </tr>
                    )}
                    {data.entries.map((e) => {
                      const p = join(shown, e.name);
                      const on = picked.has(p);
                      return (
                        <tr
                          key={e.name}
                          className={clsx('border-t border-line/60', e.kind === 'dir' || e.kind === 'file' ? 'cursor-pointer hover:bg-raised/40' : 'text-muted', on && 'bg-emerald-500/10')}
                          onClick={() => (e.kind === 'dir' ? (setPath(p), setFilter(''), setQ('')) : e.kind === 'file' && toggle(e))}
                        >
                          <td className="py-2 pr-2">
                            <span className="flex min-w-0 items-center gap-2">
                              {e.kind === 'file' ? <input type="checkbox" className="h-4 w-4 shrink-0 accent-emerald-500" checked={on} onChange={() => toggle(e)} onClick={(ev) => ev.stopPropagation()} aria-label={`Choisir ${e.name}`} /> : <span className="w-4 shrink-0" />}
                              {e.kind === 'dir' ? <Folder className="h-4 w-4 shrink-0 text-sky-400" /> : e.kind === 'link' ? <Link2 className="h-4 w-4 shrink-0" /> : <FileIcon className="h-4 w-4 shrink-0 text-muted" />}
                              <span className="truncate" title={e.name}>{e.name}</span>
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-2 py-2 text-right text-muted">{e.kind === 'file' ? formatBytes(e.size) : '—'}</td>
                          <td className="hidden whitespace-nowrap px-2 py-2 text-muted sm:table-cell">{e.mtime ? dateTime(e.mtime * 1000) : ''}</td>
                        </tr>
                      );
                    })}
                    {data.entries.length === 0 && (
                      <tr><td colSpan={3} className="py-6 text-center text-xs text-muted">{q ? 'Aucun nom ne correspond au filtre.' : 'Dossier vide.'}</td></tr>
                    )}
                  </tbody>
                </table>
              )}
            </div>
            {(showPicked || picked.size > 0) && <div className={clsx('min-h-0', showPicked ? 'flex flex-1 md:flex-none' : 'hidden md:flex')}>{pickedPanel}</div>}
          </div>
        </div>
      )}
    </Modal>
  );
}
