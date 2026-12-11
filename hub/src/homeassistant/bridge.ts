import { ObjectId } from 'mongodb';
import mqtt, { type MqttClient } from 'mqtt';
import type { FastifyBaseLogger } from 'fastify';
import { agentOutdated, hostBinary } from '../agentBinaries.js';
import { loadAgentSettings } from '../agentUpdate.js';
import { isOnline } from '../agents.js';
import { evaluateAll, evaluateEquipments } from '../monitoring.js';
import { loadSites } from '../catalog.js';
import { config } from '../config.js';
import { isUnmanaged } from '../docker.js';
import { backups, equipments, hosts } from '../db.js';
import { backupState, loadPbsSettings, pbsConnected } from '../pbs.js';
import { subscribe } from '../events.js';
import { equipmentProbes, hostProbes, loadMqttBrokers } from '../probes.js';
import { HOME_ASSISTANT, runAs } from '../audit.js';
import { createJob, hasRunningJob } from '../jobs.js';
import { tlsKey, tlsOptions } from '../mqttTls.js';
import { haRoles } from '../roles.js';
import type { HaBridgeSettings, MqttTls } from '../types.js';
import { build, deviceOf, mqttActionAllowed, NODE_ID, parseDiscoveryTopic, type Command } from './discovery.js';
import { previewOf } from './preview.js';
import { roleStates } from './roleStates.js';
import { componentsOf, planMoves, type Announced } from './moves.js';

export type BridgeState = 'disabled' | 'connecting' | 'connected' | 'error';

let running: HomeAssistantBridges | null = null;

// Connection of the bridge that publishes to this broker role (null: none does, or it is stopped): shown on the broker.
export function bridgeStatusOf(brokerRoleId: string) {
  const b = running?.list().find((x) => x.brokerRoleId === brokerRoleId && x.state !== 'disabled');
  return b ? { state: b.state as Exclude<BridgeState, 'disabled'>, error: b.error } : null;
}

// The bridge of a home-assistant role (null: not started yet).
export const bridgeOf = (roleId: string) => running?.get(roleId) ?? null;

// Publishes the homelab (or one site of it) to one Home Assistant over MQTT and runs the commands it sends back: one per
// home-assistant role (homelab#361), each on its own broker.
export class HomeAssistantBridge {
  private client: MqttClient | null = null;
  private settings: HaBridgeSettings | null = null;
  private sent = new Map<string, string>(); // topic -> last published value
  private known = new Map<string, string>(); // announced devices: id -> discovery topic
  private states = new Set<string>(); // state topics of the current devices
  private components: Announced = new Map(); // entities of the announced devices
  private rendered = false; // known reflects the current devices
  private seen = new Map<string, string | null>(); // discovery configs of the hub found on the broker before the first publication: topic -> device id
  private seenStates = new Set<string>(); // retained states of the hub found on the broker before the first publication
  private watching: NodeJS.Timeout | null = null;
  private purging: Set<string> | null = null; // retained topics under <prefix>/device/homelab/ found while a republication purges them
  private commands = new Map<string, Command>();
  private timer: NodeJS.Timeout | null = null;
  private debounce: NodeJS.Timeout | null = null;
  private unsubscribe: (() => void) | null = null;
  state: BridgeState = 'disabled';
  error: string | null = null;
  lastPublishAt: Date | null = null;

  constructor(private log: FastifyBaseLogger) {}

  get brokerRoleId() {
    return this.settings?.brokerId ?? null;
  }

  status() {
    return { state: this.state, error: this.error, devices: this.known.size, lastPublishAt: this.lastPublishAt };
  }

  // next null: the role is gone, its devices are removed from Home Assistant
  async apply(next: HaBridgeSettings | null) {
    const prev = this.settings;
    const same =
      prev && next && prev.brokerId === next.brokerId && prev.broker === next.broker && prev.username === next.username &&
      prev.password === next.password && tlsKey(prev.tls) === tlsKey(next.tls) && prev.topic === next.topic && prev.discoveryPrefix === next.discoveryPrefix;
    if (same) {
      // only what is published changed: republish the devices
      this.settings = next;
      const shown = (x: HaBridgeSettings) => JSON.stringify([x.publicUrl, !!x.groupBySite, x.publication, x.mode, x.siteId ?? null, x.siteName ?? null]);
      if (shown(prev) !== shown(next)) this.refresh();
      return;
    }
    // devices are removed from Home Assistant when the role goes, moves to another broker role or to other topics (the
    // address of the same broker role may change: its host got another IP, the devices stay)
    const removeDevices = !next || prev?.brokerId !== next.brokerId || prev?.topic !== next.topic || prev?.discoveryPrefix !== next.discoveryPrefix;
    await this.stop(removeDevices);
    this.settings = next;
    // broker role gone or its host without an address yet: nothing to connect to
    if (next && !next.broker) {
      this.state = 'error';
      this.error = "adresse du broker MQTT inconnue (rôle supprimé ou hôte sans adresse)";
    } else if (next) this.start(next);
  }

  private start(s: HaBridgeSettings) {
    this.state = 'connecting';
    this.error = null;
    const client = mqtt.connect(s.broker, {
      username: s.username || undefined,
      password: s.password || undefined,
      ...tlsOptions(s.tls),
      clientId: `homelab-manager-${Math.random().toString(16).slice(2, 10)}`,
      reconnectPeriod: 5000,
      connectTimeout: 10_000,
      will: { topic: `${s.topic}/lwt`, payload: Buffer.from('offline'), qos: 1, retain: true },
    });
    this.client = client;

    client.on('connect', () => {
      this.log.info({ role: s.roleId, broker: s.broker }, 'Home Assistant: connected to the MQTT broker');
      this.state = 'connected';
      this.error = null;
      this.sent.clear();
      this.rendered = false;
      client.publish(`${s.topic}/lwt`, 'online', { qos: 1, retain: true });
      client.subscribe([`${s.discoveryPrefix}/status`, `${s.topic}/+/+/set`]);
      this.watchDiscovery(s);
      this.schedule(0);
    });
    client.on('error', (err) => {
      if (this.error !== err.message) this.log.warn({ role: s.roleId, err: err.message }, 'Home Assistant: MQTT error');
      this.state = 'error';
      this.error = err.message;
    });
    client.on('offline', () => {
      if (this.state === 'connected') this.state = 'connecting';
    });
    client.on('message', (topic, payload, packet) => this.onMessage(s, topic, payload.toString(), packet.retain));

    // hosts, jobs and agent connections all change what Home Assistant shows
    this.unsubscribe = subscribe((event) => {
      if (event === 'host' || event === 'host.deleted' || event === 'job' || event === 'backups' || event === 'probe' || event === 'equipment' || event === 'equipment.deleted') this.schedule(1000);
    });
    // time based states (stale package lists) without any event
    this.timer = setInterval(() => this.schedule(0), 60_000);
  }

  async stop(removeDevices: boolean) {
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.timer) clearInterval(this.timer);
    if (this.debounce) clearTimeout(this.debounce);
    if (this.watching) clearTimeout(this.watching);
    this.timer = this.debounce = this.watching = null;
    const client = this.client;
    const s = this.settings;
    this.client = null;
    if (client && s) {
      if (removeDevices && client.connected) {
        for (const topic of [...this.known.values(), ...this.states]) client.publish(topic, '', { qos: 1, retain: true });
        this.log.info({ devices: this.known.size }, 'Home Assistant: devices removed');
      }
      if (client.connected) client.publish(`${s.topic}/lwt`, 'offline', { qos: 1, retain: true });
      await new Promise<void>((resolve) => client.end(false, {}, () => resolve()));
    }
    if (removeDevices) {
      this.known.clear();
      this.states.clear();
      this.components.clear();
    }
    this.sent.clear();
    this.state = 'disabled';
    this.error = null;
  }

  // republishes the devices, e.g. after the hub URL changed
  refresh() {
    if (this.client) this.schedule(0);
  }

  // removes everything retained under <prefix>/device/homelab/# (whatever it is), then sends all the discovery
  // configs and states again
  republish() {
    const client = this.client;
    const s = this.settings;
    if (!client?.connected || !s) return false;
    if (this.purging) return true;
    this.log.info('Home Assistant: purging then publishing everything again (requested)');
    const filter = `${s.discoveryPrefix}/device/${NODE_ID}/#`;
    this.purging = new Set();
    // subscribing makes the broker send the retained messages: a short burst to collect them
    client.subscribe(filter);
    setTimeout(() => {
      const found = this.purging ?? new Set<string>();
      this.purging = null;
      client.unsubscribe(filter);
      for (const topic of found) client.publish(topic, '', { qos: 1, retain: true });
      this.log.info({ topics: found.size }, 'Home Assistant: discovery purged');
      this.sent.clear();
      this.watchDiscovery(s);
      this.schedule(1000);
    }, 2000);
    return true;
  }

  // (re)subscribing makes the broker send the retained discovery configs and states again: the stale ones get
  // removed. The states are only watched for that burst (our own publications would come back otherwise).
  private watchDiscovery(s: HaBridgeSettings) {
    const states = [`${s.topic}/+/+/state`, `${s.topic}/+/+/attributes`];
    this.client?.subscribe([`${s.discoveryPrefix}/device/${NODE_ID}/+/config`, `${s.discoveryPrefix}/device/+/config`, ...states]);
    if (this.watching) clearTimeout(this.watching);
    this.watching = setTimeout(() => {
      this.watching = null;
      this.client?.unsubscribe(states);
    }, 15_000);
  }

  private clear(topic: string, why: string) {
    this.client?.publish(topic, '', { qos: 1, retain: true });
    this.sent.delete(topic);
    this.log.info({ topic }, `Home Assistant: ${why} discovery config removed`);
  }

  // a retained discovery config of the hub: legacy topic, device moved to another topic (renamed host) or gone
  private sweep(topic: string, id: string | null, legacy: boolean) {
    if (!this.rendered) {
      this.seen.set(topic, id);
      return;
    }
    const current = id ? this.known.get(id) : undefined;
    if (current === topic) return;
    this.clear(topic, legacy ? 'legacy' : current ? 'moved' : 'stale');
    if (current) {
      // the current config may have been refused (same unique ids) and Home Assistant drops the entities with the
      // old one: reset the current topic too and announce the device again once it is done
      if (this.sent.has(current)) this.client?.publish(current, '', { qos: 1, retain: true });
      this.sent.delete(current);
      this.schedule(3000);
    }
  }

  private schedule(delay: number) {
    if (this.debounce || this.purging) return;
    this.debounce = setTimeout(() => {
      this.debounce = null;
      this.render().catch((err) => this.log.error({ err }, 'Home Assistant: publication failed'));
    }, delay);
  }

  private pub(topic: string, value: string) {
    if (this.sent.get(topic) === value) return false;
    this.sent.set(topic, value);
    this.client?.publish(topic, value, { qos: 1, retain: true });
    return true;
  }

  async compute(s: HaBridgeSettings) {
    const list = await hosts.find().sort({ name: 1 }).toArray();
    const allProbes = await hostProbes();
    const status = evaluateAll(list, await backups.find({ hostId: { $ne: null } }).toArray(), Date.now(), allProbes);
    const eqList = await equipments.find().sort({ name: 1 }).toArray();
    const eqProbes = await equipmentProbes();
    const eqStatus = evaluateEquipments(eqList, eqProbes);
    const hubUrl = s.publicUrl || (await loadAgentSettings()).hubUrl || undefined;
    const published = await roleStates(s.publication, eqList);
    return build(
      list.map((host) => {
        const id = host._id.toHexString();
        const bin = hostBinary(host);
        return {
          host,
          online: isOnline(id),
          busy: hasRunningJob(id),
          agentOutdated: agentOutdated(host),
          latestAgentVersion: bin?.version ?? null,
          status: status[id],
          probes: allProbes.filter((p) => p.subject.id.toHexString() === id),
        };
      }),
      { topic: s.topic, discoveryPrefix: s.discoveryPrefix, version: config.version, hubUrl, publication: s.publication, roles: published, backups: await backupsForHa(),
        groupBySite: s.mode === 'full' && s.groupBySite, sites: (await loadSites()).map(({ id, name }) => ({ id, name })),
        ...(s.mode === 'site' && s.siteId ? { siteId: s.siteId, rootName: `Homelab Manager — ${s.siteName || s.siteId}` } : {}),
        equipments: eqList.map((equipment) => {
          const id = equipment._id.toHexString();
          return { equipment, status: eqStatus[id], probes: eqProbes.filter((p) => p.subject.id.toHexString() === id) };
        }),
      },
    );
  }

  private async render() {
    const s = this.settings;
    if (!this.client?.connected || !s) return;
    const built = await this.compute(s);
    this.commands = built.commands;
    const current = new Map(built.devices.map((d) => [d.id, d.discoveryTopic]));
    // a device whose topic changed (renamed host, or found under an older topic) is removed first and announced
    // a bit later: Home Assistant refuses a new config while an old one holds its unique ids
    // entities leaving a device are removed first (see moves.ts)
    const { stubs, held } = planMoves(this.components, built.devices);
    for (const [id, topic] of this.known) {
      const next = current.get(id);
      if (next === topic) continue;
      this.pub(topic, '');
      if (next) held.add(id);
      this.log.info({ device: id }, next ? 'Home Assistant: device moved' : 'Home Assistant: device removed');
    }
    for (const [topic, id] of this.seen) {
      const next = id ? current.get(id) : undefined;
      if (next === topic) continue;
      const legacy = parseDiscoveryTopic(s.discoveryPrefix, topic)?.legacy;
      this.clear(topic, legacy ? 'legacy' : next ? 'moved' : 'stale');
      if (next) held.add(id!);
    }
    this.seen.clear();
    for (const d of built.devices) {
      const gone = stubs.get(d.id);
      if (gone && !held.has(d.id)) this.pub(d.discoveryTopic, JSON.stringify({ ...d.discovery, components: { ...(d.discovery.components as object), ...gone } }));
    }
    if (held.size || stubs.size) this.schedule(3000);
    const announced = built.devices.filter((d) => !held.has(d.id) && !stubs.has(d.id) && this.pub(d.discoveryTopic, JSON.stringify(d.discovery)));
    const states = new Set<string>();
    for (const d of built.devices) {
      for (const [t, v] of d.states) {
        states.add(t);
        this.pub(t, v);
      }
    }
    // retained states nothing reads any more: removed devices and entities, older topics
    for (const t of new Set([...this.states, ...this.seenStates])) if (!states.has(t)) this.pub(t, '');
    this.seenStates.clear();
    this.states = states;
    // Home Assistant may miss the states of a device it is still setting up: send them again a bit later
    if (announced.length) {
      for (const d of announced) for (const [t] of d.states) this.sent.delete(t);
      this.schedule(5000);
    }
    for (const id of current.keys()) if (!this.known.has(id)) this.log.info({ device: id }, 'Home Assistant: device announced');
    this.known = current;
    // a held device keeps what Home Assistant has of it until it is announced
    const before = this.components;
    this.components = componentsOf(built.devices);
    for (const id of held) {
      const kept = before.get(id);
      if (kept) this.components.set(id, kept);
      else this.components.delete(id);
    }
    this.rendered = true;
    this.lastPublishAt = new Date();
  }

  private onMessage(s: HaBridgeSettings, topic: string, payload: string, retained: boolean) {
    if (this.purging && retained && topic.startsWith(`${s.discoveryPrefix}/device/${NODE_ID}/`)) {
      if (payload) this.purging.add(topic);
      return;
    }
    const found = parseDiscoveryTopic(s.discoveryPrefix, topic);
    if (found) {
      // an empty payload is a removal; our own publications come back too
      if (payload && retained) this.sweep(topic, deviceOf(payload), found.legacy);
      return;
    }
    if (/\/(state|attributes)$/.test(topic)) {
      // retained state of the hub (watchDiscovery): stale when no current device publishes it
      if (!payload || !retained) return;
      if (!this.rendered) this.seenStates.add(topic);
      else if (!this.states.has(topic)) this.pub(topic, '');
      return;
    }
    if (topic === `${s.discoveryPrefix}/status`) {
      if (payload === 'online' && !retained) {
        this.log.info('Home Assistant restarted: publishing everything again');
        this.sent.clear();
        this.schedule(0);
      }
      return;
    }
    // a retained command would replay at every reconnection
    if (retained) return;
    const cmd = this.commands.get(topic);
    if (!cmd || payload !== cmd.payload) return;
    // checked again at run time: only the updates (discovery.ts, MQTT_ACTIONS)
    if (!mqttActionAllowed(cmd.action)) {
      this.log.warn({ topic, action: cmd.action }, 'Home Assistant: command refused (not an update)');
      return;
    }
    // whoever wrote on the broker: MQTT does not say, the topic and the hosts are kept
    this.log.warn({ role: s.roleId, topic, action: cmd.action, hosts: cmd.hostIds, stack: cmd.target?.stack }, 'Home Assistant: command received by MQTT');
    // its own context: the MQTT client may have been started by a request of an admin, whose context it would inherit
    runAs({ actor: { ...HOME_ASSISTANT, keyName: topic } }, () => this.run(cmd)).catch((err) => this.log.error({ err }, 'Home Assistant: command failed'));
  }

  private async run(cmd: Command) {
    for (const id of cmd.hostIds) {
      const host = await hosts.findOne({ _id: ObjectId.createFromHexString(id) });
      // a command left over from before the stack became unmanaged
      if (host && cmd.target && isUnmanaged(host, cmd.target.stack)) continue;
      if (host && isOnline(id) && !hasRunningJob(id)) await createJob(host, cmd.action, [], 'homeassistant', cmd.target);
    }
  }
}

// What a role would publish with this publication, per block of the screen, without publishing anything.
export async function previewBridge(log: FastifyBaseLogger, s: HaBridgeSettings) {
  const { devices } = await new HomeAssistantBridge(log).compute(s);
  return previewOf(devices);
}

// What each bridge connects with: the config of its role and the address and account of its broker role.
export async function loadHaBridgeSettings(): Promise<HaBridgeSettings[]> {
  const [brokers, sites] = await Promise.all([loadMqttBrokers(), loadSites()]);
  return haRoles().map((r) => {
    const b = brokers.brokers.find((x) => x.id === r.config.brokerId);
    return {
      ...r.config,
      roleId: r._id,
      broker: b?.url ?? '',
      username: b?.username ?? '',
      password: b?.password ?? '',
      ...(b?.tls ? { tls: b.tls } : {}),
      ...(r.config.siteId ? { siteName: sites.find((x) => x.id === r.config.siteId)?.name ?? r.config.siteId } : {}),
    };
  });
}

// The bridges of the home-assistant roles: started, changed and stopped with the roles (sync, after every change of a
// role: 'probe.config'). A role removed takes its devices out of its Home Assistant.
export class HomeAssistantBridges {
  private bridges = new Map<string, HomeAssistantBridge>();
  private chain: Promise<void> = Promise.resolve();

  constructor(private log: FastifyBaseLogger) {
    running = this;
  }

  list() {
    return [...this.bridges.values()];
  }

  get(roleId: string) {
    return this.bridges.get(roleId) ?? null;
  }

  // one at a time: two changes in a row are applied in their order
  sync() {
    this.chain = this.chain.then(() => this.run(), (err) => this.log.error({ err }, 'Home Assistant: roles'));
    return this.chain;
  }

  private async run() {
    const next = await loadHaBridgeSettings();
    for (const [id, b] of this.bridges) {
      if (next.some((s) => s.roleId === id)) continue;
      await b.apply(null);
      this.bridges.delete(id);
      this.log.info({ role: id }, 'Home Assistant: role removed, devices withdrawn');
    }
    for (const s of next) {
      let b = this.bridges.get(s.roleId);
      if (!b) this.bridges.set(s.roleId, (b = new HomeAssistantBridge(this.log)));
      await b.apply(s);
    }
  }

  // the hub URL changed: the links of the devices
  refresh() {
    for (const b of this.bridges.values()) b.refresh();
  }

  async stop() {
    await this.chain.catch(() => {});
    for (const b of this.bridges.values()) await b.stop(false);
  }
}

// null: the broker answers (a real connection with its account, whether or not the hub uses it yet), else why not
export async function brokerOnline(brokerId: string) {
  const b = (await loadMqttBrokers()).brokers.find((x) => x.id === brokerId);
  if (!b) return `broker inconnu : ${brokerId}`;
  if (!b.url) return "adresse du broker inconnue (hôte sans adresse relevée)";
  try {
    await testConnection(b.url, b.username, b.password, b.tls);
    return null;
  } catch (err) {
    return `broker injoignable : ${(err as Error).message}`;
  }
}

// Checks that a broker accepts the connection, without touching the running bridges.
export function testConnection(broker: string, username: string, password: string, tls?: MqttTls) {
  return new Promise<void>((resolve, reject) => {
    const client = mqtt.connect(broker, {
      username: username || undefined,
      password: password || undefined,
      ...tlsOptions(tls),
      connectTimeout: 5000,
      reconnectPeriod: 0,
    });
    const done = (err?: Error) => {
      client.end(true);
      if (err) reject(err);
      else resolve();
    };
    client.once('connect', () => done());
    client.once('error', (err) => done(err));
    client.once('close', () => done(new Error('connexion fermée par le broker')));
    setTimeout(() => done(new Error('délai dépassé (5 s)')), 6000).unref();
  });
}

// Backup groups and datastores for the discovery: without PBS, the backups of Home Assistant only.
async function backupsForHa() {
  const s = await loadPbsSettings();
  const list = await backups.find().toArray();
  return {
    groups: list.map((b) => ({
      id: b._id,
      // a job of the hub writes it: its name, not the backup id (the host name); Home Assistant: its destination
      backupId: b.managed?.name ?? (b.ha ? `Home Assistant (${b.backupId})` : b.backupId),
      source: b.source,
      hostId: b.hostId ? b.hostId.toHexString() : null,
      state: backupState(b),
      lastBackup: b.lastBackup,
    })),
    datastores: pbsConnected(s) ? (s.datastores ?? []) : [],
  };
}
