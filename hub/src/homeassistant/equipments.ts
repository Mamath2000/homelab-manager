// The equipments have no device for now (homelab#448: the Omada and ESPHome ones come back with their roles); their
// alerts roll up to the root and their site.
import { hostAlerts as rolledUp } from './alerts.js';
import type { Context } from './device.js';

// Every equipment of the scope counts in the alerts of the root; returns them all.
export function equipmentBlock(ctx: Context) {
  const { opts, inScope, toSite, allAlerts } = ctx;
  const equipments = (opts.equipments ?? []).filter((e) => inScope(e.equipment.siteId));
  for (const { equipment: e, status } of equipments) {
    const list = rolledUp(status).map((a) => ({ ...a, host: e.name }));
    allAlerts.push(...list);
    toSite(e.siteId, list);
  }
  return equipments;
}
