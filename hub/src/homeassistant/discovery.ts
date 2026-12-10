// ===============================
// Home Assistant device discovery (device-based format) + states
// ===============================
// Hierarchy (via_device):
//   Homelab Manager (root)
//   ├── one device per host: agent connectivity, alerts rolled up from its sub-components
//   │   └── one device per sub-component, with the details: APT, one per Docker compose stack, UPS
//   └── one device per equipment (section `equipments`): alerts and its probes
// With `groupBySite`, a device per site sits between the root and the hosts / equipments of that site (alerts rolled up);
// those without a known site stay under the root. With `siteId` (a home-assistant role of a site), only the hosts and
// equipments of that site are published, and the root sums them only.
// The probes of a host are entities of its device, or of the device of its stack.
// Retained topics: <topic>/lwt, <topic>/<device>/<entity>/state, <topic>/<device>/<entity>/set (commands);
// <device>: the host name as a slug (topicKeys), `manager` for the root.
import { sectionsOf } from './detail.js';
import { createContext, topicKeys, type BuildOptions, type HostState } from './device.js';
import { hostBlock } from './hosts.js';
import { equipmentBlock } from './equipments.js';
import { hubBlock } from './hub.js';

export { INSTALL, MQTT_ACTIONS, mqttActionAllowed, PRESS, ROOT_ID, ROOT_KEY, NODE_ID, discoveryTopic, parseDiscoveryTopic, deviceOf, topicKeys } from './device.js';
export type { BuildOptions, Command, Device, EquipmentState, HostState } from './device.js';

export function build(all: HostState[], opts: BuildOptions) {
  const ctx = createContext(opts, sectionsOf(opts.detail ?? { level: 'full', sections: [] }));
  const hosts = all.filter((h) => ctx.inScope(h.host.siteId));
  const published = new Set(hosts.map((h) => h.host._id.toHexString()));
  // followed: groups attached to a published host (gone ones are reported as alerts only)
  const tracked = (opts.backups?.groups ?? []).filter((g) => g.hostId && published.has(g.hostId));
  // from every host, published or not: the topics of a host do not depend on which hosts a role publishes
  const keys = topicKeys(all.map((h) => h.host));

  const totals = hostBlock(ctx, hosts, keys, tracked);
  const equipments = equipmentBlock(ctx);
  hubBlock(ctx, hosts, equipments, totals, tracked);

  return { devices: ctx.devices, commands: ctx.commands };
}
