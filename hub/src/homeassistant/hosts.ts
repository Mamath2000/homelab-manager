// A device per published host and its sub-devices (APT, Docker stacks, backups, UPS); returns what the root and the
// summaries read of every host of the scope.
import { needsReboot } from '../reboot.js';
import { alertsOf, hostAlerts as rolledUp } from './alerts.js';
import type { HostDoc } from '../types.js';
import { evaluate } from '../monitoring.js';
import { upsFlags } from '../ups.js';
import { sessionSummary } from '../sessions.js';
import { dockerView } from '../docker.js';
import { diag, type Context, type HostState } from './device.js';
import { hostBackups, type BackupGroup } from './backups.js';

const truncate = (text: string) => (text.length > 255 ? `${text.slice(0, 252)}...` : text);

// state of the update entity of the system packages
function systemState(host: HostDoc, r: NonNullable<HostDoc['apt']>, busy: boolean) {
  const secCount = r.upgradable.filter((p) => p.security).length;
  const rebootPending = r.upgradable.filter((p) => needsReboot(p.name)).length;
  const os = host.info?.osName || 'Système';
  const names = r.upgradable.map((p) => p.name);
  const summary = names.length
    ? `${names.length} paquet(s) dont ${secCount} de sécurité${rebootPending ? ', redémarrage à prévoir' : ''} : ${names.join(', ')}`
    : 'À jour';
  return {
    installed_version: os,
    latest_version: names.length ? `${os} + ${names.length} MAJ` : os,
    title: os,
    release_summary: truncate(summary),
    in_progress: busy,
  };
}

// state of the update entity of the images of a stack
function imagesState(st: NonNullable<ReturnType<typeof dockerView>>['stacks'][number], busy: boolean) {
  const pending = st.services.filter((s) => s.update === 'available' || s.update === 'recreate');
  return {
    installed_version: 'actuelles',
    latest_version: pending.length ? `${pending.length} mise(s) à jour` : 'actuelles',
    title: st.name,
    release_summary: truncate(pending.length ? pending.map((s) => `${s.name} (${s.image})`).join(', ') : 'Images à jour'),
    in_progress: busy,
  };
}

// What a host of the scope is published with: the lines in mode hosts it has something for, and the options that bring
// hosts (UPS, Windows sessions). A host with none of them has no device, its alerts still roll up.
export function hostParts(ctx: Context, host: HostDoc, managed: number, backups: number) {
  const { lines, options } = ctx.pub;
  return {
    apt: lines.apt === 'hosts' && (!!host.apt || !!host.info?.haos),
    docker: lines.docker === 'hosts' && managed > 0,
    backup: lines.backup === 'hosts' && backups > 0,
    ups: options.ups && !!host.ups,
    sessions: options.sessions && !!host.capabilities?.includes('session'),
  };
}

// A host of the scope as the summaries read it.
export interface HostRow {
  state: HostState;
  managed: NonNullable<ReturnType<typeof dockerView>>['stacks'];
}

export function hostBlock(ctx: Context, hosts: HostState[], keys: Map<string, string>, tracked: BackupGroup[]) {
  const { topic, hubUrl } = ctx.opts;
  const { availability, device, parentOf, toSite, allAlerts } = ctx;
  const rows: HostRow[] = [];
  // hosts with a device (the commands of the root go to them only)
  const published = new Set<string>();

  // hosts ranked by load for the tops: online, not roaming (their last values would be stale); a metric whose alerts
  // are switched off on a host does not rank it
  const loads: { name: string; cpu: number | null; mem: number | null; disk: number | null; volume: string | null }[] = [];

  const stackLabel: Record<string, string> = { running: 'En marche', partial: 'Partielle', stopped: 'Arrêtée', down: 'Down' };

  for (const state of hosts) {
    const { host, online: isOnline, busy, agentOutdated, latestAgentVersion, status: given, probes: hostProbes = [] } = state;
    const hid = host._id.toHexString();
    const hostId = `hm_${hid}`;
    const hostKey = keys.get(hid)!;
    const hostTopic = `${topic}/${hostKey}`;
    const r = host.apt;
    const status = given ?? evaluate(host, { online: isOnline, groups: [], now: Date.now(), agentOutdated, probes: hostProbes });

    // --- Docker: one sub-component per compose stack; unmanaged stacks (own update system) are not published at all
    const view = dockerView(host);
    const managed = view?.stacks.filter((v) => v.managed) ?? [];
    rows.push({ state, managed });

    const rolled = rolledUp(status).map((x) => ({ ...x, host: host.name }));
    allAlerts.push(...rolled);
    toSite(host.siteId, rolled);

    const sys = host.health?.system;
    if (isOnline && !host.roaming && sys) {
      const worst = host.health?.disks?.volumes.reduce<{ mountpoint: string; percent: number } | null>(
        (acc, v) => (!acc || v.percent > acc.percent ? v : acc), null,
      );
      const off = host.healthOverrides;
      const disk = off?.diskEnabled === false ? null : worst;
      loads.push({
        name: host.name,
        cpu: off?.cpuEnabled === false ? null : sys.cpuPercent,
        mem: off?.memoryEnabled === false ? null : sys.memPercent,
        disk: disk?.percent ?? null,
        volume: disk?.mountpoint ?? null,
      });
    }

    const parts = hostParts(ctx, host, managed.length, tracked.filter((g) => g.hostId === hid).length);
    if (!Object.values(parts).some(Boolean)) continue;
    published.add(hid);

    // --- APT sub-component: the details
    const apt = alertsOf(status.domains.apt, 'apt');
    if (r && parts.apt) {
      const secCount = r.upgradable.filter((p) => p.security).length;

      // unavailable while the agent is offline: its last report may be stale and commands would not run
      const d = device(`${hostId}_apt`, `${hostKey}_apt`, {
        name: `${host.name} · APT`, model: 'Paquets APT', via_device: hostId,
      }, [{ topic: `${hostTopic}/etat/state`, payload_available: 'ON', payload_not_available: 'OFF' }]);
      d.update('system', 'Paquets système', systemState(host, r, busy), { action: 'apt_upgrade', hostIds: [hid] });
      d.sensor('updates', 'Mises à jour', r.upgradable.length, { icon: 'mdi:package-up', state_class: 'measurement' });
      d.sensor('security', 'Mises à jour de sécurité', secCount, { icon: 'mdi:shield-alert-outline', state_class: 'measurement' });
      d.sensor('held', 'Paquets bloqués', r.held.length, { icon: 'mdi:package-variant-closed-remove', ...diag });
      d.sensor('last_check', 'Dernière vérification', r.listsUpdatedAt ? new Date(r.listsUpdatedAt).toISOString() : null, {
        device_class: 'timestamp', ...diag,
      });
      if (r.autoremovable) {
        d.sensor('autoremovable', 'Paquets à nettoyer', r.autoremovable.length, {
          icon: 'mdi:broom', json_attributes_topic: `${hostTopic}_apt/autoremovable/attributes`,
        });
        d.attributes('autoremovable', { packages: r.autoremovable });
      }
      d.alerts(apt, diag);
      d.button('check', 'Rechercher les mises à jour', { action: 'apt_update', hostIds: [hid] }, { icon: 'mdi:refresh' });
      d.finish();
    }

    for (const st of parts.docker ? managed : []) {
      const alerts = alertsOf(status.domains.docker, 'docker', (c) => c.key === st.name);
      const id = `${hostId}_docker_${st.name}`;
      const target = { stack: st.name };
      const d = device(id, `${hostKey}_docker_${st.name}`, {
        name: `${host.name} · ${st.name}`, model: 'Stack Docker', via_device: hostId,
        ...(hubUrl ? { configuration_url: `${hubUrl}/docker/${hid}/${st.name}` } : {}),
      }, [{ topic: `${hostTopic}/etat/state`, payload_available: 'ON', payload_not_available: 'OFF' }]);
      d.sensor('status', 'État', stackLabel[st.status] ?? st.status, {
        icon: 'mdi:docker', json_attributes_topic: `${hostTopic}_docker_${st.name}/status/attributes`,
      });
      d.attributes('status', {
        services: st.services.map((s) => ({
          name: s.name, image: s.image, update: s.update,
          containers: s.containers.map((c) => ({ name: c.name, state: c.state, health: c.health ?? null })),
        })),
      });
      d.sensor('containers', 'Conteneurs', `${st.running}/${st.total}`, { icon: 'mdi:package-variant' });
      d.update('images', 'Images', imagesState(st, busy), { action: 'docker_update', hostIds: [hid], target });
      d.alerts(alerts, diag);
      d.finish();
    }

    if (parts.backup) hostBackups(ctx, { host, hid, hostId, hostKey, status }, tracked);

    // --- UPS (NUT) of the host
    const ups = alertsOf(status.domains.ups, 'ups');
    const u = host.ups;
    if (u && parts.ups) {
      const flags = upsFlags(u.status);
      const d = device(`${hostId}_ups`, `${hostKey}_ups`, {
        name: `${host.name} · Onduleur`, model: u.model || 'Onduleur', via_device: hostId,
        ...(hubUrl ? { configuration_url: `${hubUrl}/hosts/${hid}` } : {}),
      }, [{ topic: `${hostTopic}/etat/state`, payload_available: 'ON', payload_not_available: 'OFF' }]);
      d.sensor('status', 'État', u.status, { icon: 'mdi:power-plug-battery' });
      d.sensor('battery', 'Charge batterie', u.charge ?? null, {
        device_class: 'battery', unit_of_measurement: '%', state_class: 'measurement',
      });
      d.sensor('runtime', 'Autonomie', u.runtime ?? null, {
        device_class: 'duration', unit_of_measurement: 's', state_class: 'measurement',
      });
      d.sensor('load', 'Charge', u.load ?? null, { icon: 'mdi:gauge', unit_of_measurement: '%', state_class: 'measurement' });
      d.sensor('input_voltage', "Tension d'entrée", u.inputVoltage ?? null, {
        device_class: 'voltage', unit_of_measurement: 'V', state_class: 'measurement',
      });
      d.sensor('battery_voltage', 'Tension batterie', u.batteryVoltage ?? null, {
        device_class: 'voltage', unit_of_measurement: 'V', state_class: 'measurement', ...diag,
      });
      d.binary('on_battery', 'Sur batterie', flags.has('OB'), { icon: 'mdi:battery-alert-variant-outline' });
      d.binary('replace_battery', 'Batterie à remplacer', flags.has('RB'), { device_class: 'problem', icon: 'mdi:battery-sync' });
      d.alerts(ups, diag);
      d.finish();
    }

    // --- host: connectivity + alerts rolled up from the sub-components
    const hostAlerts = rolledUp(status);
    const selfUpdate = !!host.capabilities?.includes('agent_update');

    const d = device(hostId, hostKey, {
      name: host.name,
      model: host.info?.osName || 'Hôte',
      via_device: parentOf(host.siteId),
      ...(host.agentVersion ? { sw_version: host.agentVersion } : {}),
      ...(hubUrl ? { configuration_url: `${hubUrl}/hosts/${hid}` } : {}),
    }, []);
    d.binary('etat', 'État', isOnline, { device_class: 'connectivity', default_entity_id: `binary_sensor.${hostKey}_etat` });
    // Windows: the sessions, unavailable while the agent is offline (the computer is off: nobody on it)
    const sessions = parts.sessions ? sessionSummary(host.sessions) : null;
    if (sessions) {
      const whileOnline = {
        availability: [...availability, { topic: `${hostTopic}/etat/state`, payload_available: 'ON', payload_not_available: 'OFF' }],
        availability_mode: 'all',
      };
      d.binary('users_logged_in', 'Utilisateur connecté', sessions.loggedIn, { device_class: 'occupancy', ...whileOnline });
      d.binary('interactive', 'Activité clavier/souris', sessions.interactive, { icon: 'mdi:mouse', ...whileOnline });
      d.binary('session_locked', 'Session verrouillée', sessions.locked, { icon: 'mdi:monitor-lock', ...whileOnline });
      d.sensor('session_changed', 'Dernier changement de session', sessions.changedAt ? new Date(sessions.changedAt).toISOString() : null, {
        icon: 'mdi:clock-outline', device_class: 'timestamp', ...whileOnline,
      });
      d.sensor('logged_users', 'Utilisateurs connectés', sessions.users.join(', ') || null, { icon: 'mdi:account-details', ...whileOnline });
      d.sensor('users', 'Utilisateurs', sessions.users.length, {
        icon: 'mdi:account-multiple', json_attributes_topic: `${hostTopic}/users/attributes`, ...whileOnline,
      });
      d.attributes('users', { users: sessions.users, sessions: host.sessions?.sessions ?? [] });
    }
    if (selfUpdate) {
      const installed = host.agentVersion || 'inconnue';
      let latest = installed;
      if (agentOutdated) latest = latestAgentVersion && latestAgentVersion !== installed ? latestAgentVersion : `${installed} (nouveau binaire)`;
      d.update('agent_update', 'Agent', {
        installed_version: installed,
        latest_version: latest,
        title: 'Agent Homelab Manager',
        in_progress: busy,
      }, { action: 'agent_update', hostIds: [hid] }, {
        entity_category: 'config',
        // unavailable while the agent is offline (no phantom update); the connectivity sensor above stays available
        availability: [...availability, { topic: `${hostTopic}/etat/state`, payload_available: 'ON', payload_not_available: 'OFF' }],
        availability_mode: 'all',
      });
    }
    // reported with the packages, but a reboot concerns the whole host
    if (r && parts.apt) d.binary('reboot_required', 'Redémarrage requis', r.rebootRequired, { device_class: 'problem', icon: 'mdi:restart-alert' });
    // Home Assistant OS: the OS and Core versions, updated from that Home Assistant (the agent offers no action there)
    const haos = parts.apt ? host.info?.haos : undefined;
    for (const [key, title, v] of [['haos_os', 'Home Assistant OS', haos?.os], ['haos_core', 'Home Assistant Core', haos?.core]] as const) {
      if (v) d.version(key, title, { installed_version: v.current, latest_version: v.latest || v.current, title }, { icon: 'mdi:home-assistant' });
    }
    // with the stacks of the host published, their check
    if (parts.docker) d.button('docker_check', 'Vérifier les images Docker', { action: 'docker_check', hostIds: [hid] }, { icon: 'mdi:docker' });
    d.alerts(hostAlerts);
    d.sensor('os', 'Système', host.info?.osName ?? null, { icon: host.info?.osId === 'windows' ? 'mdi:microsoft-windows' : 'mdi:linux', ...diag });
    d.sensor('kernel', 'Noyau', host.info?.kernel ?? null, { icon: 'mdi:chip', ...diag });
    d.sensor('ip', 'Adresse IP', host.info?.ips?.[0] ?? null, { icon: 'mdi:ip-network', ...diag });
    d.sensor('last_seen', 'Vu', host.lastSeenAt ? host.lastSeenAt.toISOString() : null, { device_class: 'timestamp', ...diag });
    d.finish();
  }

  return { rows, published, loads };
}

export type HostTotals = ReturnType<typeof hostBlock>;
