// Backups (Proxmox Backup Server, Proxmox VE, Home Assistant): the sub-device of a host (its summary: summary.ts).
import { alertsOf } from './alerts.js';
import type { HostStatus } from '../monitoring.js';
import type { HostDoc } from '../types.js';
import { diag, type BuildOptions, type Context } from './device.js';

export type BackupGroup = NonNullable<BuildOptions['backups']>['groups'][number];

// tracked: the groups attached to a host of the scope
export function hostBackups(
  ctx: Context,
  { host, hid, hostId, hostKey, status }: { host: HostDoc; hid: string; hostId: string; hostKey: string; status: HostStatus },
  tracked: BackupGroup[],
) {
  const { hubUrl, topic } = ctx.opts;
  const { device } = ctx;
  const hostTopic = `${topic}/${hostKey}`;
  // --- backups of the host (Proxmox Backup Server, Home Assistant)
  const mine = tracked.filter((g) => g.hostId === hid);
  const backup = alertsOf(status.domains.backup, 'backup');
  if (mine.length) {
    const model = [
      ...(mine.some((g) => g.source !== 'haos' && g.source !== 'pve-storage') ? ['Proxmox Backup Server'] : []),
      ...(mine.some((g) => g.source === 'pve-storage') ? ['Proxmox VE'] : []),
      ...(mine.some((g) => g.source === 'haos') ? ['Home Assistant'] : []),
    ].join(' · ');
    const d = device(`${hostId}_backup`, `${hostKey}_backup`, {
      name: `${host.name} · Sauvegardes`, model, via_device: hostId,
      ...(hubUrl ? { configuration_url: `${hubUrl}/backups?host=${hid}` } : {}),
    }, []);
    const last = Math.max(...mine.map((g) => g.lastBackup));
    // placeholders of PVE jobs never backed up have no date
    d.sensor('last_backup', 'Dernière sauvegarde', last ? new Date(last).toISOString() : null, {
      device_class: 'timestamp', json_attributes_topic: `${hostTopic}_backup/last_backup/attributes`,
    });
    d.attributes('last_backup', {
      groups: mine.map((g) => ({ id: g.backupId, state: g.state, last: g.lastBackup ? new Date(g.lastBackup).toISOString() : null })),
    });
    d.sensor('late', 'Sauvegardes en retard', mine.filter((g) => g.state === 'stale').length, { icon: 'mdi:backup-restore', state_class: 'measurement' });
    d.alerts(backup, diag);
    d.finish();
  }
}
