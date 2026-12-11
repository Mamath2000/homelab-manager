// The summaries (homelab#448): one binary_sensor per line published as a summary, on the root and on each device of a
// site (its hosts only), the details as attributes. APT and Docker are `update` (on: something to update), the backups
// `problem` (on: a group late or failed). The rest (reboot, stale lists, a stack down) is in the alerts.
import type { HaLine } from '../types.js';
import type { BackupGroup } from './backups.js';
import type { Context } from './device.js';
import type { HostRow } from './hosts.js';

// longest list in the attributes (Home Assistant keeps the attributes of every state)
const MAX_LISTED = 20;

const LATE = new Set(['stale']);
const FAILED = new Set(['failed', 'task_failed']);

type Dev = ReturnType<Context['device']>;

function aptSummary(rows: HostRow[]) {
  const listed: { host: string; updates: number; security: number; reboot: boolean; haos: string[] }[] = [];
  let updates = 0;
  let security = 0;
  let toReboot = 0;
  let toClean = 0;
  for (const { state: { host } } of rows) {
    const r = host.apt;
    const sec = r?.upgradable.filter((p) => p.security).length ?? 0;
    const haos = ([['Home Assistant OS', host.info?.haos?.os], ['Home Assistant Core', host.info?.haos?.core]] as const)
      .filter(([, v]) => v?.available).map(([name]) => name);
    updates += r?.upgradable.length ?? 0;
    security += sec;
    if (r?.rebootRequired) toReboot++;
    if (r?.autoremovable?.length) toClean++;
    if (r?.upgradable.length || haos.length) listed.push({ host: host.name, updates: r?.upgradable.length ?? 0, security: sec, reboot: !!r?.rebootRequired, haos });
  }
  listed.sort((a, b) => b.security - a.security || b.updates - a.updates || a.host.localeCompare(b.host));
  return {
    on: listed.length > 0,
    attributes: { hosts_to_update: listed.length, updates, security, hosts_to_reboot: toReboot, hosts_to_clean: toClean, hosts: listed.slice(0, MAX_LISTED) },
  };
}

function dockerSummary(rows: HostRow[]) {
  const listed: { host: string; stack: string; images: number }[] = [];
  let stacks = 0;
  for (const { state: { host }, managed } of rows) {
    stacks += managed.length;
    for (const st of managed) if (st.updates > 0) listed.push({ host: host.name, stack: st.name, images: st.updates });
  }
  return { on: listed.length > 0, attributes: { stacks, stacks_to_update: listed.length, to_update: listed.slice(0, MAX_LISTED) } };
}

function backupSummary(rows: HostRow[], tracked: BackupGroup[]) {
  const names = new Map(rows.map(({ state: { host } }) => [host._id.toHexString(), host.name]));
  const mine = tracked.filter((g) => g.hostId && names.has(g.hostId));
  const wrong = mine.filter((g) => LATE.has(g.state) || FAILED.has(g.state));
  return {
    on: wrong.length > 0,
    attributes: {
      groups: mine.length,
      late: mine.filter((g) => LATE.has(g.state)).length,
      failed: mine.filter((g) => FAILED.has(g.state)).length,
      problems: wrong.slice(0, MAX_LISTED).map((g) => ({
        host: names.get(g.hostId!), id: g.backupId, state: g.state, last: g.lastBackup ? new Date(g.lastBackup).toISOString() : null,
      })),
    },
  };
}

const ENTITIES: Record<HaLine, { name: string; device_class: 'update' | 'problem'; icon: string }> = {
  apt: { name: 'Mises à jour APT', device_class: 'update', icon: 'mdi:package-up' },
  docker: { name: 'Mises à jour Docker', device_class: 'update', icon: 'mdi:docker' },
  backup: { name: 'Sauvegardes', device_class: 'problem', icon: 'mdi:backup-restore' },
};

// The summaries of the lines published as such, on one device (the root: every host of the scope; a site: its own).
export function summaries(ctx: Context, d: Dev, deviceKey: string, rows: HostRow[], tracked: BackupGroup[]) {
  const { topic } = ctx.opts;
  for (const line of ['apt', 'docker', 'backup'] as const) {
    if (ctx.pub.lines[line] !== 'summary') continue;
    const s = line === 'apt' ? aptSummary(rows) : line === 'docker' ? dockerSummary(rows) : backupSummary(rows, tracked);
    const key = `${line}_summary`;
    const { name, ...extra } = ENTITIES[line];
    d.binary(key, name, s.on, { ...extra, json_attributes_topic: `${topic}/${deviceKey}/${key}/attributes` });
    d.attributes(key, s.attributes);
  }
}
