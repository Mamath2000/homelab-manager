// What a home-assistant role publishes (HaPublication, homelab#448), one screen: the top 5, a mode per line (APT, Docker,
// backups: none, a summary entity, or a device per host), the actions of a line published with its devices, and options.
// The alerts always cover the whole scope of the role, whatever is published.
import type { HaDetail, HaLine, HaLineMode, HaPublication, HaRoleMode, HaRolePublication, JobAction } from '../types.js';

export const HA_LINES: readonly HaLine[] = ['apt', 'docker', 'backup'];
export const HA_LINE_MODES: readonly HaLineMode[] = ['none', 'summary', 'hosts'];
export const HA_OPTIONS = ['ups', 'sessions', 'diagnostics', 'agentUpdate'] as const;
export const HA_ROLE_MODES: readonly HaRoleMode[] = ['alerts', 'devices', 'info'];

// a new role: the summaries and the top 5, no device per host
export const DEFAULT_PUBLICATION: HaPublication = {
  tops: true,
  lines: { apt: 'summary', docker: 'summary', backup: 'summary' },
  actions: { apt: false, docker: false },
  options: { ups: false, sessions: false, diagnostics: false, agentUpdate: false },
  roles: [],
};

// everything (build without publication, the tests)
export const FULL_PUBLICATION: HaPublication = {
  tops: true,
  lines: { apt: 'hosts', docker: 'hosts', backup: 'hosts' },
  actions: { apt: true, docker: true },
  options: { ups: true, sessions: true, diagnostics: true, agentUpdate: true },
  roles: [],
};

type Raw = { tops?: unknown; lines?: Partial<Record<string, unknown>>; actions?: Partial<Record<string, unknown>>; options?: Partial<Record<string, unknown>>; roles?: unknown };

// one entry per role, in the order they were added
function normalizeRoles(raw: unknown): HaRolePublication[] {
  const out = new Map<string, HaRolePublication>();
  for (const r of Array.isArray(raw) ? (raw as Partial<HaRolePublication>[]) : []) {
    if (typeof r?.id !== 'string' || !HA_ROLE_MODES.includes(r.mode!)) continue;
    out.set(r.id, { id: r.id, mode: r.mode!, sensors: r.mode === 'devices' && r.sensors === true });
  }
  return [...out.values()];
}

// Canonical form: unknown values take the default; the actions of a line without its devices are off.
export function normalizePublication(raw?: unknown): HaPublication {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Raw;
  const d = DEFAULT_PUBLICATION;
  const lines = Object.fromEntries(HA_LINES.map((l) => {
    const m = r.lines?.[l];
    return [l, HA_LINE_MODES.includes(m as HaLineMode) ? m : d.lines[l]];
  })) as HaPublication['lines'];
  const flag = (v: unknown, def: boolean) => (typeof v === 'boolean' ? v : def);
  return {
    tops: flag(r.tops, d.tops),
    lines,
    actions: {
      apt: lines.apt === 'hosts' && flag(r.actions?.apt, false),
      docker: lines.docker === 'hosts' && flag(r.actions?.docker, false),
    },
    options: Object.fromEntries(HA_OPTIONS.map((o) => [o, flag(r.options?.[o], d.options[o])])) as HaPublication['options'],
    roles: normalizeRoles(r.roles),
  };
}

// The actions a publication lets Home Assistant run.
export function actionsOf(p: HaPublication): Set<JobAction> {
  return new Set<JobAction>([
    ...(p.actions.apt ? (['apt_update', 'apt_upgrade'] as const) : []),
    ...(p.actions.docker ? (['docker_check', 'docker_update'] as const) : []),
    ...(p.options.agentUpdate ? (['agent_update'] as const) : []),
  ]);
}

// The level of detail of before homelab#448. A line published by host stays so; the counters turn the others into
// summaries (they gave those totals); the actions go to the lines published by host, and to the agent.
// Probes and equipments are no longer published (lot 2 brings back the Omada and ESPHome devices).
export function publicationOfDetail(detail?: Partial<HaDetail>): HaPublication {
  const level = detail?.level ?? 'minimal';
  if (level === 'minimal') return normalizePublication({ tops: true, lines: { apt: 'none', docker: 'none', backup: 'none' } });
  if (level === 'standard') {
    return normalizePublication({ tops: true, lines: { apt: 'hosts', docker: 'hosts', backup: 'hosts' }, options: { ups: true } });
  }
  if (level === 'full') return normalizePublication(FULL_PUBLICATION);
  const has = (s: HaDetail['sections'][number]) => !!detail?.sections?.includes(s);
  const rest: HaLineMode = has('counters') ? 'summary' : 'none';
  const actions = has('actions');
  return normalizePublication({
    tops: has('tops'),
    lines: Object.fromEntries(HA_LINES.map((l) => [l, has(l) ? 'hosts' : rest])),
    actions: { apt: actions, docker: actions },
    options: { ups: has('ups'), sessions: has('sessions'), diagnostics: has('diagnostics'), agentUpdate: actions },
  });
}
