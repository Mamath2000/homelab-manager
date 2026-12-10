// What the blocks of the discovery share: constants, topics, types and the builder of a device.
import type { EquipmentDoc, HaDetail, HaSection, HostDoc, JobAction, ProbeDoc, ProbeTarget } from '../types.js';
import type { HostStatus } from '../monitoring.js';
import type { Alert } from './alerts.js';

// Actions Home Assistant may run through MQTT: the updates only (F-03). Whoever can write on the broker may send
// them (MQTT does not say who), so neither a reboot, a stop or a restart of a stack, nor a cleanup of packages.
export const MQTT_ACTIONS: readonly JobAction[] = ['apt_update', 'apt_upgrade', 'docker_check', 'docker_update', 'agent_update'];
export const mqttActionAllowed = (a: JobAction) => MQTT_ACTIONS.includes(a);

export const PRESS = 'PRESS';
export const INSTALL = 'INSTALL';
export const ROOT_ID = 'homelab_manager';
// all the hub's configs under one node id: <prefix>/device/homelab/<object id>/config
export const NODE_ID = 'homelab';
// device id of a site, of an equipment
export const SITE_PREFIX = 'hm_site_';
export const EQUIPMENT_PREFIX = 'hm_eq_';

// topic segment of the root device; no host gets it
export const ROOT_KEY = 'manager';

// key: the device's segment in the topics (topicKeys), its id stays in the unique ids
export function discoveryTopic(prefix: string, key: string) {
  return `${prefix}/device/${NODE_ID}/${key}/config`;
}

// Whether a topic is a discovery config of the hub, current (<prefix>/device/homelab/<key>/config) or legacy
// (<prefix>/device/<id>/config, up to 0.1.6). The device it belongs to is in its payload (deviceOf).
export function parseDiscoveryTopic(prefix: string, topic: string): { legacy: boolean } | null {
  const base = `${prefix}/device/`;
  if (!topic.startsWith(base) || !topic.endsWith('/config')) return null;
  const path = topic.slice(base.length, -'/config'.length).split('/');
  if (path.length === 2 && path[0] === NODE_ID) return { legacy: false };
  if (path.length === 1 && /^(homelab_manager|hm_[0-9a-f]{24}(_[a-z]+)?)$/.test(path[0])) return { legacy: true };
  return null;
}

// Device id of a retained discovery config (its first identifier), null when it is not one.
export function deviceOf(payload: string): string | null {
  try {
    const id = (JSON.parse(payload) as { device?: { identifiers?: unknown[] } }).device?.identifiers?.[0];
    return typeof id === 'string' ? id : null;
  } catch {
    return null;
  }
}

export const slug = (name: string) =>
  name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

// Readable topic segment of each host (by id): its name as a slug. On a clash the oldest host keeps it,
// the others get the end of their id; renaming a host moves its topics (the bridge moves the devices).
export function topicKeys(all: Pick<HostDoc, '_id' | 'name'>[]) {
  const keys = new Map<string, string>();
  const taken = new Set([ROOT_KEY]);
  for (const h of [...all].sort((a, b) => a._id.toHexString().localeCompare(b._id.toHexString()))) {
    const hid = h._id.toHexString();
    const base = slug(h.name) || 'host';
    const key = taken.has(base) ? `${base}_${hid.slice(-6)}` : base;
    taken.add(key);
    keys.set(hid, key);
  }
  return keys;
}

export interface HostState {
  host: HostDoc;
  online: boolean;
  busy: boolean; // a job is running on the host
  agentOutdated?: boolean | null;
  latestAgentVersion?: string | null;
  status?: HostStatus; // registry status (monitoring.ts); computed without backup groups when missing
  probes?: ProbeDoc[]; // probes attached to the host (probes.ts)
}

export interface EquipmentState {
  equipment: EquipmentDoc;
  status: HostStatus; // evaluateEquipment (monitoring.ts)
  probes: ProbeDoc[];
}

// What a probe checks, in a few words for the attributes of its entity
function targetText(t: ProbeTarget) {
  switch (t.type) {
    case 'mqtt': return `${t.brokerId} · ${t.topic}`;
    case 'ping': return t.host;
    case 'tcp': return `${t.host}:${t.port}`;
    case 'http': return t.url;
  }
}

export interface Command {
  payload: string;
  action: JobAction;
  hostIds: string[];
  // docker actions: the stack they apply to
  target?: { stack: string };
}

export interface Device {
  id: string;
  key: string; // segment of its topics
  discoveryTopic: string;
  discovery: Record<string, unknown>;
  states: [string, string][];
}

export interface BuildOptions {
  topic: string;
  discoveryPrefix: string;
  version: string;
  hubUrl?: string;
  // entities published (see detail.ts); absent: everything
  detail?: HaDetail;
  // equipments (published with the section `equipments`) and the sites of the homelab
  equipments?: EquipmentState[];
  sites?: { id: string; name: string }[];
  // a device per site between the root and its hosts / equipments (not with siteId)
  groupBySite?: boolean;
  // only the hosts and equipments of this site (a role of a site, homelab#361); absent: the whole homelab
  siteId?: string;
  // name of the root device; absent: Homelab Manager
  rootName?: string;
  // backup groups of the PBS (see pbs.ts) and the space of its datastores
  backups?: {
    // source: see BackupDoc (haos: Home Assistant backups, the others are on the PBS)
    groups: { id: string; backupId: string; hostId: string | null; state: string; lastBackup: number; source?: string }[];
    datastores: { store: string; total: number; used: number }[];
  };
}

type Component = Record<string, unknown>;

// device a host / equipment hangs from: its site when grouped and known, else the root
export function createContext(opts: BuildOptions, global: Set<HaSection>) {
  const { topic, discoveryPrefix, version, sites = [], siteId } = opts;
  const groupBySite = !siteId && !!opts.groupBySite;
  const devices: Device[] = [];
  const commands = new Map<string, Command>();
  const availability = [{ topic: `${topic}/lwt` }];
  const origin = { name: 'Homelab Manager', sw_version: version, support_url: 'https://github.com/Mamath2000/homelab-manager' };

  // extra: availability topics on top of the hub's (all must be available)
  // sec: sections published for this device; without 'diagnostics' / 'actions' those entities are left out
  function device(
    id: string,
    key: string,
    info: Record<string, unknown>,
    extra: { topic: string; payload_available: string; payload_not_available: string }[] = [],
    sec: Set<HaSection> = global,
  ) {
    const t = (entity: string, suffix = 'state') => `${topic}/${key}/${entity}/${suffix}`;
    const hidden = (c: Component) => c.entity_category === 'diagnostic' && !sec.has('diagnostics');
    const components: Record<string, Component> = {};
    const states: [string, string][] = [];
    const add = (key: string, platform: string, name: string, extra: Component) => {
      components[key] = { platform, unique_id: `${id}_${key}`, name, ...extra };
    };

    const dev = {
      sensor(key: string, name: string, value: string | number | null, extra: Component = {}) {
        if (hidden(extra)) return;
        add(key, 'sensor', name, { state_topic: t(key), ...extra });
        // an empty payload makes Home Assistant show "unknown"
        states.push([t(key), value === null ? '' : String(value)]);
      },
      attributes(key: string, value: unknown) {
        states.push([t(key, 'attributes'), JSON.stringify(value)]);
      },
      binary(key: string, name: string, on: boolean, extra: Component = {}) {
        if (hidden(extra)) return;
        add(key, 'binary_sensor', name, { state_topic: t(key), payload_on: 'ON', payload_off: 'OFF', ...extra });
        states.push([t(key), on ? 'ON' : 'OFF']);
      },
      // count + "problem" flag, details as attributes
      alerts(list: Alert[], extra: Component = {}) {
        if (hidden(extra)) return;
        add('alerts', 'sensor', 'Alertes', {
          state_topic: t('alerts'), json_attributes_topic: t('alerts', 'attributes'), icon: 'mdi:alert-outline', ...extra,
        });
        states.push([t('alerts'), String(list.length)]);
        states.push([t('alerts', 'attributes'), JSON.stringify({
          critical: list.filter((a) => a.level === 'critical').length,
          alerts: list.slice(0, 20),
        })]);
        dev.binary('problem', 'Problème', list.length > 0, { device_class: 'problem', ...extra });
      },
      // up / down; unavailable when the probe cannot be read (unknown: the service is not judged). The hub measures
      // it, whatever the agent does: the availability of the device (connectivity of the host) does not apply.
      probe(p: ProbeDoc, readable: boolean) {
        const key = `probe_${p._id.toHexString()}`;
        // ends with /state like the other states: the bridge removes the retained ones nothing publishes any more
        const available = `${key}_available`;
        add(key, 'binary_sensor', p.name, {
          state_topic: t(key), payload_on: 'ON', payload_off: 'OFF', device_class: 'connectivity', json_attributes_topic: t(key, 'attributes'),
          availability: [...availability, { topic: t(available), payload_available: 'ON', payload_not_available: 'OFF' }],
          availability_mode: 'all',
        });
        states.push([t(key), p.state === 'up' ? 'ON' : 'OFF']);
        states.push([t(available), readable ? 'ON' : 'OFF']);
        dev.attributes(key, {
          type: p.target.type,
          target: targetText(p.target),
          since: p.since ? new Date(p.since).toISOString() : null,
          message: p.message ?? null,
        });
      },
      button(key: string, name: string, cmd: Omit<Command, 'payload'>, extra: Component = {}) {
        if (!sec.has('actions') || !mqttActionAllowed(cmd.action)) return;
        add(key, 'button', name, { command_topic: t(key, 'set'), payload_press: PRESS, ...extra });
        commands.set(t(key, 'set'), { payload: PRESS, ...cmd });
      },
      update(key: string, name: string, state: Record<string, unknown>, cmd: Omit<Command, 'payload'>, extra: Component = {}) {
        if (!sec.has('actions') || !mqttActionAllowed(cmd.action)) return;
        add(key, 'update', name, { state_topic: t(key), command_topic: t(key, 'set'), payload_install: INSTALL, ...extra });
        states.push([t(key), JSON.stringify(state)]);
        commands.set(t(key, 'set'), { payload: INSTALL, ...cmd });
      },
      // read only (no command_topic): Home Assistant shows the versions, nothing can be installed from it
      version(key: string, name: string, state: Record<string, unknown>, extra: Component = {}) {
        add(key, 'update', name, { state_topic: t(key), ...extra });
        states.push([t(key), JSON.stringify(state)]);
      },
      finish() {
        devices.push({
          id,
          key,
          discoveryTopic: discoveryTopic(discoveryPrefix, key),
          discovery: {
            device: { identifiers: [id], manufacturer: 'Homelab Manager', ...info },
            origin,
            ...(extra.length ? { availability: [...availability, ...extra], availability_mode: 'all' } : { availability }),
            components,
          },
          states,
        });
      },
    };
    return dev;
  }

  const allAlerts: Alert[] = [];
  // device a host / equipment hangs from: its site when grouped and known, else the root
  const known = new Set(sites.map((x) => x.id));
  const parentOf = (siteId?: string) => (groupBySite && siteId && known.has(siteId) ? `${SITE_PREFIX}${siteId}` : ROOT_ID);
  const siteAlerts = new Map<string, Alert[]>();
  const toSite = (siteId: string | undefined, list: Alert[]) => {
    if (parentOf(siteId) !== ROOT_ID) siteAlerts.set(siteId!, [...(siteAlerts.get(siteId!) ?? []), ...list]);
  };
  // a role of a site publishes the hosts and equipments of that site only: the others are left out of the totals
  const inScope = (s?: string) => !siteId || s === siteId;

  return { opts, global, groupBySite, inScope, devices, commands, availability, device, parentOf, toSite, allAlerts, siteAlerts };
}

export type Context = ReturnType<typeof createContext>;

export const diag = { entity_category: 'diagnostic' };

export const whileAgentOnline = (hostTopic: string) => ({ topic: `${hostTopic}/etat/state`, payload_available: 'ON', payload_not_available: 'OFF' });
