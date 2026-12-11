import { SETUP_OPTIONS, type AptReport, type AptSummary, type HostDoc } from './types.js';
import { config } from './config.js';
import { isOnline } from './agents.js';
import { needsReboot } from './reboot.js';
import { INSTALLED_TTL_MS } from './installed.js';
import { agentAhead, agentOutdated, hostBinary, hostOs } from './agentBinaries.js';
import { dockerSummary, dockerView } from './docker.js';
import { healthWithSilenced } from './healthSilence.js';
import { sessionSummary } from './sessions.js';
import { carriedBy } from './roles.js';
import { roleView } from './roleView.js';
import { hostLogs } from './logs.js';
import { pendingDto, publicationSetting } from './updatePublication.js';
import { nextWave } from './updateWaves.js';

export function summarize(report: AptReport): AptSummary {
  return {
    upgradable: report.upgradable.length,
    security: report.upgradable.filter((p) => p.security).length,
    held: report.held.length,
    rebootRequired: report.rebootRequired,
    rebootPending: report.upgradable.filter((p) => needsReboot(p.name)).length,
    autoremovable: report.autoremovable ? report.autoremovable.length : null,
  };
}

// last conformity check with the standard configuration; drift counts the modules to re-apply
export function setupDto(h: HostDoc) {
  // FEATURE_STANDARDISATION off: a check stored while it was on is not shown
  if (!h.setup || !config.featureStandardisation) return null;
  // checks of options that no longer exist (stored before an upgrade) are dropped
  const modules = h.setup.modules.filter((m) => SETUP_OPTIONS.includes(m.module));
  const acked = h.ackedKeys ?? [];
  const access = h.setup.access && {
    ...h.setup.access,
    keys: h.setup.access.keys.map((k) => ({ ...k, acknowledged: !k.managed && acked.some((a) => a.account === k.account && a.fingerprint === k.fingerprint) })),
  };
  return { ...h.setup, ...(access ? { access } : {}), modules, drift: modules.filter((m) => m.state === 'drift' || m.state === 'error').length };
}

export function hostDto(h: HostDoc) {
  const docker = dockerView(h);
  return {
    id: h._id.toHexString(),
    name: h.name,
    siteId: h.siteId ?? null,
    tags: h.tags ?? [],
    createdAt: h.createdAt,
    enrolledAt: h.enrolledAt ?? null,
    lastSeenAt: h.lastSeenAt ?? null,
    online: isOnline(h._id.toHexString()),
    roaming: !!h.roaming,
    critical: !!h.critical,
    autoSecurityUpdates: !!h.autoSecurityUpdates,
    accessNetwork: h.accessNetwork ?? 'lan',
    agentVersion: h.agentVersion ?? null,
    // cert: TLS client certificate; legacy: plain-text token of the first versions, to reinstall
    agentAuth: h.certFingerprint ? 'cert' : h.tokenHash ? 'legacy' : 'none',
    certIssuedAt: h.certIssuedAt ?? null,
    certNotAfter: h.certNotAfter ?? null,
    enrollIp: h.enrollIp ?? null,
    enrollExpiresAt: h.enrollExpiresAt && h.enrollExpiresAt > new Date() ? h.enrollExpiresAt : null,
    capabilities: h.capabilities ?? [],
    recentlyInstalled: (h.recentlyInstalled ?? [])
      .filter((p) => Date.now() - p.at < INSTALLED_TTL_MS)
      // still waiting for the reboot that makes it effective
      .map((p) => ({ ...p, rebootRequired: !!h.apt?.rebootRequired && needsReboot(p.name) })),
    agentOutdated: agentOutdated(h),
    // newer than the agent of this hub, or refuses it (version floor): no update offered
    agentAhead: agentAhead(h),
    agentMinVersion: h.agentMinVersion || null,
    latestAgentVersion: hostBinary(h)?.version ?? null,
    info: h.info ?? null,
    osFamily: hostOs(h),
    // Windows: path of the backup CLI set in the options (checked by the agent: capability backup:cli)
    backupClientPath: h.backupClientPath ?? null,
    // Windows: user sessions, and what they mean (someone logged on, all locked)
    sessions: h.sessions ?? null,
    sessionSummary: sessionSummary(h.sessions),
    // computed on read so that reports stored by older hub versions are covered too
    apt: h.apt ? { ...h.apt, upgradable: h.apt.upgradable.map((p) => ({ ...p, reboot: needsReboot(p.name) })) } : null,
    aptSummary: h.apt ? summarize(h.apt) : null,
    // what waits for the next wave (homelab#450): shown in the detail of the host only, counted nowhere
    pending: { ...pendingDto(h), nextWave: nextWave(publicationSetting(), Date.now()) },
    // compose stacks, with the update state of each service (null without Docker)
    docker,
    dockerSummary: dockerSummary(docker),
    // UPS monitored by NUT on the host (null: none)
    ups: h.ups ?? null,
    health: healthWithSilenced(h.health, h.healthSilenced),
    smartDevices: h.smartDevices ?? [],
    setupOverrides: h.setupOverrides ?? {},
    setup: setupDto(h),
    // roles of the hub this host carries (never a secret), and the services its agent found (null: never reported)
    roles: carriedBy(h._id).map((r) => roleView(r, h)),
    roleCandidates: h.roleCandidates ?? null,
    // its journals as the log servers last saw them (logs.ts): which server, the last one, the errors over a day; null: none
    logs: hostLogs(h.info?.hostname),
    // Proxmox VE guest this host is (see pve.ts), and the link set aside when it broke
    pve: h.pve ?? null,
    pveLost: h.pveLost ?? null,
    // snapshot of a PBS mounted here (pbsMount.ts); the agent link stays in the hub
    pbsMount: h.pbsMount ? (({ link, restoreJobId, ...m }) => ({ ...m, pbsHostId: link.hostId, restoring: !!restoreJobId }))(h.pbsMount) : null,
  };
}
