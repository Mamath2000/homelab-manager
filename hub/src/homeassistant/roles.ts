// The roles of the hub a publication names (homelab#448): Omada controllers and ESPHome. Each one has a connectivity
// entity on the root or the site of the role (hub.ts, homelab#440). Alerts only: its alerts go there too. Devices: one device per device the role sees, registered as equipment or
// not; a registered one keeps the id and topics it had as equipment (its unique ids stay). A role that sees no device
// (PBS, PVE, MQTT broker, logs, homelab#449) publishes information beside its connectivity, never alerts.
import type { Alert } from './alerts.js';
import { hostAlerts as rolledUp } from './alerts.js';
import { diag, EQUIPMENT_PREFIX, ESPHOME_PREFIX, OMADA_PREFIX, slug, type Context, type EquipmentState } from './device.js';

export interface RoleDevice {
  ref: string; // Omada: MAC; ESPHome: unique id
  name: string;
  model: string;
  online: boolean | null; // null: unknown
  ip?: string;
  firmware?: string;
  cpu?: number;
  mem?: number;
  equipmentId?: string; // the equipment it is registered as
  alertIds: string[]; // equipments whose alerts are the role's (itself, its sub-devices)
}

// One entity of a role that sees no device: a flag (boolean) or a measure. null: unknown.
export interface RoleInfo {
  key: string; // end of its unique id (role_<id>_<key>)
  name: string;
  value: boolean | number | null;
  binary?: boolean;
  extra?: Record<string, unknown>;
  attributes?: Record<string, unknown>;
}

export interface RoleState {
  id: string;
  name: string;
  type: 'omada' | 'esphome' | 'info';
  info?: RoleInfo[]; // type info
  siteId?: string;
  online: boolean | null; // the connection of the hub to the role (controller, broker); null: unknown
  devices: RoleDevice[];
}

export interface PublishedRole {
  role: RoleState;
  alerts?: Alert[]; // published as alerts only
}

export function roleBlock(ctx: Context, equipments: EquipmentState[]) {
  const { opts, pub, inScope, device, parentOf } = ctx;
  const byId = new Map(equipments.map((e) => [e.equipment._id.toHexString(), e]));
  const alertsOf = (ids: string[]) => ids.flatMap((id) => {
    const e = byId.get(id);
    return e ? rolledUp(e.status).map((a) => ({ ...a, host: e.equipment.name })) : [];
  });

  const published: PublishedRole[] = [];
  const sites = new Set<string>(); // sites with something of a role
  for (const chosen of pub.roles) {
    const role = opts.roles?.find((r) => r.id === chosen.id);
    if (!role || !inScope(role.siteId)) continue;
    if (role.siteId) sites.add(role.siteId);
    if (role.type === 'info') {
      published.push({ role });
      continue;
    }
    if (chosen.mode === 'alerts') {
      published.push({ role, alerts: alertsOf(role.devices.flatMap((x) => x.alertIds)) });
      continue;
    }
    published.push({ role });
    for (const x of role.devices) {
      const tail = (x.equipmentId ?? x.ref).replace(/[^a-z0-9]/gi, '').slice(-6).toLowerCase();
      const [id, kind] = x.equipmentId
        ? [`${EQUIPMENT_PREFIX}${x.equipmentId}`, 'eq']
        : role.type === 'omada'
          ? [`${OMADA_PREFIX}${slug(x.ref)}`, 'omada']
          : [`${ESPHOME_PREFIX}${slug(x.ref)}`, 'esp'];
      const key = `${kind}_${slug(x.name) || 'device'}_${tail}`;
      const d = device(id, key, {
        name: x.name,
        model: x.model,
        via_device: parentOf(role.siteId),
        ...(x.ip ? { configuration_url: `http://${x.ip}` } : {}),
      });
      d.binary('etat', 'État', x.online, { device_class: 'connectivity' });
      if (chosen.sensors && role.type === 'omada') {
        const percent = { unit_of_measurement: '%', state_class: 'measurement' };
        d.sensor('cpu', 'CPU', x.cpu ?? null, { icon: 'mdi:cpu-64-bit', ...percent });
        d.sensor('mem', 'Mémoire', x.mem ?? null, { icon: 'mdi:memory', ...percent });
      }
      // only an equipment is monitored by the hub
      if (x.equipmentId) d.alerts(alertsOf(x.alertIds));
      d.sensor('ip', 'Adresse IP', x.ip ?? null, { icon: 'mdi:ip-network', ...diag });
      d.sensor('firmware', 'Firmware', x.firmware ?? null, { icon: 'mdi:chip', ...diag });
      d.finish();
    }
  }
  return { published, sites };
}
