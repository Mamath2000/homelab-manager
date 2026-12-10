// The hub itself: a device per site (grouped) and the root, its counters, tops, alerts and actions.
import { hasApt } from '../types.js';
import { ROOT_ID, ROOT_KEY, SITE_PREFIX, type Context, type EquipmentState, type HostState } from './device.js';
import { backupCounters, type BackupGroup } from './backups.js';
import type { HostTotals } from './hosts.js';

export function hubBlock(ctx: Context, hosts: HostState[], equipments: EquipmentState[], totals: HostTotals, tracked: BackupGroup[]) {
  const { topic, version, hubUrl, sites = [] } = ctx.opts;
  const { global, groupBySite, device, allAlerts, siteAlerts } = ctx;
  const { updates, security, toUpdate, toReboot, toClean, stacks, stacksToUpdate, withDocker, loads } = totals;
  const online = hosts.filter((h) => h.online);

  // --- sites (grouped): alerts rolled up from their hosts and equipments; only those that have some
  if (groupBySite) {
    for (const site of sites) {
      const list = siteAlerts.get(site.id);
      const hasChild = list !== undefined || hosts.some((h) => h.host.siteId === site.id) || equipments.some((e) => e.equipment.siteId === site.id);
      if (!hasChild) continue;
      const d = device(`${SITE_PREFIX}${site.id}`, `site_${site.id}`, { name: site.name, model: 'Site', via_device: ROOT_ID });
      d.alerts(list ?? []);
      d.finish();
    }
  }

  // --- root
  const root = device(ROOT_ID, ROOT_KEY, {
    name: ctx.opts.rootName || 'Homelab Manager', model: 'Hub', sw_version: version, ...(hubUrl ? { configuration_url: hubUrl } : {}),
  }, [], global);
  const ids = (list: HostState[]) => list.map((h) => h.host._id.toHexString());
  if (global.has('counters')) {
    root.sensor('hosts', 'Hôtes', hosts.length, { icon: 'mdi:server' });
    // a roaming host is expected to be offline
    root.sensor('hosts_offline', 'Hôtes hors ligne', hosts.filter((h) => !h.online && !h.host.roaming).length, { icon: 'mdi:server-network-off' });
    root.sensor('updates', 'Mises à jour disponibles', updates, { icon: 'mdi:package-up' });
    root.sensor('security', 'Mises à jour de sécurité', security, { icon: 'mdi:shield-alert-outline' });
    root.sensor('hosts_to_update', 'Hôtes à mettre à jour', toUpdate, { icon: 'mdi:server-plus' });
    root.sensor('hosts_to_reboot', 'Hôtes à redémarrer', toReboot, { icon: 'mdi:restart-alert' });
    root.sensor('agents_outdated', 'Agents à mettre à jour', hosts.filter((h) => h.agentOutdated).length, { icon: 'mdi:update' });
    root.sensor('hosts_to_clean', 'Hôtes à nettoyer', toClean, { icon: 'mdi:broom' });
    if (withDocker) {
      root.sensor('stacks', 'Stacks Docker', stacks, { icon: 'mdi:docker' });
      root.sensor('stacks_to_update', 'Stacks à mettre à jour', stacksToUpdate, { icon: 'mdi:update' });
    }
    backupCounters(ctx, root, tracked);
  }
  if (global.has('equipments')) {
    root.sensor('equipments', 'Équipements', equipments.length, { icon: 'mdi:router-network' });
    root.sensor('equipments_alert', 'Équipements en alerte', equipments.filter((e) => e.status.level === 'alert').length, { icon: 'mdi:router-network-wireless' });
  }
  if (global.has('tops')) {
    // five busiest hosts per metric: state = the first, the ranking in attributes
    const round = (n: number) => Math.round(n * 10) / 10;
    const top = (key: string, name: string, icon: string, metric: 'cpu' | 'mem' | 'disk') => {
      const ranked = loads
        .filter((l) => l[metric] !== null)
        .sort((x, y) => (y[metric] as number) - (x[metric] as number))
        .slice(0, 5);
      root.sensor(key, name, ranked[0]?.name ?? null, { icon, json_attributes_topic: `${topic}/${ROOT_KEY}/${key}/attributes` });
      const attrs: Record<string, string | number | null> = {};
      for (let i = 0; i < 5; i++) {
        const r = ranked[i];
        attrs[`top${i + 1}_name`] = r?.name ?? null;
        attrs[`top${i + 1}_${metric}`] = r ? round(r[metric] as number) : null;
        if (metric === 'disk') attrs[`top${i + 1}_volume`] = r?.volume ?? null;
      }
      root.attributes(key, attrs);
    };
    top('top_cpu', 'Top CPU', 'mdi:cpu-64-bit', 'cpu');
    top('top_mem', 'Top mémoire', 'mdi:memory', 'mem');
    top('top_disk', 'Top disque', 'mdi:harddisk', 'disk');
  }
  root.alerts(allAlerts);
  root.button('check_all', 'Tout vérifier', { action: 'apt_update', hostIds: ids(online.filter((h) => hasApt(h.host))) }, { icon: 'mdi:refresh' });
  root.finish();
}
