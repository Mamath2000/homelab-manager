// The hub itself: a device per site (grouped) and the root, with their alerts and summaries, the tops and « Tout vérifier ».
import { hasApt } from '../types.js';
import { ROOT_ID, ROOT_KEY, SITE_PREFIX, type Context, type EquipmentState } from './device.js';
import type { BackupGroup } from './backups.js';
import type { HostTotals } from './hosts.js';
import { summaries } from './summary.js';
import type { PublishedRole } from './roles.js';

export function hubBlock(ctx: Context, equipments: EquipmentState[], roles: { published: PublishedRole[]; sites: Set<string> }, totals: HostTotals, tracked: BackupGroup[]) {
  const { topic, version, hubUrl, sites = [] } = ctx.opts;
  const { pub, groupBySite, device, parentOf, allAlerts, siteAlerts } = ctx;
  const { rows, published, loads } = totals;

  // the published roles: their entities on the site of the role, else on the root
  const ofRoles = (d: ReturnType<typeof device>, deviceKey: string, parent: string) => {
    for (const { role, alerts: list } of roles.published) {
      if (parentOf(role.siteId) !== parent) continue;
      d.binary(`role_${role.id}_connectivity`, `Connexion ${role.name}`, role.online, { device_class: 'connectivity' });
      for (const x of role.info ?? []) {
        const key = `role_${role.id}_${x.key}`;
        const extra = { ...x.extra, ...(x.attributes ? { json_attributes_topic: `${topic}/${deviceKey}/${key}/attributes` } : {}) };
        if (x.binary) d.binary(key, x.name, x.value as boolean | null, extra);
        else d.sensor(key, x.name, x.value as number | null, extra);
        if (x.attributes) d.attributes(key, x.attributes);
      }
      if (!list) continue;
      const key = `role_${role.id}_alerts`;
      d.sensor(key, `Alertes ${role.name}`, list.length, { icon: 'mdi:alert-outline', json_attributes_topic: `${topic}/${deviceKey}/${key}/attributes` });
      d.attributes(key, { critical: list.filter((a) => a.level === 'critical').length, alerts: list.slice(0, 20) });
      d.binary(`role_${role.id}_problem`, `Problème ${role.name}`, list.length > 0, { device_class: 'problem' });
    }
  };

  // --- sites (grouped): alerts rolled up from their hosts and equipments, summaries of their hosts; only those that
  // have some
  if (groupBySite) {
    for (const site of sites) {
      const id = `${SITE_PREFIX}${site.id}`;
      const mine = rows.filter((r) => parentOf(r.state.host.siteId) === id);
      const list = siteAlerts.get(site.id);
      const hasChild = list !== undefined || mine.length > 0 || roles.sites.has(site.id) || equipments.some((e) => e.equipment.siteId === site.id);
      if (!hasChild) continue;
      const key = `site_${site.id}`;
      const d = device(id, key, { name: site.name, model: 'Site', via_device: ROOT_ID });
      summaries(ctx, d, key, mine, tracked);
      d.alerts(list ?? []);
      ofRoles(d, key, id);
      d.finish();
    }
  }

  // --- root
  const root = device(ROOT_ID, ROOT_KEY, {
    name: ctx.opts.rootName || 'Homelab Manager', model: 'Hub', sw_version: version, ...(hubUrl ? { configuration_url: hubUrl } : {}),
  });
  summaries(ctx, root, ROOT_KEY, rows, tracked);
  if (pub.tops) {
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
  ofRoles(root, ROOT_KEY, ROOT_ID);
  // with the APT actions: the published hosts that are online and have APT
  const checkable = rows.filter(({ state: h }) => h.online && published.has(h.host._id.toHexString()) && hasApt(h.host));
  if (pub.lines.apt === 'hosts') root.button('check_all', 'Tout vérifier', { action: 'apt_update', hostIds: checkable.map((r) => r.state.host._id.toHexString()) }, { icon: 'mdi:refresh' });
  root.finish();
}
