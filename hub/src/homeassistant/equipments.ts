// A device per equipment: alerts and probes, no agent.
import { TYPE_LABELS } from '../equipments.js';
import { hostAlerts as rolledUp } from './alerts.js';
import { diag, EQUIPMENT_PREFIX, slug, type Context } from './device.js';

export function equipmentBlock(ctx: Context) {
  const { opts, global, inScope, device, parentOf, toSite, allAlerts } = ctx;
  // --- equipments: alerts and probes, no agent (section `equipments`, global)
  const equipments = global.has('equipments') ? (opts.equipments ?? []).filter((e) => inScope(e.equipment.siteId)) : [];
  for (const { equipment: e, status, probes: own } of equipments) {
    const eid = e._id.toHexString();
    const list = rolledUp(status).map((a) => ({ ...a, host: e.name }));
    allAlerts.push(...list);
    toSite(e.siteId, list);
    const key = `eq_${slug(e.name) || 'equipment'}_${eid.slice(-6)}`;
    const d = device(`${EQUIPMENT_PREFIX}${eid}`, key, {
      name: e.name,
      model: TYPE_LABELS[e.type] ?? 'Équipement',
      via_device: parentOf(e.siteId),
      ...(e.ip ? { configuration_url: `http://${e.ip}` } : {}),
    });
    for (const p of own) d.probe(p, p.state === 'up' || p.state === 'down');
    d.alerts(list);
    d.sensor('ip', 'Adresse IP', e.ip ?? null, { icon: 'mdi:ip-network', ...diag });
    d.finish();
  }
  return equipments;
}
