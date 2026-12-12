// The roles that see no device (homelab#449): their connectivity and a few measures, from what the hub already
// collects. Their site is the one of the host (or equipment) that carries them.
import { brokerAnonymous } from '../brokerAnonymous.js';
import { equipments, guests, hosts, roles, storageUsage } from '../db.js';
import { logPollOf } from '../logs.js';
import { loadRemoteSettings } from '../offsite.js';
import { loadPbsSettings } from '../pbs.js';
import { probeEngine } from '../probes.js';
import { allRoles } from '../roles.js';
import type { RoleDoc } from '../types.js';
import { bridgeStatusOf } from './bridge.js';
import type { RoleInfo, RoleState } from './roles.js';

export const INFO_ROLE_TYPES = ['pbs-primary', 'pbs-offsite', 'pve-cluster', 'mqtt-broker', 'log-server'] as const;
export type InfoRole = Extract<RoleDoc, { type: (typeof INFO_ROLE_TYPES)[number] }>;

export const infoRoles = () => allRoles().filter((r): r is InfoRole => (INFO_ROLE_TYPES as readonly string[]).includes(r.type));

export async function roleSite(r: RoleDoc): Promise<string | undefined> {
  if (r.carrier.kind === 'hub') return undefined;
  const carrier = await (r.carrier.kind === 'host' ? hosts : equipments).findOne({ _id: r.carrier.id }, { projection: { siteId: 1 } });
  return carrier?.siteId ?? undefined;
}

const polled = (at: Date | undefined, error: string | null | undefined) => (at ? !error : null);

export function datastoreInfo(roleName: string, store: string, usage?: { used: number; total: number } | null): RoleInfo {
  const { used, total } = usage ?? {};
  return {
    key: `store_${store.replace(/[^a-z0-9_-]/gi, '_')}`,
    name: `${roleName} · ${store}`,
    value: total ? Math.round(((used ?? 0) / total) * 1000) / 10 : null,
    extra: { icon: 'mdi:database', unit_of_measurement: '%', state_class: 'measurement' },
    attributes: { used: used ?? null, total: total ?? null },
  };
}

async function stateOf(r: InfoRole): Promise<{ online: boolean | null; info: RoleInfo[] }> {
  switch (r.type) {
    // the settings are read again: the cache of the roles does not follow the polls
    case 'pbs-primary': {
      const s = await loadPbsSettings();
      return { online: polled(s.polledAt, s.pollError), info: (s.datastores ?? []).map((d) => datastoreInfo(r.name, d.store, d)) };
    }
    case 'pbs-offsite': {
      const s = await loadRemoteSettings();
      const usage = s.store ? await storageUsage.findOne({ source: 'offsite', store: s.store }, { sort: { day: -1 } }) : null;
      return { online: polled(s.polledAt, s.pollError || s.agentError), info: s.store ? [datastoreInfo(r.name, s.store, usage)] : [] };
    }
    case 'pve-cluster': {
      const fresh = await roles.findOne({ _id: r._id });
      const c = fresh?.type === 'pve-cluster' ? fresh.config : r.config;
      const count = async (type: 'qemu' | 'lxc') => (c.polledAt ? guests.countDocuments({ cluster: c.cluster, type }) : null);
      return {
        online: polled(c.polledAt, c.pollError),
        info: [
          { key: 'vms', name: `VM ${r.name}`, value: await count('qemu'), extra: { icon: 'mdi:monitor', state_class: 'measurement' } },
          { key: 'cts', name: `CT ${r.name}`, value: await count('lxc'), extra: { icon: 'mdi:package-variant-closed', state_class: 'measurement' } },
        ],
      };
    }
    case 'mqtt-broker': {
      // the connections of the probes and of the bridge: an error of either shows
      const states = [probeEngine()?.pool.status(r._id)?.state, bridgeStatusOf(r._id)?.state];
      return {
        online: states.includes('error') ? false : states.includes('connected') ? true : null,
        info: [
          { key: 'anonymous', name: `Accès anonyme ${r.name}`, binary: true, value: brokerAnonymous(r._id), extra: { icon: 'mdi:incognito' } },
          { key: 'managed', name: `Comptes gérés ${r.name}`, binary: true, value: !!r.config.dynsec, extra: { icon: 'mdi:account-key' } },
        ],
      };
    }
    case 'log-server': {
      const p = logPollOf(r._id);
      return {
        online: polled(p?.polledAt, p?.pollError),
        info: [{ key: 'senders', name: `Émetteurs 24 h ${r.name}`, value: p && !p.pollError ? p.senders.length : null, extra: { icon: 'mdi:server-network', state_class: 'measurement' } }],
      };
    }
  }
}

export async function infoRoleStates(chosen: Set<string>): Promise<RoleState[]> {
  return Promise.all(
    infoRoles()
      .filter((r) => chosen.has(r._id))
      .map(async (r) => ({ id: r._id, name: r.name, type: 'info' as const, siteId: await roleSite(r), devices: [], ...(await stateOf(r)) })),
  );
}
