import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ArrowUpCircle, ChevronDown, Circle, CircleCheck, CircleMinus, PackageCheck, Search, ShieldAlert } from 'lucide-react';
import clsx from 'clsx';
import { RebootTag } from '../components/Reboot';
import { useToast } from '../lib/toast';
import { HeaderTitle } from '../components/HeaderSlot';
import { Badge, Button, Checkbox, ConfirmModal, Empty, Panel, Spinner } from '../components/ui';
import { api, type Host } from '../lib/api';
import { useHosts, useSites } from '../lib/queries';
import { useMe } from '../lib/auth';
import { groupSites, siteName } from '../lib/sites';
import { cellKey, selectionByHost, updateHosts, updateRows, type UpdateRow } from '../lib/updates';

const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? 's' : ''}`;

// Matrix packages × hosts: a cell is one package on one host. Selecting cells (or a whole row, column, shortcut) then
// updating the selection is the only way to start grouped updates from here.
export function Updates() {
  const { data: hosts, isLoading } = useHosts();
  const { data: sites } = useSites();
  const toast = useToast();
  const { canWrite } = useMe();
  const [params, setParams] = useSearchParams();
  const q = (params.get('q') ?? '').toLowerCase();
  const securityOnly = params.get('security') === '1';
  const hideOffline = params.get('offline') !== '1';
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<'all' | 'security' | null>(null);
  const [confirm, setConfirm] = useState<'all' | 'security' | null>(null);
  const [showHosts, setShowHosts] = useState(false);

  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  const rows = useMemo(() => updateRows(hosts ?? []), [hosts]);
  const hostStats = useMemo(() => updateHosts(rows), [rows]);
  const totalHosts = hostStats.length;
  const rebootHosts = hostStats.filter((s) => s.reboot).length;

  // the filter looks for a package, or for a host (then only its columns stay)
  const hostMatch = q ? hostStats.filter((s) => s.host.name.toLowerCase().includes(q)).map((s) => s.host.id) : [];
  const cols = hostStats.filter((s) => (!hideOffline || s.host.online) && (hostMatch.length === 0 || hostMatch.includes(s.host.id)));
  const colIds = new Set(cols.map((c) => c.host.id));
  const list = rows.filter(
    (r) => (!securityOnly || r.security) && (!q || r.name.includes(q) || hostMatch.length > 0) && r.hosts.some((h) => colIds.has(h.id)),
  );

  const selectable = (h: Host) => h.online && colIds.has(h.id);
  const keysOf = (rs: UpdateRow[], hs?: string) => rs.flatMap((r) => r.hosts.filter((h) => selectable(h) && (!hs || h.id === hs)).map((h) => cellKey(r.name, h.id)));
  const setMany = (keys: string[], on: boolean) =>
    setSel((s) => {
      const n = new Set(s);
      for (const k of keys) {
        if (on) n.add(k);
        else n.delete(k);
      }
      return n;
    });
  const toggle = (key: string) => setMany([key], !sel.has(key));
  const state = (keys: string[]) => {
    const n = keys.filter((k) => sel.has(k)).length;
    return { checked: keys.length > 0 && n === keys.length, indeterminate: n > 0 && n < keys.length, none: keys.length === 0 };
  };

  const targets = (mode: 'all' | 'security') => selectionByHost(sel, rows, mode === 'security');
  const count = (mode: 'all' | 'security') => targets(mode).reduce((n, t) => n + t.packages.length, 0);

  const run = async (mode: 'all' | 'security') => {
    const t = targets(mode);
    setBusy(mode);
    const res = await Promise.allSettled(t.map((x) => api.runJob(x.host.id, 'apt_upgrade', x.packages)));
    setBusy(null);
    setConfirm(null);
    const ok = res.filter((r) => r.status === 'fulfilled' && r.value.status !== 'failed').length;
    if (ok) toast.success(`Mise à jour lancée sur ${plural(ok, 'hôte')}`);
    if (ok < t.length) toast.error(`${plural(t.length - ok, 'hôte')} n'ont pas pu démarrer la mise à jour`);
    if (ok) setSel(new Set());
  };
  // a single host: unit action, started right away; several hosts: preview of the targets first
  const start = (mode: 'all' | 'security') => (targets(mode).length > 1 ? setConfirm(mode) : run(mode));

  const selStats = (() => {
    const t = targets('all');
    const names = new Set(t.flatMap((x) => x.packages));
    return {
      cells: t.reduce((n, x) => n + x.packages.length, 0),
      packages: names.size,
      hosts: t.length,
      security: rows.filter((r) => r.security && names.has(r.name)).length,
      reboot: t.filter((x) => rows.some((r) => r.reboot && x.packages.includes(r.name))).length,
    };
  })();

  if (isLoading || !hosts) return <div className="flex justify-center p-20"><Spinner /></div>;

  const shortcut = (label: string, keys: string[]) => (
    <button className="rounded-full border border-line bg-panel px-3 py-1 text-xs font-medium text-zinc-300 hover:bg-raised" onClick={() => setSel(new Set(keys))}>{label}</button>
  );
  const allKeys = keysOf(rows);
  const secKeys = keysOf(rows.filter((r) => r.security));
  // one shortcut per site, only when the hosts to update are spread over several
  const siteShortcuts = groupSites(cols.map((c) => c.host), sites ?? [])
    .map((g) => ({ id: g.id ?? '', name: g.name, keys: g.hosts.flatMap((h) => keysOf(rows, h.id)) }))
    .filter((g) => g.keys.length > 0);

  const figures = [
    { label: 'paquets à mettre à jour', value: rows.length, cls: 'text-zinc-100' },
    { label: 'hôtes concernés', value: `${totalHosts} / ${hosts.length}`, cls: 'text-zinc-100' },
    { label: 'correctifs de sécurité', value: rows.filter((r) => r.security).length, cls: 'text-red-400' },
    { label: 'hôtes à redémarrer', value: rebootHosts, cls: 'text-amber-400' },
  ];

  return (
    // large screen: the page is exactly the screen height (minus the top bar and the page padding), the matrix takes what
    // is left and scrolls on its own; small screen: normal page scroll, the action bar sticks to the bottom
    <div className="flex min-h-[calc(100dvh-6.5rem)] flex-col lg:h-[calc(100dvh-6.5rem)] lg:min-h-[30rem]">
      <HeaderTitle icon={PackageCheck} title="Mises à jour" />

      <div className="mb-4 flex flex-wrap items-center gap-4">
        <div className="relative w-full max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
          <input className="input h-9 py-0 pl-9" placeholder="Filtrer un paquet ou un hôte" value={q} onChange={(e) => setParam('q', e.target.value)} />
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-sm text-zinc-300">
          <Checkbox checked={securityOnly} onChange={(c) => setParam('security', c ? '1' : '')} /> Sécurité uniquement
        </label>
        <label className="flex cursor-pointer items-center gap-2 text-sm text-zinc-300 lg:ml-auto">
          <Checkbox checked={hideOffline} onChange={(c) => setParam('offline', c ? '' : '1')} /> Masquer les hôtes hors ligne
        </label>
      </div>

      {rows.length === 0 ? (
        <div className="panel"><Empty icon={PackageCheck} title="Tout est à jour" /></div>
      ) : (
        <div className="mb-3 grid min-w-0 items-start gap-3 lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)] lg:items-stretch">
          {/* synthesis: first on a small screen, on the right of the matrix on a large one */}
          <div className="min-w-0 space-y-3 lg:order-2 lg:min-h-0 lg:overflow-y-auto">
            <Panel title="À appliquer" icon={ArrowUpCircle}>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {figures.map((f) => (
                  <div key={f.label} className="rounded-md border border-line bg-black/20 px-3 py-2">
                    <div className={clsx('text-2xl font-semibold tabular-nums', f.cls)}>{f.value}</div>
                    <div className="mt-0.5 text-[11px] leading-tight text-muted">{f.label}</div>
                  </div>
                ))}
              </div>
              <button className="mt-3 flex w-full items-center justify-between text-xs font-medium uppercase tracking-wide text-muted lg:pointer-events-none" onClick={() => setShowHosts((v) => !v)}>
                <span>Hôtes concernés ({totalHosts})</span>
                <ChevronDown className={clsx('h-4 w-4 transition-transform lg:hidden', showHosts && 'rotate-180')} />
              </button>
              <div className={clsx('mt-2 max-h-[22rem] space-y-0.5 overflow-y-auto pr-1 lg:block', showHosts ? 'block' : 'hidden')}>
                {hostStats.map((s) => {
                  const st = state(keysOf(rows, s.host.id));
                  const max = hostStats[0]?.total || 1;
                  return (
                    <div key={s.host.id} className={clsx('grid grid-cols-[auto_minmax(0,1fr)_5rem_2rem] items-center gap-2 rounded-md px-1.5', st.checked || st.indeterminate ? 'bg-emerald-500/10 ring-1 ring-emerald-500/25' : '', !s.host.online && 'opacity-50')}>
                      <Checkbox checked={st.checked} indeterminate={st.indeterminate} label={`Cocher les mises à jour de ${s.host.name}`} onChange={(c) => setMany(keysOf(rows, s.host.id), c)} />
                      <Link to={`/hosts/${s.host.id}`} className={clsx('min-w-0 truncate py-1 text-sm text-zinc-100 hover:underline', !s.host.online && 'line-through')}>
                        {s.host.name}
                        <span className="ml-1.5 text-xs text-muted">{siteName(s.host, sites)}{s.reboot ? ' · redémarrage' : ''}{s.host.online ? '' : ' · hors ligne'}</span>
                      </Link>
                      <div className="flex h-2 overflow-hidden rounded bg-zinc-800">
                        <i className="bg-red-500" style={{ width: `${(s.security / max) * 100}%` }} />
                        <i className="bg-amber-500" style={{ width: `${((s.total - s.security) / max) * 100}%` }} />
                      </div>
                      <span className="text-right font-mono text-xs text-zinc-100">{s.total}</span>
                    </div>
                  );
                })}
              </div>
            </Panel>
          </div>

          <div className="min-w-0 lg:order-1 lg:flex lg:min-h-0 lg:flex-col">
            {canWrite && (
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium uppercase tracking-wide text-muted">Sélection</span>
                {shortcut('Sécurité partout', secKeys)}
                {shortcut('Tout', allKeys)}
                {shortcut('Aucun', [])}
                {siteShortcuts.length > 1 && (
                  <>
                    <span className="ml-2 text-xs font-medium uppercase tracking-wide text-muted">Site</span>
                    {siteShortcuts.map((g) => (
                      <span key={g.id}>{shortcut(g.name, g.keys)}</span>
                    ))}
                  </>
                )}
              </div>
            )}
            <div className="panel min-w-0 lg:flex lg:min-h-0 lg:flex-1 lg:flex-col">
              {list.length === 0 ? (
                <Empty icon={PackageCheck} title="Aucun paquet ne correspond" />
              ) : (
                <>
                  <MobileCards list={list} colIds={colIds} sel={sel} toggle={toggle} setMany={setMany} keysOf={keysOf} state={state} canWrite={canWrite} />
                  <DesktopMatrix list={list} cols={cols.map((c) => c.host)} sel={sel} toggle={toggle} setMany={setMany} keysOf={keysOf} state={state} canWrite={canWrite} selectable={selectable} />
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {canWrite && rows.length > 0 && (
        <div className="sticky bottom-3 z-20 mt-auto flex flex-wrap items-center gap-3 rounded-lg border border-emerald-500/40 bg-panel/95 px-4 py-3 shadow-lg backdrop-blur">
          <div className="min-w-0 flex-1 text-sm text-zinc-200">
            {selStats.cells === 0 ? (
              <span className="text-muted">Cochez des cases, une ligne, une colonne ou un raccourci.</span>
            ) : (
              <>
                <b className="text-white">{plural(selStats.cells, 'mise')} à jour sélectionnée{selStats.cells > 1 ? 's' : ''}</b> · {plural(selStats.packages, 'paquet')} sur {plural(selStats.hosts, 'hôte')}
                <div className="text-xs text-muted">{plural(selStats.security, 'correctif')} de sécurité · {selStats.reboot} hôte(s) à redémarrer ensuite</div>
              </>
            )}
          </div>
          <div className="flex w-full flex-wrap gap-2 sm:w-auto">
            <Button icon={ShieldAlert} className="min-h-10 flex-1 md:min-h-0 sm:flex-none" disabled={count('security') === 0 || !!busy} loading={busy === 'security'} onClick={() => start('security')}>
              Sécurité seulement{count('security') ? ` (${count('security')})` : ''}
            </Button>
            <Button variant="primary" icon={ArrowUpCircle} className="min-h-10 flex-1 md:min-h-0 sm:flex-none" disabled={selStats.cells === 0 || !!busy} loading={busy === 'all'} onClick={() => start('all')}>
              Mettre à jour la sélection{selStats.cells ? ` (${selStats.cells})` : ''}
            </Button>
          </div>
        </div>
      )}

      {confirm && (
        <ConfirmModal
          open
          onClose={() => setConfirm(null)}
          title={confirm === 'security' ? 'Correctifs de sécurité de la sélection' : 'Mettre à jour la sélection'}
          confirmLabel={`Mettre à jour (${plural(targets(confirm).length, 'hôte')})`}
          loading={busy === confirm}
          onConfirm={() => run(confirm)}
        >
          <p>Seuls les paquets listés sont installés, sur chaque hôte en ligne, en parallèle.</p>
          <ul className="mt-3 max-h-72 divide-y divide-line overflow-y-auto rounded-md border border-line">
            {targets(confirm).map((t) => (
              <li key={t.host.id} className="grid grid-cols-[minmax(0,8rem)_minmax(0,1fr)_auto] items-center gap-3 px-3 py-1.5 text-sm">
                <b className="truncate text-zinc-100">{t.host.name}</b>
                <span className="truncate text-xs text-muted">{t.packages.slice(0, 3).join(', ')}{t.packages.length > 3 ? ` +${t.packages.length - 3}` : ''}</span>
                {rows.some((r) => r.reboot && t.packages.includes(r.name)) ? <RebootTag /> : <span className="text-xs text-muted">{t.packages.length}</span>}
              </li>
            ))}
          </ul>
        </ConfirmModal>
      )}
    </div>
  );
}

interface ViewProps {
  list: UpdateRow[];
  sel: Set<string>;
  toggle: (key: string) => void;
  setMany: (keys: string[], on: boolean) => void;
  keysOf: (rs: UpdateRow[], hostId?: string) => string[];
  state: (keys: string[]) => { checked: boolean; indeterminate: boolean; none: boolean };
  canWrite: boolean;
}

const tone = (r: UpdateRow, on: boolean) =>
  r.security
    ? on ? 'bg-red-500/50 ring-red-400' : 'bg-red-500/10 ring-red-500/35 hover:bg-red-500/25'
    : on ? 'bg-amber-500/50 ring-amber-400' : 'bg-amber-500/10 ring-amber-500/35 hover:bg-amber-500/25';

function Cell({ r, on, onClick, disabled }: { r: UpdateRow; on: boolean; onClick: () => void; disabled: boolean }) {
  const Icon = on ? CircleCheck : Circle;
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-pressed={on}
      aria-label={`${r.name}${r.security ? ' (sécurité)' : ''}`}
      className={clsx(
        'flex h-7 w-full items-center justify-center rounded-sm hover:bg-raised disabled:cursor-not-allowed disabled:opacity-35',
        r.security ? 'text-red-400' : 'text-amber-400',
      )}
    >
      <Icon className={clsx('h-4 w-4', on && (r.security ? 'fill-red-500/30' : 'fill-amber-500/30'))} />
    </button>
  );
}

function ColumnToggle({ checked, indeterminate, onChange, label }: { checked: boolean; indeterminate: boolean; onChange: (v: boolean) => void; label: string }) {
  const Icon = checked ? CircleCheck : indeterminate ? CircleMinus : Circle;
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={indeterminate ? 'mixed' : checked}
      aria-label={label}
      title={label}
      onClick={() => onChange(!checked)}
      className={clsx('mt-1 flex h-8 w-full items-center justify-center rounded-sm hover:bg-raised', checked || indeterminate ? 'text-emerald-400' : 'text-zinc-400')}
    >
      <Icon className="h-5 w-5" />
    </button>
  );
}

// Large screen: sticky first column and header, the matrix scrolls on its own when there are many hosts or packages.
function DesktopMatrix({ list, cols, sel, toggle, setMany, keysOf, state, canWrite, selectable }: ViewProps & { cols: Host[]; selectable: (h: Host) => boolean }) {
  const groups = [
    { label: 'Correctifs de sécurité', rows: list.filter((r) => r.security) },
    { label: 'Autres mises à jour', rows: list.filter((r) => !r.security) },
  ].filter((g) => g.rows.length > 0);
  return (
    <div className="hidden min-h-0 flex-1 overflow-auto lg:block">
      <table className="border-separate border-spacing-0.5 text-sm">
        <thead>
          <tr>
            <th className="sticky left-0 top-0 z-30 bg-panel" />
            {cols.map((h) => {
              const keys = keysOf(list, h.id);
              const st = state(keys);
              return (
                <th key={h.id} className="sticky top-0 z-20 w-9 min-w-9 bg-panel pb-1 align-bottom font-normal">
                  {/* flex wrappers: a vertical-rl link is not centred by mx-auto, the name would drift off its column */}
                  <div className="flex justify-center">
                    <Link to={`/hosts/${h.id}`} title={h.name} className={clsx('block h-24 overflow-hidden whitespace-nowrap text-xs text-zinc-300 [writing-mode:vertical-rl] hover:text-white', 'rotate-180', !h.online && 'line-through opacity-50', st.checked && 'text-emerald-300')}>
                      {h.name}
                    </Link>
                  </div>
                  {canWrite && h.online && <ColumnToggle checked={st.checked} indeterminate={st.indeterminate} label={`Colonne ${h.name}`} onChange={(c) => setMany(keys, c)} />}
                </th>
              );
            })}
            <th className="sticky top-0 z-20 bg-panel pb-1 align-bottom text-[11px] font-normal text-muted">hôtes</th>
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => (
            <GroupRows key={g.label} label={g.label} cols={cols.length} rows={g.rows}>
              {(r) => {
                const keys = keysOf([r]);
                const st = state(keys);
                return (
                  <tr key={r.name}>
                    <td className="sticky left-0 z-10 bg-panel pr-3">
                      <div className="flex min-w-72 items-center gap-2">
                        {canWrite && <Checkbox checked={st.checked} indeterminate={st.indeterminate} label={`Ligne ${r.name}`} onChange={(c) => setMany(keys, c)} />}
                        <span className="truncate font-medium text-zinc-100" title={r.name}>{r.name}</span>
                        {r.security && <Badge tone="bad">sécurité</Badge>}
                        {r.reboot && <RebootTag />}
                        <span className="ml-auto truncate font-mono text-xs text-emerald-300">{r.candidates.join(', ')}</span>
                      </div>
                    </td>
                    {cols.map((h) => {
                      const has = r.hosts.some((x) => x.id === h.id);
                      return (
                        <td key={h.id} className="p-0 text-center">
                          {has ? <Cell r={r} on={sel.has(cellKey(r.name, h.id))} disabled={!canWrite || !selectable(h)} onClick={() => toggle(cellKey(r.name, h.id))} /> : <span className="text-zinc-700">·</span>}
                        </td>
                      );
                    })}
                    <td className="px-2 text-center font-mono text-xs text-muted">{r.hosts.length}</td>
                  </tr>
                );
              }}
            </GroupRows>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function GroupRows({ label, cols, rows, children }: { label: string; cols: number; rows: UpdateRow[]; children: (r: UpdateRow) => React.ReactNode }) {
  return (
    <>
      <tr>
        <td colSpan={cols + 2} className="sticky left-0 pb-0.5 pt-2 text-[11px] font-medium uppercase tracking-wider text-muted">{label} · {rows.length}</td>
      </tr>
      {rows.map(children)}
    </>
  );
}

// Small screen: one card per package, a toggle chip per host (wraps whatever the number of hosts).
function MobileCards({ list, colIds, sel, toggle, setMany, keysOf, state, canWrite }: ViewProps & { colIds: Set<string> }) {
  return (
    <div className="divide-y divide-line lg:hidden">
      {list.map((r) => {
        const keys = keysOf([r]);
        const st = state(keys);
        return (
          <article key={r.name} className="min-w-0 space-y-2 p-4">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h2 className="min-w-0 break-all font-medium text-zinc-100">{r.name}</h2>
              {r.security && <Badge tone="bad">sécurité</Badge>}
              {r.reboot && <RebootTag />}
            </div>
            <div className="break-all font-mono text-xs text-emerald-300">{r.candidates.join(', ')}</div>
            <div className="flex flex-wrap gap-1.5">
              {canWrite && keys.length > 1 && (
                <button className="min-h-9 rounded-sm border border-line px-2.5 text-xs font-semibold text-zinc-200" onClick={() => setMany(keys, !st.checked)}>
                  {st.checked ? 'Aucun' : `Tous (${keys.length})`}
                </button>
              )}
              {r.hosts.filter((h) => colIds.has(h.id)).map((h) => {
                const on = sel.has(cellKey(r.name, h.id));
                return (
                  <button
                    key={h.id}
                    disabled={!canWrite || !h.online}
                    onClick={() => toggle(cellKey(r.name, h.id))}
                    aria-pressed={on}
                    className={clsx('min-h-9 rounded-sm px-2.5 text-xs font-semibold ring-1 ring-inset disabled:cursor-not-allowed', !h.online ? 'bg-zinc-900 text-zinc-500 line-through ring-transparent' : tone(r, on), on ? 'text-white' : 'text-zinc-200')}
                  >
                    {h.name}
                  </button>
                );
              })}
            </div>
          </article>
        );
      })}
    </div>
  );
}
