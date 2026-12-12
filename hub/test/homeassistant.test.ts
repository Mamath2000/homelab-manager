import assert from 'node:assert/strict';
import { datastoreInfo } from '../src/homeassistant/roleInfo.js';
import { createServer, type AddressInfo } from 'node:net';
import { test } from 'node:test';
import { Aedes } from 'aedes';
import { ObjectId } from 'mongodb';
import { testConnection } from '../src/homeassistant/bridge.js';
import { DEFAULT_PUBLICATION, FULL_PUBLICATION, normalizePublication, publicationOfDetail } from '../src/homeassistant/publication.js';
import { componentsOf, planMoves } from '../src/homeassistant/moves.js';
import { previewOf } from '../src/homeassistant/preview.js';
import { evaluateAll, evaluateEquipment } from '../src/monitoring.js';
import { build, deviceOf, INSTALL, MQTT_ACTIONS, mqttActionAllowed, PRESS, ROOT_ID, ROOT_KEY, parseDiscoveryTopic, topicKeys, type Device, type HostState , type BuildOptions } from '../src/homeassistant/discovery.js';
import type { EquipmentDoc, HaPublication, HostDoc, ProbeDoc } from '../src/types.js';
import { dockerHost } from './fixtures.js';

const opts = { topic: 'hm', discoveryPrefix: 'homeassistant', version: '1.2.3' };

function host(name: string, apt?: Partial<NonNullable<HostDoc['apt']>>): HostDoc {
  return {
    _id: new ObjectId(),
    name,
    tokenHash: 'x',
    createdAt: new Date(),
    enrolledAt: new Date(),
    info: { hostname: name, osId: 'debian', osName: 'Debian 13 (trixie)', kernel: '6.12', arch: 'amd64', uptime: 10, ips: ['10.0.0.1'], virt: 'lxc' },
    // agents announce APT only where apt-get exists
    ...(apt ? { capabilities: ['apt_report', 'apt_update', 'apt_upgrade', 'apt_autoremove'] } : {}),
    apt: apt && {
      checkedAt: Date.now(),
      listsUpdatedAt: Date.now(),
      upgradable: [],
      held: [],
      rebootRequired: false,
      rebootPkgs: [],
      ...apt,
    },
  };
}

// topic prefix of a device: its key (host name as a slug), not its id
const at = (devices: Device[], id: string) => `hm/${devices.find((d) => d.id === id)!.key}`;

const pkg = (name: string, security = false) => ({ name, current: '1', candidate: '2', repo: 'trixie', security });

const find = (devices: Device[], id: string, key: string, suffix = 'state') =>
  devices.flatMap((d) => d.states).find(([t]) => t === `${at(devices, id)}/${key}/${suffix}`)?.[1];
// the three lines as summaries, nothing by host
const summaryOnly: HaPublication = normalizePublication({ tops: false, lines: { apt: 'summary', docker: 'summary', backup: 'summary' } });
const sites = [{ id: 's1', name: 'Jarsay' }, { id: 's2', name: 'Vide' }];
const viaOf = (devices: Device[], id: string) => (devices.find((d) => d.id === id)!.discovery.device as Record<string, unknown>).via_device;

test('devices are nested root > host > sub-component', () => {
  const h = host('pve1', { upgradable: [pkg('openssl', true)] });
  const { devices } = build([{ host: h, online: true, busy: false }], opts);
  const byId = new Map(devices.map((d) => [d.id, d.discovery.device as Record<string, unknown>]));
  const hid = `hm_${h._id.toHexString()}`;
  assert.deepEqual([...byId.keys()].sort(), [ROOT_ID, hid, `${hid}_apt`].sort());
  assert.equal(byId.get(hid)!.via_device, ROOT_ID);
  assert.equal(byId.get(`${hid}_apt`)!.via_device, hid);
  assert.equal(byId.get(ROOT_ID)!.via_device, undefined);
  // topics by host name, unique ids by host id
  assert.deepEqual(devices.map((d) => d.discoveryTopic).sort(), [
    'homeassistant/device/homelab/manager/config', 'homeassistant/device/homelab/pve1/config', 'homeassistant/device/homelab/pve1_apt/config',
  ]);
  for (const d of devices) {
    assert.deepEqual(parseDiscoveryTopic('homeassistant', d.discoveryTopic), { legacy: false });
    assert.equal(deviceOf(JSON.stringify(d.discovery)), d.id);
    for (const [t] of d.states) assert.ok(t.startsWith(`hm/${d.key}/`));
  }
  assert.ok(devices.find((d) => d.id === hid)!.states.some(([t]) => t === 'hm/pve1/alerts/state'));
  // connectivity: readable unique id and entity id
  const etat = (devices.find((d) => d.id === hid)!.discovery.components as Record<string, Record<string, unknown>>).etat;
  assert.equal(etat.unique_id, `${hid}_etat`);
  assert.equal(etat.default_entity_id, 'binary_sensor.pve1_etat');
  // topics of 0.1.6 and earlier are recognised, other integrations are left alone
  assert.deepEqual(parseDiscoveryTopic('homeassistant', `homeassistant/device/${hid}_apt/config`), { legacy: true });
  assert.deepEqual(parseDiscoveryTopic('homeassistant', 'homeassistant/device/homelab_manager/config'), { legacy: true });
  assert.equal(deviceOf(''), null);
  assert.equal(parseDiscoveryTopic('homeassistant', 'homeassistant/device/komodo/config'), null);
});

test('topic keys: host name as a slug, the oldest host keeps a shared name', () => {
  const first = { _id: new ObjectId('000000000000000000000001'), name: 'Pve 1' };
  const twin = { _id: new ObjectId('0000000000000000000abc02'), name: 'pve-1' };
  const keys = topicKeys([twin, first, { _id: new ObjectId(), name: 'Électricité/Garage' }, { _id: new ObjectId('0000000000000000000def03'), name: 'Manager' }]);
  assert.equal(keys.get(first._id.toHexString()), 'pve_1');
  assert.equal(keys.get(twin._id.toHexString()), 'pve_1_0abc02');
  assert.ok([...keys.values()].includes('electricite_garage'));
  // the root device keeps its topic
  assert.equal(keys.get('0000000000000000000def03'), 'manager_0def03');
});

test('alerts roll up from the sub-component to the host and the root', () => {
  const ok = host('ok', { upgradable: [pkg('curl')] });
  const bad = host('bad', { upgradable: [pkg('openssl', true)], rebootRequired: true });
  // no APT report yet: nothing brings it, its alerts still roll up
  const off = { ...host('off'), critical: true };
  const { devices } = build([
    { host: ok, online: true, busy: false },
    { host: bad, online: true, busy: false },
    { host: off, online: false, busy: false },
  ], opts);
  const state = (id: string, key: string, suffix = 'state') =>
    devices.flatMap((d) => d.states).find(([t]) => t === `${at(devices, id)}/${key}/${suffix}`)?.[1];
  const id = (h: HostDoc) => `hm_${h._id.toHexString()}`;

  assert.equal(state(`${id(bad)}_apt`, 'alerts'), '2');
  assert.equal(state(id(bad), 'alerts'), '2');
  assert.equal(state(id(bad), 'problem'), 'ON');
  // a pending package is a warning of the registry
  assert.equal(state(id(ok), 'alerts'), '1');
  assert.equal(state(id(ok), 'problem'), 'ON');
  assert.ok(!devices.some((d) => d.id.startsWith(id(off))));
  assert.equal(state(ROOT_ID, 'alerts'), '4');
  const attrs = JSON.parse(state(ROOT_ID, 'alerts', 'attributes')!);
  // unreachable critical host, security update of `bad`
  assert.equal(attrs.critical, 2);
  assert.ok(attrs.alerts.every((a: { host?: string }) => a.host));
});

test('a roaming host offline is neither an alert nor counted offline', () => {
  const away = { ...host('laptop', { listsUpdatedAt: Date.now() - 10 * 24 * 3600 * 1000 }), roaming: true };
  const { devices } = build([{ host: away, online: false, busy: false }], opts);
  const state = (id: string, key: string, suffix = 'state') =>
    devices.flatMap((d) => d.states).find(([t]) => t === `${at(devices, id)}/${key}/${suffix}`)?.[1];
  const id = `hm_${away._id.toHexString()}`;

  assert.equal(state(id, 'etat'), 'OFF');
  assert.equal(state(id, 'problem'), 'OFF');
  assert.equal(state(id, 'alerts'), '0');
  // stale package lists are expected while away
  assert.equal(state(`${id}_apt`, 'alerts'), '0');
  assert.equal(state(ROOT_ID, 'alerts'), '0');
});

test('session entities are unavailable when their agent is offline', () => {
  const h = {
    ...host('windows'),
    capabilities: ['session'],
    sessions: {
      checkedAt: Date.now(),
      sessions: [{ id: 1, user: 'Mamath', state: 'active' as const, interactive: true }],
    },
  };
  const { devices } = build([{ host: h, online: false, busy: false }], opts);
  const id = `hm_${h._id.toHexString()}`;
  const components = devices.find((d) => d.id === id)!.discovery.components as Record<
    string,
    { availability?: { topic: string }[]; availability_mode?: string }
  >;

  for (const key of ['users_logged_in', 'interactive', 'session_locked', 'session_changed', 'logged_users', 'users']) {
    assert.deepEqual(components[key].availability?.map(({ topic }) => topic), ['hm/lwt', `${at(devices, id)}/etat/state`]);
    assert.equal(components[key].availability_mode, 'all');
  }
});

test('a role of a site: only its hosts, its summaries, its commands, the root named after it (homelab#361)', () => {
  const kept = { ...host('pje1', { upgradable: [pkg('openssl', true)] }), siteId: 'jarsay' };
  const other = { ...host('pve1', { upgradable: [pkg('curl')] }), siteId: 'vouille' };
  const none = host('lab', { upgradable: [pkg('vim')] });
  const groups = [
    { id: 'g1', backupId: 'pve1', hostId: other._id.toHexString(), state: 'stale', lastBackup: 0 },
    { id: 'g2', backupId: 'pje1', hostId: kept._id.toHexString(), state: 'ok', lastBackup: Date.now() },
  ];
  const all: HostState[] = [kept, other, none].map((h) => ({ host: h, online: true, busy: false }));
  const scope = {
    ...opts, siteId: 'jarsay', rootName: 'Homelab Manager — Jarsay', groupBySite: true, sites: [{ id: 'jarsay', name: 'Jarsay' }, { id: 'vouille', name: 'Vouillé' }],
    backups: { groups, datastores: [{ store: 'main', total: 10, used: 5 }] },
  };
  const site = build(all, { ...scope, publication: FULL_PUBLICATION });
  const ids = site.devices.map((d) => d.id);

  assert.ok(ids.includes(`hm_${kept._id.toHexString()}`));
  assert.ok(!ids.some((id) => id.startsWith(`hm_${other._id.toHexString()}`) || id.startsWith(`hm_${none._id.toHexString()}`)));
  // no device per site (one site)
  assert.ok(!ids.some((id) => id.startsWith('hm_site_')));
  assert.equal(viaOf(site.devices, `hm_${kept._id.toHexString()}`), ROOT_ID);
  assert.equal((site.devices.find((d) => d.id === ROOT_ID)!.discovery.device as Record<string, unknown>).name, 'Homelab Manager — Jarsay');
  // the commands reach the hosts of the site only, « Tout vérifier » included
  const targets = new Set([...site.commands.values()].flatMap((c) => c.hostIds));
  assert.deepEqual([...targets], [kept._id.toHexString()]);
  // the summaries count the hosts of the site only
  const summed = build(all, { ...scope, publication: summaryOnly });
  assert.equal(JSON.parse(find(summed.devices, ROOT_ID, 'apt_summary', 'attributes')!).hosts_to_update, 1);
  assert.equal(find(summed.devices, ROOT_ID, 'backup_summary'), 'OFF');
  // same topics as for a role of the whole homelab: the topics of a host never depend on the scope
  const full = build(all, { ...opts, publication: FULL_PUBLICATION });
  assert.equal(at(full.devices, `hm_${kept._id.toHexString()}`), at(site.devices, `hm_${kept._id.toHexString()}`));
  assert.equal(full.devices.filter((d) => /^hm_[0-9a-f]{24}$/.test(d.id)).length, 3);
});

test('update entity and commands map to jobs', () => {
  const h = host('pve1', { upgradable: [pkg('linux-image-6.12.48-amd64', true), pkg('curl')] });
  const offline = host('off', { upgradable: [pkg('curl')] });
  const states: HostState[] = [{ host: h, online: true, busy: true }, { host: offline, online: false, busy: false }];
  const { devices, commands } = build(states, opts);
  const hid = h._id.toHexString();
  const upd = devices.flatMap((d) => d.states).find(([t]) => t === `${at(devices, `hm_${hid}_apt`)}/system/state`)!;
  const u = JSON.parse(upd[1]);
  assert.notEqual(u.installed_version, u.latest_version);
  assert.equal(u.in_progress, true);
  assert.match(u.release_summary, /redémarrage à prévoir/);
  // reboot flag on the host, not on its APT sub-component
  const comps = (id: string) => devices.find((d) => d.id === id)!.discovery.components as Record<string, unknown>;
  assert.ok(comps(`hm_${hid}`).reboot_required);
  assert.equal(comps(`hm_${hid}_apt`).reboot_required, undefined);
  // APT entities follow the agent connectivity
  const apt = devices.find((d) => d.id === `hm_${hid}_apt`)!.discovery;
  assert.equal(apt.availability_mode, 'all');
  assert.deepEqual((apt.availability as { topic: string }[]).map((a) => a.topic), ['hm/lwt', `${at(devices, `hm_${hid}`)}/etat/state`]);

  assert.deepEqual(commands.get(`${at(devices, `hm_${hid}_apt`)}/system/set`), { payload: INSTALL, action: 'apt_upgrade', hostIds: [hid] });
  assert.deepEqual(commands.get(`${at(devices, `hm_${hid}_apt`)}/check/set`), { payload: PRESS, action: 'apt_update', hostIds: [hid] });
  // root buttons only target online hosts
  assert.equal(commands.get(`hm/${ROOT_KEY}/update_all/set`), undefined);
  assert.deepEqual(commands.get(`hm/${ROOT_KEY}/check_all/set`)!.hostIds, [hid]);
  // a host without APT (Unraid) is left out of "Tout vérifier"
  const unraid = { ...host('nas'), capabilities: ['agent_update', 'docker'] };
  const built = build([{ host: h, online: true, busy: false }, { host: unraid, online: true, busy: false }], opts);
  assert.deepEqual(built.commands.get(`hm/${ROOT_KEY}/check_all/set`)!.hostIds, [hid]);
});

test('autoremove entities appear only when the agent reports them', () => {
  const recent = host('new', { autoremovable: ['libyuv0', 'linux-image-6.18.33+rpt-rpi-v8'] });
  const old = host('old', {});
  const { devices, commands } = build([{ host: recent, online: true, busy: false }, { host: old, online: true, busy: false }], opts);
  const comps = (h: HostDoc) => (devices.find((d) => d.id === `hm_${h._id.toHexString()}_apt`)!.discovery.components as Record<string, unknown>);
  // shown, but not run from Home Assistant (MQTT: the updates only)
  assert.ok(comps(recent).autoremovable);
  assert.equal(comps(recent).autoremove, undefined);
  assert.equal(comps(old).autoremovable, undefined);
  const rid = recent._id.toHexString();
  assert.equal(commands.get(`${at(devices, `hm_${rid}_apt`)}/autoremove/set`), undefined);
  const states = new Map(devices.flatMap((d) => d.states));
  assert.equal(states.get(`${at(devices, `hm_${rid}_apt`)}/autoremovable/state`), '2');
  assert.deepEqual(JSON.parse(states.get(`${at(devices, `hm_${rid}_apt`)}/autoremovable/attributes`)!).packages.length, 2);
});

test('MQTT runs the updates only: no reboot, stop, restart or cleanup (F-03)', () => {
  const able = { ...host('able', {}), capabilities: ['reboot'] };
  const { devices, commands } = build([{ host: able, online: true, busy: false }], opts);
  const comps = devices.find((d) => d.id === `hm_${able._id.toHexString()}`)!.discovery.components as Record<string, unknown>;
  assert.equal(comps.reboot, undefined);
  assert.equal(commands.get(`${at(devices, `hm_${able._id.toHexString()}`)}/reboot/set`), undefined);
  for (const c of commands.values()) assert.ok(mqttActionAllowed(c.action), c.action);
  assert.deepEqual([...MQTT_ACTIONS].sort(), ['agent_update', 'apt_update', 'apt_upgrade', 'docker_check', 'docker_update']);
});

test('outdated agents: update entity and alert', () => {
  const h = { ...host('pve1', {}), agentVersion: '0.1.1', capabilities: ['agent_update'] };
  const old = { ...host('old', {}), agentVersion: '0.1.0' };
  const { devices, commands } = build([
    { host: h, online: true, busy: false, agentOutdated: true, latestAgentVersion: '0.1.2' },
    { host: old, online: true, busy: false, agentOutdated: true, latestAgentVersion: '0.1.2' },
  ], opts);
  const states = new Map(devices.flatMap((d) => d.states));
  const id = h._id.toHexString();
  const u = JSON.parse(states.get(`${at(devices, `hm_${id}`)}/agent_update/state`)!);
  assert.deepEqual([u.installed_version, u.latest_version], ['0.1.1', '0.1.2']);
  // the agent update follows the agent connectivity; the connectivity sensor itself stays available
  const comps = devices.find((d) => d.id === `hm_${id}`)!.discovery.components as Record<string, { availability?: { topic: string }[]; availability_mode?: string }>;
  assert.equal(comps.agent_update.availability_mode, 'all');
  assert.deepEqual(comps.agent_update.availability!.map((a) => a.topic), ['hm/lwt', `${at(devices, `hm_${id}`)}/etat/state`]);
  assert.equal(comps.etat.availability, undefined);
  // an agent unable to update itself gets the alert but no update entity
  assert.equal(states.get(`${at(devices, `hm_${old._id.toHexString()}`)}/agent_update/state`), undefined);
  assert.equal(states.get(`${at(devices, `hm_${old._id.toHexString()}`)}/alerts/state`), '1');
  // agents update themselves: no root button
  assert.equal(commands.get(`hm/${ROOT_KEY}/update_agents/set`), undefined);
});

test('HAOS: read-only OS and Core update entities, the update a warning alert', () => {
  const base = host('ha-jar');
  const h = {
    ...base,
    info: { ...base.info!, osId: 'haos', haos: { os: { current: '16.2', latest: '16.3', available: true }, core: { current: '2026.11.1', latest: '2026.11.1', available: false } } },
  };
  const { devices, commands } = build([{ host: h, online: true, busy: false }], opts);
  const states = new Map(devices.flatMap((d) => d.states));
  const id = h._id.toHexString();
  const comps = devices.find((d) => d.id === `hm_${id}`)!.discovery.components as Record<string, { platform: string; command_topic?: string }>;
  assert.equal(comps.haos_os.platform, 'update');
  assert.equal(comps.haos_os.command_topic, undefined);
  assert.equal(comps.haos_core.platform, 'update');
  const os = JSON.parse(states.get(`${at(devices, `hm_${id}`)}/haos_os/state`)!);
  assert.deepEqual([os.installed_version, os.latest_version], ['16.2', '16.3']);
  assert.equal([...commands.keys()].some((t) => t.includes('/haos_')), false);
  const alerts = JSON.parse(states.get(`${at(devices, `hm_${id}`)}/alerts/attributes`)!);
  assert.deepEqual(alerts.alerts.map((a: { level: string; message: string }) => [a.level, a.message]), [['warning', 'Home Assistant OS à mettre à jour : 16.2 → 16.3']]);
});

test('testConnection reports broker availability and authentication', async () => {
  const broker = await Aedes.createBroker();
  broker.authenticate = (_client, username, password, done) => done(null, username === 'ha' && password?.toString() === 'secret');
  const server = createServer(broker.handle);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `mqtt://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await testConnection(url, 'ha', 'secret');
    await assert.rejects(testConnection(url, 'ha', 'wrong'));
    await assert.rejects(testConnection('mqtt://127.0.0.1:1', '', ''));
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    await new Promise<void>((r) => broker.close(() => r()));
  }
});

test('one sub-component per docker stack, with its update and actions', () => {
  const NEW = 'sha256:' + 'b'.repeat(64);
  const h = dockerHost(
    {
      stacks: [
        {
          name: 'web', workingDir: '/srv/web', configFiles: ['/srv/web/compose.yml'], envFiles: [], status: 'partial',
          services: [
            { name: 'app', image: 'nginx', containers: [{ id: 'a', name: 'web-app-1', state: 'running', status: '', imageId: 'i' }] },
            { name: 'db', image: 'postgres', containers: [{ id: 'b', name: 'web-db-1', state: 'exited', status: '', imageId: 'i' }] },
          ],
        },
      ],
      images: [{ ref: 'nginx', id: 'i', digest: 'sha256:' + 'a'.repeat(64) }, { ref: 'postgres', id: 'i', digest: NEW }],
    },
    { checkedAt: Date.now(), images: [{ ref: 'nginx', digest: NEW }, { ref: 'postgres', digest: NEW }] },
  );
  const { devices, commands } = build([{ host: h, online: true, busy: false }], opts);
  const hid = h._id.toHexString();
  const id = `hm_${hid}_docker_web`;
  const dev = devices.find((d) => d.id === id)!;
  assert.equal((dev.discovery.device as Record<string, unknown>).via_device, `hm_${hid}`);
  const states = new Map(devices.flatMap((d) => d.states));
  assert.equal(states.get(`${at(devices, id)}/status/state`), 'Partielle');
  assert.equal(states.get(`${at(devices, id)}/containers/state`), '1/2');
  const update = JSON.parse(states.get(`${at(devices, id)}/images/state`)!);
  assert.equal(update.latest_version, '1 mise(s) à jour');
  assert.match(update.release_summary, /app \(nginx\)/);
  assert.deepEqual(commands.get(`${at(devices, id)}/images/set`), { payload: INSTALL, action: 'docker_update', hostIds: [hid], target: { stack: 'web' } });
  assert.equal(commands.get(`${at(devices, id)}/restart/set`), undefined);
  assert.equal(commands.get(`${at(devices, id)}/stop/set`), undefined);
  // the partial stack is an alert of the stack, the host and the root
  assert.equal(states.get(`${at(devices, id)}/alerts/state`), '1');
  assert.equal(states.get(`${at(devices, `hm_${hid}`)}/alerts/state`), '1');
  assert.deepEqual(commands.get(`${at(devices, `hm_${hid}`)}/docker_check/set`), { payload: PRESS, action: 'docker_check', hostIds: [hid] });
});

test('unmanaged stacks are not published: a host with only those has no device', () => {
  const h = {
    ...dockerHost({
      stacks: [
        {
          name: 'web', workingDir: '/srv/web', configFiles: ['/srv/web/compose.yml'], envFiles: [], status: 'partial',
          services: [{ name: 'app', image: 'nginx', containers: [{ id: 'a', name: 'web-app-1', state: 'restarting', status: '', imageId: 'i' }] }],
        },
      ],
    }),
    unmanagedStacks: ['web'],
  };
  const { devices, commands } = build([{ host: h, online: true, busy: false }], opts);
  const hid = h._id.toHexString();
  assert.ok(!devices.some((d) => d.id === `hm_${hid}_docker_web`));
  assert.ok(![...commands.keys()].some((k) => k.includes('_docker_web/')));
  assert.ok(!devices.some((d) => d.id.startsWith(`hm_${hid}`)));
  assert.equal(new Map(devices.flatMap((d) => d.states)).get(`hm/${ROOT_KEY}/alerts/state`), '0');
});

test('UPS: sub-device with its sensors, battery to replace rolls up as a critical alert', () => {
  const h = host('pbs');
  h.ups = { checkedAt: Date.now(), name: 'ups', model: 'Back-UPS XS 1400U', driver: 'usbhid-ups', status: 'ALARM OL RB', charge: 100, runtime: 528, load: 20, inputVoltage: 228 };
  const { devices } = build([{ host: h, online: true, busy: false }], opts);
  const hostId = `hm_${h._id.toHexString()}`;
  const ups = devices.find((d) => d.id === `${hostId}_ups`);
  assert.ok(ups);
  assert.equal((ups.discovery.device as Record<string, unknown>).via_device, hostId);
  const states = new Map(ups.states);
  assert.equal(states.get(`${at(devices, `${hostId}_ups`)}/battery/state`), '100');
  assert.equal(states.get(`${at(devices, `${hostId}_ups`)}/runtime/state`), '528');
  assert.equal(states.get(`${at(devices, `${hostId}_ups`)}/replace_battery/state`), 'ON');
  assert.equal(states.get(`${at(devices, `${hostId}_ups`)}/on_battery/state`), 'OFF');
  const rolled = JSON.parse(devices.find((d) => d.id === hostId)!.states.find(([t]) => t.endsWith('/alerts/attributes'))![1]);
  assert.ok(rolled.critical >= 1);
  // a host without UPS gets no such device
  assert.ok(!build([{ host: host('pve2'), online: true, busy: false }], opts).devices.some((d) => d.id.endsWith('_ups')));
});

// --- tops -----------------------------------------------------------------------------------------------

const withLoad = (h: HostDoc, cpu: number, mem: number, volumes: { mountpoint: string; percent: number }[]): HostDoc => ({
  ...h,
  health: {
    system: { checkedAt: Date.now(), cpuPercent: cpu, memPercent: mem, memUsed: 0, memTotal: 0 },
    disks: { checkedAt: Date.now(), volumes: volumes.map((v) => ({ device: 'x', fstype: 'ext4', used: 0, total: 0, ...v })) },
  },
});

test('tops rank online hosts that are not roaming; disk = worst volume', () => {
  const a = withLoad(host('a'), 10, 80, [{ mountpoint: '/', percent: 30 }, { mountpoint: '/data', percent: 91.26 }]);
  const b = withLoad(host('b'), 55.55, 20, [{ mountpoint: '/', percent: 60 }]);
  const away = { ...withLoad(host('away'), 99, 99, [{ mountpoint: '/', percent: 99 }]), roaming: true };
  const off = withLoad(host('off'), 98, 98, [{ mountpoint: '/', percent: 98 }]);
  const none = host('nodata');
  const { devices } = build(
    [a, b, away, off, none].map((h) => ({ host: h, online: h !== off, busy: false })),
    { ...opts, publication: publicationOfDetail({ level: 'minimal', sections: [] }) },
  );
  assert.equal(find(devices, ROOT_ID, 'top_cpu'), 'b');
  assert.equal(find(devices, ROOT_ID, 'top_mem'), 'a');
  assert.equal(find(devices, ROOT_ID, 'top_disk'), 'a');
  const cpu = JSON.parse(find(devices, ROOT_ID, 'top_cpu', 'attributes')!);
  assert.deepEqual([cpu.top1_name, cpu.top1_cpu, cpu.top2_name, cpu.top2_cpu, cpu.top3_name], ['b', 55.6, 'a', 10, null]);
  const disk = JSON.parse(find(devices, ROOT_ID, 'top_disk', 'attributes')!);
  assert.deepEqual([disk.top1_disk, disk.top1_volume, disk.top2_disk, disk.top2_volume], [91.3, '/data', 60, '/']);
  // a metric switched off on a host does not rank it, the others still do
  const muted = build(
    [{ ...a, healthOverrides: { memoryEnabled: false, diskEnabled: false } }, b].map((h) => ({ host: h, online: true, busy: false })),
    opts,
  );
  assert.equal(find(muted.devices, ROOT_ID, 'top_mem'), 'b');
  assert.equal(find(muted.devices, ROOT_ID, 'top_disk'), 'b');
  assert.equal(JSON.parse(find(muted.devices, ROOT_ID, 'top_cpu', 'attributes')!).top2_name, 'a');
  // off: no tops
  const quiet = build([{ host: a, online: true, busy: false }], { ...opts, publication: { ...FULL_PUBLICATION, tops: false } });
  assert.equal(find(quiet.devices, ROOT_ID, 'top_cpu'), undefined);
});

test('every attributes topic of a config is one the hub publishes', () => {
  const a = withLoad({ ...host('pve1', { upgradable: [pkg('curl')], autoremovable: ['libx'] }), capabilities: ['session'], siteId: 's1' }, 50, 40, [{ mountpoint: '/', percent: 70 }]);
  a.sessions = { checkedAt: Date.now(), sessions: [{ id: 1, user: 'u', state: 'active', interactive: true }] };
  a.ups = { checkedAt: Date.now(), name: 'ups', model: 'X', driver: 'usbhid-ups', status: 'OL', charge: 100, runtime: 500, load: 10, inputVoltage: 230 };
  let checked = 0;
  for (const publication of [FULL_PUBLICATION, summaryOnly]) {
    const { devices } = build([{ host: a, online: true, busy: false }], { ...opts, publication, groupBySite: true, sites: [{ id: 's1', name: 'Jarsay' }] });
    const published = new Set(devices.flatMap((d) => d.states.map(([t]) => t)));
    for (const d of devices) {
      for (const c of Object.values(d.discovery.components as Record<string, { json_attributes_topic?: string }>)) {
        if (!c.json_attributes_topic) continue;
        checked++;
        assert.ok(published.has(c.json_attributes_topic), c.json_attributes_topic);
      }
    }
  }
  assert.ok(checked >= 10);
});

// --- publication (homelab#448) -------------------------------------------------------------------

type Components = Record<string, Record<string, unknown>>;
const components = (devices: Device[], id: string) => devices.find((d) => d.id === id)!.discovery.components as Components;
const ofHosts = (devices: Device[]) => devices.filter((d) => d.id !== ROOT_ID && !d.id.startsWith('hm_site_')).map((d) => d.id);

const stackOf = (name: string, updates = false) => ({
  name, workingDir: `/srv/${name}`, configFiles: [`/srv/${name}/compose.yml`], envFiles: [], status: 'running' as const,
  services: [{ name: 'app', image: 'nginx', containers: [{ id: 'a', name: `${name}-app-1`, state: 'running', status: '', imageId: updates ? 'i' : 'j' }] }],
});
const NEW = 'sha256:' + 'b'.repeat(64);
// a host with APT (a pending package) and a stack with an image to update
function busyHost(name: string) {
  const h = dockerHost(
    { stacks: [stackOf('web', true)], images: [{ ref: 'nginx', id: 'i', digest: 'sha256:' + 'a'.repeat(64) }] },
    { checkedAt: Date.now(), images: [{ ref: 'nginx', digest: NEW }] },
  );
  return { ...h, name, capabilities: ['docker', 'apt_report', 'apt_update', 'apt_upgrade'], apt: host('x', { upgradable: [pkg('openssl', true)], rebootRequired: true }).apt };
}

test('publication: the canonical form, actions only with the devices of their line', () => {
  assert.deepEqual(normalizePublication(), DEFAULT_PUBLICATION);
  assert.deepEqual(normalizePublication({ preset: 'full', hosts: { mode: 'all' } }), DEFAULT_PUBLICATION);
  const p = normalizePublication({ lines: { apt: 'summary', docker: 'hosts', backup: 'bogus' }, actions: { apt: true, docker: true }, options: { ups: true } });
  assert.deepEqual(p.lines, { apt: 'summary', docker: 'hosts', backup: 'summary' });
  assert.deepEqual(p.actions, { apt: false, docker: true });
  assert.deepEqual(p.options, { ups: true, sessions: false, diagnostics: false, agentUpdate: false });
});

test('publication: the levels of detail of before keep their devices', () => {
  assert.deepEqual(publicationOfDetail({ level: 'full', sections: [] }), FULL_PUBLICATION);
  assert.deepEqual(publicationOfDetail(undefined).lines, { apt: 'none', docker: 'none', backup: 'none' });
  const standard = publicationOfDetail({ level: 'standard', sections: [] });
  assert.deepEqual([standard.lines, standard.actions, standard.options.ups], [{ apt: 'hosts', docker: 'hosts', backup: 'hosts' }, { apt: false, docker: false }, true]);
  // the role of Vouillé: the counters give the summaries, the actions go to the agent only (homelab#441)
  const vouille = publicationOfDetail({ level: 'custom', sections: ['counters', 'tops', 'backup', 'sessions', 'actions'] });
  assert.deepEqual(vouille, {
    tops: true,
    lines: { apt: 'summary', docker: 'summary', backup: 'hosts' },
    actions: { apt: false, docker: false },
    options: { ups: false, sessions: true, diagnostics: false, agentUpdate: true },
    roles: [],
  });
  // the role of Jarsay (equipments only): nothing but the alerts until lot 2
  assert.deepEqual(publicationOfDetail({ level: 'custom', sections: ['equipments'] }).lines, { apt: 'none', docker: 'none', backup: 'none' });
});

test('publication: nothing by host, the root carries the alerts of the whole scope (HA of a site limited to its roles)', () => {
  const a = { ...host('a', { upgradable: [pkg('openssl', true)] }), siteId: 's1' };
  const { devices, commands } = build([{ host: a, online: true, busy: false }], { ...opts, siteId: 's1', publication: publicationOfDetail({ level: 'minimal', sections: [] }) });
  assert.deepEqual(devices.map((d) => d.id), [ROOT_ID]);
  assert.deepEqual(Object.keys(components(devices, ROOT_ID)).sort(), ['alerts', 'problem', 'top_cpu', 'top_disk', 'top_mem']);
  assert.equal(find(devices, ROOT_ID, 'alerts'), '1');
  assert.equal(commands.size, 0);
});

test('publication: summaries on the root, update for APT / Docker, problem for the backups', () => {
  const a = busyHost('a');
  const b = host('b', { upgradable: [], autoremovable: ['libx'] });
  const groups = [
    { id: 'g1', backupId: 'a', hostId: a._id.toHexString(), state: 'stale', lastBackup: 1 },
    { id: 'g2', backupId: 'b', hostId: b._id.toHexString(), state: 'ok', lastBackup: Date.now() },
  ];
  const { devices, commands } = build([a, b].map((h) => ({ host: h, online: true, busy: false })), { ...opts, publication: summaryOnly, backups: { groups, datastores: [] } });
  // no device per host, no action
  assert.deepEqual(devices.map((d) => d.id), [ROOT_ID]);
  assert.equal(commands.size, 0);
  const root = components(devices, ROOT_ID);
  assert.deepEqual([root.apt_summary.device_class, root.docker_summary.device_class, root.backup_summary.device_class], ['update', 'update', 'problem']);
  assert.equal(root.apt_summary.unique_id, `${ROOT_ID}_apt_summary`);
  assert.equal(find(devices, ROOT_ID, 'apt_summary'), 'ON');
  assert.deepEqual(JSON.parse(find(devices, ROOT_ID, 'apt_summary', 'attributes')!), {
    hosts_to_update: 1, updates: 1, security: 1, hosts_to_reboot: 1, hosts_to_clean: 1,
    hosts: [{ host: 'a', updates: 1, security: 1, reboot: true, haos: [] }],
  });
  assert.equal(find(devices, ROOT_ID, 'docker_summary'), 'ON');
  assert.deepEqual(JSON.parse(find(devices, ROOT_ID, 'docker_summary', 'attributes')!), { stacks: 1, stacks_to_update: 1, to_update: [{ host: 'a', stack: 'web', images: 1 }] });
  assert.equal(find(devices, ROOT_ID, 'backup_summary'), 'ON');
  const backups = JSON.parse(find(devices, ROOT_ID, 'backup_summary', 'attributes')!);
  assert.deepEqual([backups.groups, backups.late, backups.failed, backups.problems[0].host], [2, 1, 0, 'a']);
  // nothing to do: off
  const calm = build([{ host: host('c', {}), online: true, busy: false }], { ...opts, publication: summaryOnly });
  assert.equal(find(calm.devices, ROOT_ID, 'apt_summary'), 'OFF');
  assert.equal(find(calm.devices, ROOT_ID, 'docker_summary'), 'OFF');
});

test('publication: following the backups without a device per host', () => {
  const a = host('a', {});
  const groups = [{ id: 'g1', backupId: 'a', hostId: a._id.toHexString(), state: 'failed', lastBackup: 1 }];
  const publication = normalizePublication({ tops: false, lines: { apt: 'none', docker: 'none', backup: 'summary' } });
  const { devices } = build([{ host: a, online: true, busy: false }], { ...opts, publication, backups: { groups, datastores: [] } });
  assert.deepEqual(devices.map((d) => d.id), [ROOT_ID]);
  assert.equal(find(devices, ROOT_ID, 'backup_summary'), 'ON');
  assert.equal(JSON.parse(find(devices, ROOT_ID, 'backup_summary', 'attributes')!).failed, 1);
  assert.equal(find(devices, ROOT_ID, 'apt_summary'), undefined);
});

test('publication: the sites carry the summaries of their hosts', () => {
  const a = { ...busyHost('a'), siteId: 's1' };
  const b = { ...host('b', {}), siteId: 's2' };
  const { devices } = build([a, b].map((h) => ({ host: h, online: true, busy: false })), { ...opts, publication: summaryOnly, groupBySite: true, sites });
  assert.equal(find(devices, 'hm_site_s1', 'apt_summary'), 'ON');
  assert.equal(find(devices, 'hm_site_s2', 'apt_summary'), 'OFF');
  assert.equal(find(devices, ROOT_ID, 'apt_summary'), 'ON');
  assert.equal(JSON.parse(find(devices, 'hm_site_s2', 'docker_summary', 'attributes')!).stacks, 0);
});

test('publication: a line by host brings the hosts it has something for, with their sub-devices', () => {
  const apt = host('apt', { upgradable: [pkg('curl')] });
  const docker = dockerHost({ stacks: [stackOf('web')] });
  const bare = host('bare');
  const states = [apt, docker, bare].map((h) => ({ host: h, online: true, busy: false }));
  const only = (lines: Partial<HaPublication['lines']>) => ofHosts(build(states, { ...opts, publication: normalizePublication({ lines: { apt: 'none', docker: 'none', backup: 'none', ...lines } }) }).devices).sort();
  const hid = (h: HostDoc) => `hm_${h._id.toHexString()}`;
  assert.deepEqual(only({ apt: 'hosts' }), [hid(apt), `${hid(apt)}_apt`].sort());
  assert.deepEqual(only({ docker: 'hosts' }), [hid(docker), `${hid(docker)}_docker_web`].sort());
  assert.deepEqual(only({}), []);
  // a host brought by Docker only: nothing about APT on it
  const both = { ...dockerHost({ stacks: [stackOf('web')] }), apt: apt.apt };
  const { devices } = build([{ host: both, online: true, busy: false }], { ...opts, publication: normalizePublication({ lines: { apt: 'none', docker: 'hosts', backup: 'none' } }) });
  assert.equal(components(devices, hid(both)).reboot_required, undefined);
  assert.ok(!devices.some((d) => d.id === `${hid(both)}_apt`));
});

test('publication: UPS and Windows sessions bring their hosts, nothing about APT or Docker on them', () => {
  const pbs = { ...busyHost('pbs') };
  pbs.ups = { checkedAt: Date.now(), name: 'ups', model: 'X', driver: 'usbhid-ups', status: 'OL', charge: 100, runtime: 500, load: 10, inputVoltage: 230 };
  const win = { ...host('win'), capabilities: ['session'], sessions: { checkedAt: Date.now(), sessions: [] } };
  const publication = normalizePublication({ lines: { apt: 'none', docker: 'none', backup: 'none' }, options: { ups: true, sessions: true } });
  const { devices, commands } = build([pbs, win].map((h) => ({ host: h, online: true, busy: false })), { ...opts, publication });
  const id = (h: HostDoc) => `hm_${h._id.toHexString()}`;
  assert.deepEqual(ofHosts(devices).sort(), [id(pbs), `${id(pbs)}_ups`, id(win)].sort());
  assert.deepEqual(Object.keys(components(devices, id(pbs))).sort(), ['alerts', 'etat', 'problem']);
  assert.ok(components(devices, id(win)).users_logged_in);
  assert.equal(commands.size, 0);
});

test('publication: diagnostics and agent update complete the published hosts, bring none', () => {
  const a = { ...host('a', {}), agentVersion: '0.1.1', capabilities: ['agent_update', 'apt_update'] };
  const b = { ...host('b'), agentVersion: '0.1.1', capabilities: ['agent_update'] };
  const states = [a, b].map((h) => ({ host: h, online: true, busy: false, agentOutdated: true, latestAgentVersion: '0.1.2' }));
  const lines = { apt: 'hosts', docker: 'none', backup: 'none' } as const;
  const plain = build(states, { ...opts, publication: normalizePublication({ lines }) });
  const rich = build(states, { ...opts, publication: normalizePublication({ lines, options: { diagnostics: true, agentUpdate: true } }) });
  const ida = `hm_${a._id.toHexString()}`;
  assert.deepEqual(ofHosts(rich.devices).sort(), ofHosts(plain.devices).sort());
  assert.ok(!ofHosts(rich.devices).some((id) => id.startsWith(`hm_${b._id.toHexString()}`)));
  assert.equal(components(plain.devices, ida).agent_update, undefined);
  assert.equal(components(plain.devices, ida).kernel, undefined);
  assert.ok(components(rich.devices, ida).agent_update && components(rich.devices, ida).kernel);
  assert.deepEqual([...rich.commands.values()].map((c) => c.action), ['agent_update']);
});

test('publication: the actions of a line are independent, same unique ids as before (homelab#441)', () => {
  const h = busyHost('pve1');
  const hid = `hm_${h._id.toHexString()}`;
  const states = [{ host: h, online: true, busy: false }];
  const byHost = { apt: 'hosts', docker: 'hosts', backup: 'none' } as const;
  const actionsOf = (actions: HaPublication['actions']) => [...build(states, { ...opts, publication: normalizePublication({ lines: byHost, actions }) }).commands.values()].map((c) => c.action).sort();
  assert.deepEqual(actionsOf({ apt: false, docker: false }), []);
  assert.deepEqual(actionsOf({ apt: true, docker: false }), ['apt_update', 'apt_update', 'apt_upgrade']);
  assert.deepEqual(actionsOf({ apt: false, docker: true }), ['docker_check', 'docker_update']);
  const full = build(states, { ...opts, publication: FULL_PUBLICATION });
  const comps = (id: string) => components(full.devices, id);
  assert.equal(comps(`${hid}_apt`).system.unique_id, `${hid}_apt_system`);
  assert.equal(comps(`${hid}_apt`).check.unique_id, `${hid}_apt_check`);
  assert.equal(comps(`${hid}_docker_web`).images.unique_id, `${hid}_docker_web_images`);
  assert.equal(comps(hid).docker_check.unique_id, `${hid}_docker_check`);
});

test('publication: unticking removes the entities from the devices that stay (moves)', () => {
  const h = busyHost('pve1');
  const hid = `hm_${h._id.toHexString()}`;
  const states = [{ host: h, online: true, busy: false }];
  const lines = { apt: 'hosts', docker: 'hosts', backup: 'none' } as const;
  const withActions = build(states, { ...opts, publication: normalizePublication({ lines, actions: { apt: true, docker: true } }) });
  const without = build(states, { ...opts, publication: normalizePublication({ lines }) });
  const { stubs, held } = planMoves(componentsOf(withActions.devices), without.devices);
  assert.deepEqual(stubs.get(`${hid}_apt`), { system: { platform: 'update' }, check: { platform: 'button' } });
  assert.deepEqual(stubs.get(hid), { docker_check: { platform: 'button' } });
  assert.equal(held.size, 0);
  assert.deepEqual(planMoves(componentsOf(without.devices), without.devices), { stubs: new Map(), held: new Set() });
});

test('publication: probes and equipments have no entity, their alerts roll up to the root and the site', () => {
  const h = { ...host('pve1', {}), siteId: 's1' };
  const p: ProbeDoc = {
    _id: new ObjectId(), subject: { kind: 'host', id: h._id }, name: 'SSH', target: { type: 'tcp', host: '10.0.0.1', port: 22 }, runFrom: 'hub',
    intervalSec: 60, timeoutSec: 10, retries: 0, state: 'down', since: new Date(), message: 'refusé', createdAt: new Date(),
  };
  const e: EquipmentDoc = { _id: new ObjectId(), name: 'Switch', type: 'switch', ip: '10.0.0.2', source: 'omada', createdAt: new Date(), siteId: 's1' };
  const down = { ...p, _id: new ObjectId(), subject: { kind: 'equipment' as const, id: e._id } };
  const status = evaluateAll([h], [], Date.now(), [p])[h._id.toHexString()];
  const { devices } = build([{ host: h, online: true, busy: false, probes: [p], status }], {
    ...opts, publication: FULL_PUBLICATION, groupBySite: true, sites,
    equipments: [{ equipment: e, status: evaluateEquipment(e, { now: Date.now(), probes: [down] }), probes: [down] }],
  });
  assert.ok(!devices.some((d) => d.id.startsWith('hm_eq_')));
  assert.ok(!Object.keys(components(devices, `hm_${h._id.toHexString()}`)).some((k) => k.startsWith('probe_')));
  // the probe down on the host, the equipment's on the site and the root
  const onHost = Number(find(devices, `hm_${h._id.toHexString()}`, 'alerts'));
  assert.ok(onHost >= 1);
  assert.equal(find(devices, 'hm_site_s1', 'alerts'), String(onHost + 1));
  assert.equal(find(devices, ROOT_ID, 'alerts'), String(onHost + 1));
  assert.deepEqual(previewOf(devices).blocks.general.devices, 2);
});

test('publication: a role as alerts only adds its entities to its site, as devices one per device it sees', () => {
  const e: EquipmentDoc = { _id: new ObjectId(), name: 'Switch', type: 'switch', ip: '10.0.0.2', source: 'omada', createdAt: new Date(), siteId: 's1' };
  const eid = e._id.toHexString();
  const probe: ProbeDoc = {
    _id: new ObjectId(), subject: { kind: 'equipment', id: e._id }, name: 'Ping', target: { type: 'ping', host: '10.0.0.2' }, runFrom: 'hub',
    intervalSec: 60, timeoutSec: 10, retries: 0, state: 'down', since: new Date(), message: 'refusé', createdAt: new Date(),
  };
  const equipments = [{ equipment: e, status: evaluateEquipment(e, { now: Date.now(), probes: [probe] }), probes: [probe] }];
  const roles = [{
    id: 'omada', name: 'Omada S1', type: 'omada' as const, siteId: 's1', online: false,
    devices: [
      { ref: 'AA:BB:CC:00:00:01', name: 'Switch', model: 'SG2008', online: true, cpu: 4, mem: 30, equipmentId: eid, alertIds: [eid] },
      { ref: 'AA:BB:CC:00:00:02', name: 'AP', model: 'EAP', online: false, alertIds: [] },
    ],
  }];
  const publish = (mode: 'alerts' | 'devices', sensors = false, extra: Partial<BuildOptions> = {}) =>
    build([], { ...opts, groupBySite: true, sites, equipments, roles, publication: normalizePublication({ roles: [{ id: 'omada', mode, sensors }] }), ...extra });

  const alerts = publish('alerts').devices;
  assert.ok(!alerts.some((d) => d.id.startsWith('hm_eq_') || d.id.startsWith('hm_omada_')));
  assert.equal(find(alerts, 'hm_site_s1', 'role_omada_alerts'), find(alerts, 'hm_site_s1', 'alerts'));
  assert.ok(!('role_omada_alerts' in components(alerts, ROOT_ID)));
  assert.equal(find(alerts, 'hm_site_s1', 'role_omada_connectivity'), 'OFF');

  const { devices } = publish('devices', true);
  const registered = `hm_eq_${eid}`;
  const unknown = 'hm_omada_aa_bb_cc_00_00_02';
  assert.equal(viaOf(devices, registered), 'hm_site_s1');
  assert.equal(components(devices, registered).alerts.unique_id, `${registered}_alerts`);
  assert.equal(find(devices, registered, 'cpu'), '4');
  assert.equal(find(devices, unknown, 'etat'), 'OFF');
  assert.ok(!('alerts' in components(devices, unknown)));
  assert.equal(previewOf(devices).blocks.roles.devices, 2);
  // the connectivity of the role stays on its site, without the alerts entities
  assert.equal(find(devices, 'hm_site_s1', 'role_omada_connectivity'), 'OFF');
  assert.ok(!('role_omada_alerts' in components(devices, 'hm_site_s1')));

  // a role of another site publishes nothing
  assert.ok(!publish('devices', false, { siteId: 's2' }).devices.some((d) => d.id.startsWith('hm_eq_') || d.id.startsWith('hm_omada_')));
});

test('publication: a role that sees no device adds its connectivity and information, never alerts', () => {
  const roles = [{
    id: 'pbs-primary', name: 'PBS principal', type: 'info' as const, siteId: 's1', online: true, devices: [],
    info: [datastoreInfo('PBS principal', 'main.store', { used: 250, total: 1000 }), { key: 'flag', name: 'Flag', binary: true, value: null }],
  }];
  const publication = normalizePublication({ roles: [{ id: 'pbs-primary', mode: 'info', sensors: true }] });
  assert.deepEqual(publication.roles, [{ id: 'pbs-primary', mode: 'info', sensors: false }]);
  const { devices } = build([], { ...opts, groupBySite: true, sites, roles, publication });
  const site = components(devices, 'hm_site_s1');
  assert.deepEqual(Object.keys(site).filter((k) => k.startsWith('role_')).sort(), ['role_pbs-primary_connectivity', 'role_pbs-primary_flag', 'role_pbs-primary_store_main_store']);
  assert.equal(find(devices, 'hm_site_s1', 'role_pbs-primary_store_main_store'), '25');
  assert.deepEqual(JSON.parse(find(devices, 'hm_site_s1', 'role_pbs-primary_store_main_store', 'attributes')!), { used: 250, total: 1000 });
  assert.equal(find(devices, 'hm_site_s1', 'role_pbs-primary_flag'), 'None');
  assert.equal(previewOf(devices).blocks.roles.devices, 0);
  // removed from the publication: nothing of it left
  const without = build([], { ...opts, groupBySite: true, sites, roles, publication: normalizePublication({}) });
  assert.ok(!without.devices.some((d) => Object.keys(components(without.devices, d.id)).some((k) => k.startsWith('role_'))));
});

test('group by site: root > site > host, sites without a member or unknown stay out', () => {
  const h = { ...host('pve1', {}), siteId: 's1' };
  const lone = host('nas', {});
  const stray = { ...host('pje1', {}), siteId: 'gone' };
  const { devices } = build([h, lone, stray].map((x) => ({ host: x, online: true, busy: false })), { ...opts, groupBySite: true, sites });
  assert.ok(devices.some((d) => d.id === 'hm_site_s1'));
  assert.ok(!devices.some((d) => d.id === 'hm_site_s2'));
  assert.equal(viaOf(devices, 'hm_site_s1'), ROOT_ID);
  assert.equal(viaOf(devices, `hm_${h._id.toHexString()}`), 'hm_site_s1');
  assert.equal(viaOf(devices, `hm_${lone._id.toHexString()}`), ROOT_ID);
  assert.equal(viaOf(devices, `hm_${stray._id.toHexString()}`), ROOT_ID);
  // the site carries a problem flag (a device without entity would not exist in Home Assistant)
  assert.ok('problem' in components(devices, 'hm_site_s1'));
});

test('without grouping, no site device and everything under the root', () => {
  const h = { ...host('pve1', {}), siteId: 's1' };
  const { devices } = build([{ host: h, online: true, busy: false }], { ...opts, groupBySite: false, sites });
  assert.ok(!devices.some((d) => d.id.startsWith('hm_site_')));
  assert.equal(viaOf(devices, `hm_${h._id.toHexString()}`), ROOT_ID);
});

test('publication: two roles of the same homelab publish each their own selection', () => {
  const v = { ...busyHost('pve1'), siteId: 's2' };
  const j = { ...busyHost('pje1'), siteId: 's1' };
  const states = [v, j].map((h) => ({ host: h, online: true, busy: false }));
  const home = build(states, { ...opts, publication: FULL_PUBLICATION });
  const jarsay = build(states, { ...opts, topic: 'hm-j', publication: summaryOnly, siteId: 's1' });
  assert.equal(ofHosts(home.devices).filter((id) => /^hm_[0-9a-f]{24}$/.test(id)).length, 2);
  assert.deepEqual(jarsay.devices.map((d) => d.id), [ROOT_ID]);
  const attrs = new Map(jarsay.devices.flatMap((d) => d.states)).get('hm-j/manager/apt_summary/attributes')!;
  assert.equal(JSON.parse(attrs).hosts_to_update, 1);
  assert.ok(jarsay.devices.every((d) => d.states.every(([t]) => t.startsWith('hm-j/'))));
});
