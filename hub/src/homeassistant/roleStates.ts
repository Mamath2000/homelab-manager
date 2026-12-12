// What the roles named by a publication see, for roleBlock (roles.ts): the devices of the last poll of an Omada
// controller, the ESPHome devices of the broker of an ESPHome role, and the information of the other roles.
import { omada } from '../db.js';
import { esphomeDevices } from '../esphome.js';
import { omadaPollOf } from '../omadaSync.js';
import { probeEngine } from '../probes.js';
import { allRoles, esphomeRoles } from '../roles.js';
import type { EquipmentDoc, HaPublication, OmadaControllerRole } from '../types.js';
import { infoRoleStates } from './roleInfo.js';
import type { RoleState } from './roles.js';

export async function roleStates(pub: HaPublication, equipments: EquipmentDoc[]): Promise<RoleState[]> {
  const chosen = new Set(pub.roles.map((r) => r.id));
  const linked = new Map(equipments.filter((e) => e.externalId).map((e) => [`${e.source}:${e.externalId}`, e._id.toHexString()]));
  const out: RoleState[] = [];
  for (const role of allRoles().filter((r): r is OmadaControllerRole => r.type === 'omada-controller' && chosen.has(r._id))) {
    const state = await omada.findOne({ _id: role._id });
    const poll = omadaPollOf(role._id);
    out.push({
      id: role._id, name: role.name, type: 'omada', siteId: role.config.siteId,
      online: poll?.polledAt ? !poll.pollError : null,
      devices: (state?.devices ?? []).map((d) => {
        const equipmentId = linked.get(`omada:${d.mac}`);
        return {
          ref: d.mac, name: d.name, model: d.model, online: d.connected, ip: d.ip, firmware: d.firmware, cpu: d.cpu, mem: d.mem,
          equipmentId, alertIds: equipmentId ? [equipmentId] : [],
        };
      }),
    });
  }
  for (const role of esphomeRoles().filter((r) => chosen.has(r._id))) {
    const broker = probeEngine()?.pool.status(role.config.brokerId)?.state;
    out.push({
      id: role._id, name: role.name, type: 'esphome', siteId: role.config.siteId,
      online: !broker || broker === 'connecting' ? null : broker === 'connected',
      devices: esphomeDevices(role.config.brokerId).map((d) => {
        const key = `${d.brokerId}/${d.uniqueId}`;
        const equipmentId = linked.get(`esphome:${key}`);
        // its sub-devices are equipments below it
        const alertIds = equipments.filter((e) => e.source === 'esphome' && (e.externalId === key || e.externalId?.startsWith(`${key}/`))).map((e) => e._id.toHexString());
        return {
          ref: d.uniqueId, name: d.info?.name ?? d.uniqueId, model: 'ESPHome', online: d.lwt === null ? null : d.lwt === 'online',
          ip: d.info?.ip, firmware: d.info?.version, equipmentId, alertIds,
        };
      }),
    });
  }
  return [...out, ...(await infoRoleStates(chosen))];
}
