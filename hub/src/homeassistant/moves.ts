// Entities that leave a device still published or removed (a part or an action unticked, an entity moved to the device
// of its host): Home Assistant is told to remove them first, then the devices take or get back the unique ids.
import type { Device } from './device.js';

type Components = Record<string, { platform: string; unique_id?: string }>;
export type Announced = Map<string, Components>; // device id -> its components, as last published

export const componentsOf = (devices: Device[]): Announced => new Map(devices.map((d) => [d.id, d.discovery.components as Components]));

// stubs: components to publish with their platform only (the documented removal), per device that stays.
// held: devices taking a unique id another device still holds, to announce at the next publication.
export function planMoves(previous: Announced, devices: Device[]) {
  const current = componentsOf(devices);
  const stubs = new Map<string, Record<string, { platform: string }>>();
  const freed = new Map<string, string>(); // unique id -> device that had it
  for (const [id, before] of previous) {
    const now = current.get(id);
    for (const [key, c] of Object.entries(before)) {
      if (now?.[key]) continue;
      if (c.unique_id) freed.set(c.unique_id, id);
      if (now) stubs.set(id, { ...stubs.get(id), [key]: { platform: c.platform } });
    }
  }
  const held = new Set<string>();
  for (const [id, components] of current) {
    if (Object.values(components).some((c) => c.unique_id && freed.has(c.unique_id) && freed.get(c.unique_id) !== id)) held.add(id);
  }
  return { stubs, held };
}
