// Counts of a publication, per block of the screen of a role: the hub (root and sites), the hosts and the
// devices of the roles.
import { EQUIPMENT_PREFIX, ESPHOME_PREFIX, OMADA_PREFIX, ROOT_ID, SITE_PREFIX, type Device } from './device.js';

export function previewOf(devices: Device[]) {
  const count = () => ({ devices: 0, entities: 0 });
  const blocks = { general: count(), hosts: count(), roles: count() };
  const ofRole = [EQUIPMENT_PREFIX, ESPHOME_PREFIX, OMADA_PREFIX];
  let actions = 0;
  for (const d of devices) {
    const block = d.id === ROOT_ID || d.id.startsWith(SITE_PREFIX) ? blocks.general : ofRole.some((p) => d.id.startsWith(p)) ? blocks.roles : blocks.hosts;
    const components = Object.values(d.discovery.components as Record<string, { command_topic?: string }>);
    block.devices++;
    block.entities += components.length;
    actions += components.filter((c) => c.command_topic).length;
  }
  const list = Object.values(blocks);
  return { devices: list.reduce((n, b) => n + b.devices, 0), entities: list.reduce((n, b) => n + b.entities, 0), actions, blocks };
}
