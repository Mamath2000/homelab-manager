// ===============================
// Home Assistant device discovery (device-based format) + states
// ===============================
// What is published follows the publication of the role (publication.ts, homelab#448). Hierarchy (via_device):
//   Homelab Manager (root): alerts of the whole scope, summaries of the lines published as such, tops
//   ├── one device per host a line or an option brings: connectivity, alerts rolled up from its sub-components
//   │   └── one device per sub-component, with the details: APT, one per Docker compose stack, backups, UPS
// With `groupBySite`, a device per site sits between the root and the hosts of that site (alerts and summaries of its
// hosts); those without a known site stay under the root. With `siteId` (a home-assistant role of a site), only the
// hosts of that site are read, and the root sums them only. Equipments and probes have no entity of
// their own, their alerts roll up; the Omada and ESPHome roles named by the publication add their devices (roles.ts).
// Retained topics: <topic>/lwt, <topic>/<device>/<entity>/state, <topic>/<device>/<entity>/set (commands);
// <device>: the host name as a slug (topicKeys), `manager` for the root.
import { FULL_PUBLICATION } from './publication.js';
import { createContext, topicKeys, type BuildOptions, type HostState } from './device.js';
import { hostBlock } from './hosts.js';
import { equipmentBlock } from './equipments.js';
import { hubBlock } from './hub.js';
import { roleBlock } from './roles.js';

export { INSTALL, MQTT_ACTIONS, mqttActionAllowed, PRESS, ROOT_ID, ROOT_KEY, NODE_ID, discoveryTopic, parseDiscoveryTopic, deviceOf, topicKeys } from './device.js';
export type { BuildOptions, Command, Device, EquipmentState, HostState } from './device.js';
export type { RoleDevice, RoleState } from './roles.js';

export function build(all: HostState[], opts: BuildOptions) {
  const ctx = createContext(opts, opts.publication ?? FULL_PUBLICATION);
  const hosts = all.filter((h) => ctx.inScope(h.host.siteId));
  const inScope = new Set(hosts.map((h) => h.host._id.toHexString()));
  // followed: groups attached to a host of the scope (gone ones are reported as alerts only)
  const tracked = (opts.backups?.groups ?? []).filter((g) => g.hostId && inScope.has(g.hostId));
  // from every host, published or not: the topics of a host do not depend on which hosts a role publishes
  const keys = topicKeys(all.map((h) => h.host));

  const totals = hostBlock(ctx, hosts, keys, tracked);
  const equipments = equipmentBlock(ctx);
  const roles = roleBlock(ctx, equipments);
  hubBlock(ctx, equipments, roles, totals, tracked);

  return { devices: ctx.devices, commands: ctx.commands };
}
