import { createWriteStream, existsSync, mkdirSync } from 'node:fs';
import { startBrokerAnonymousCheck } from './brokerAnonymous.js';
import { dirname } from 'node:path';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import Fastify from 'fastify';
import { flushAudit, registerAudit } from './audit.js';
import { registerAuth } from './auth.js';
import { config } from './config.js';
import { closeDb, connectDb } from './db.js';
import { prepareStoredSecrets } from './storedSecrets.js';
import { purgeOrphanJobs } from './backupJobs.js';
import { migrateGroups } from './catalog.js';
import { migrateEnabled } from './disconnect.js';
import { registerSecurityHeaders } from './securityHeaders.js';
import { registerEvents, subscribe } from './events.js';
import { flushLogs, recoverJobs } from './jobs.js';
import { bootstrapSuperadmin } from './superadmin.js';
import { registerHostRoutes } from './routes/hosts.js';
import { registerJobRoutes } from './routes/jobs.js';
import { registerAuditRoutes } from './routes/audit.js';
import { registerSiteRoutes } from './routes/sites.js';
import { registerProbeRoutes } from './routes/probes.js';
import { registerRoleRoutes } from './routes/roles.js';
import { registerOmadaRoutes } from './routes/omada.js';
import { registerEsphomeRoutes } from './routes/esphome.js';
import { brokerSites, startEsphome } from './esphome.js';
import { syncEsphomeEquipments } from './esphomeEquipments.js';
import { startOmadaPoller } from './omadaSync.js';
import { registerLogRoutes } from './routes/logs.js';
import { startLogPoller } from './logs.js';
import { watchSettingsRoles } from './roleEvents.js';
import { migrateDynsecIdentity } from './mqttDynsec.js';
import { loadRoles, migrateHostRoles, migrateRoleNames } from './roles.js';
import { migrateAccessManifest } from './setup.js';
import { registerEquipmentRoutes } from './routes/equipments.js';
import { registerSetupRoutes } from './routes/setup.js';
import { registerBackupRoutes } from './routes/backups.js';
import { registerBackupJobRoutes } from './routes/backupJobs.js';
import { registerOffsiteRoutes } from './routes/offsite.js';
import { registerPbsMountRoutes } from './routes/pbsMount.js';
import { registerPbsBrowseRoutes } from './routes/pbsBrowse.js';
import { registerDbRestoreRoutes } from './routes/dbRestore.js';
import { registerNextcloudRoutes } from './routes/nextcloud.js';
import { refreshManaged } from './backupJobs.js';
import { startPbsPoller } from './pbs.js';
import { startOffsitePoller } from './offsite.js';
import { startMountReconciler } from './pbsMount.js';
import { startBrowseSweeper } from './pbsBrowse.js';
import { migratePveClusters, migratePveRoleType, startPvePoller } from './pve.js';
import { startProbes } from './probes.js';
import { reconcileRefusedWatch, stopRefusedWatch } from './refusedLog.js';
import { registerPasskeyRoutes } from './routes/passkeys.js';
import { registerUserRoutes } from './routes/users.js';
import { registerSummaryRoutes } from './routes/summary.js';
import { registerDiskRoutes } from './routes/disks.js';
import { registerHealthRoutes } from './health.js';
import { registerSecurityHealthRoutes } from './securityHealth.js';
import { registerAgentSettingsRoutes } from './routes/settings.js';
import { registerHomeAssistantRoutes } from './routes/homeassistant.js';
import { migrateHaSettings } from './homeassistant/migrate.js';
import { registerAgentDownloadRoute } from './routes/install.js';
import { HomeAssistantBridges } from './homeassistant/bridge.js';
import { startScheduler } from './scheduler.js';
import { startAlerts } from './alerts.js';
import { startAgentServer } from './agentServer.js';
import { registerHttpPolicy, registerProxyGuard } from './transport.js';
import { startUiTlsServer } from './uiTls.js';

// LOG_FILE: the JSON logs go to stdout and to this file (appended, rotation is up to the host).
function logStream() {
  if (!config.logFile) return undefined;
  mkdirSync(dirname(config.logFile), { recursive: true });
  const file = createWriteStream(config.logFile, { flags: 'a' });
  return { write: (line: string) => (process.stdout.write(line), file.write(line)) };
}

// forceCloseConnections: app.close() also drops the hijacked SSE streams instead of waiting for clients.
const app = Fastify({
  logger: { level: process.env.LOG_LEVEL || 'info', stream: logStream() },
  trustProxy: config.trustProxy,
  forceCloseConnections: true,
});

// the ports of the hub must differ (the TLS port of the UI is optional)
const ports = [config.port, config.agentTlsPort, ...(config.httpsPort ? [config.httpsPort] : [])];
if (new Set(ports).size !== ports.length) {
  app.log.fatal({ PORT: config.port, AGENT_TLS_PORT: config.agentTlsPort, HTTPS_PORT: config.httpsPort }, 'the ports of the hub must differ');
  process.exit(1);
}
if (config.trustProxy === true) {
  app.log.warn('TRUST_PROXY=true: any client is trusted for X-Forwarded-*; give the address of the proxy instead (TRUST_PROXY=192.168.1.20), or keep the port reachable by the proxy alone');
}

// MFA_REQUIRED cannot apply without passkeys: said here and on the Security page, the admins are not locked out
if (config.mfaRequired && !config.webauthnRpId) {
  app.log.error('MFA_REQUIRED=true without WEBAUTHN_RP_ID: passkeys are disabled, the obligation does not apply; set WEBAUTHN_RP_ID to the domain of the UI');
}

await connectDb();
await migrateGroups();
await purgeOrphanJobs(app.log);
await migrateEnabled();
await migrateHostRoles();
await migrateAccessManifest(app.log);
await migratePveRoleType();
await migratePveClusters(app.log);
await migrateRoleNames(app.log);
// before anything reads a secret: a hub without its master key does not run on sealed secrets
try {
  await prepareStoredSecrets(app.log);
} catch (err) {
  app.log.fatal({ err }, 'secrets: cannot start');
  await closeDb();
  process.exit(1);
}
await migrateDynsecIdentity(app.log);
await loadRoles();
// Home Assistant, a role of the hub (homelab#361): the bridge of the settings becomes one
await migrateHaSettings(app.log);
await recoverJobs();
await bootstrapSuperadmin();
// groups of the backup jobs: also covers the definitions stored by an older hub
await refreshManaged();

await app.register(cookie);
// security headers of every response, static files and index.html fallback included
await registerSecurityHeaders(app);

// first of all: headers from a proxy that is not declared in TRUST_PROXY
registerProxyGuard(app);
// before the authentication: the http port sends the browsers to the TLS one, when there is one
registerHttpPolicy(app);

// before any route: who acts, and the journal of the key actions
registerAudit(app);
registerAuth(app);
registerEvents(app);
registerAuditRoutes(app);
registerHostRoutes(app);
registerJobRoutes(app);
registerSiteRoutes(app);
registerProbeRoutes(app);
registerRoleRoutes(app);
registerOmadaRoutes(app);
registerEsphomeRoutes(app);
registerLogRoutes(app);
registerEquipmentRoutes(app);
registerSetupRoutes(app);
registerBackupRoutes(app);
registerBackupJobRoutes(app);
registerOffsiteRoutes(app);
registerPbsMountRoutes(app);
registerPbsBrowseRoutes(app);
registerDbRestoreRoutes(app);
registerNextcloudRoutes(app);
registerUserRoutes(app);
registerPasskeyRoutes(app);
registerSummaryRoutes(app);
registerDiskRoutes(app);
registerHealthRoutes(app);
registerSecurityHealthRoutes(app);
const bridges = new HomeAssistantBridges(app.log);
registerHomeAssistantRoutes(app, bridges);
registerAgentSettingsRoutes(app, bridges);
registerAgentDownloadRoute(app);
// public: no version, an attacker would only use it to pick a known flaw (homelab#304)
app.get('/api/health', async () => ({ ok: true }));
// The agents moved to the TLS port: an old install / upgrade command fails with an explanation
// instead of piping the UI page into sh.
app.get('/install.sh', (_req, reply) =>
  reply
    .type('text/x-shellscript')
    .send(
      `#!/bin/sh\necho "error: the agents now use the TLS port of the hub: copy the install command from the hub UI (Hôtes > hôte > Nouvelle commande d'installation)" >&2\nexit 1\n`,
    ),
);

// Serve the built React UI, with SPA fallback for client-side routes.
const hasWeb = existsSync(config.webDir);
if (hasWeb) await app.register(fastifyStatic, { root: config.webDir });
app.setNotFoundHandler((req, reply) => {
  if (hasWeb && req.method === 'GET' && !req.url.startsWith('/api/') && !req.url.startsWith('/agent/')) {
    return reply.sendFile('index.html');
  }
  return reply.code(404).send({ error: 'not found' });
});

const flushTimer = setInterval(() => flushLogs().catch((err) => app.log.error({ err }, 'log flush failed')), 2000);
const stopScheduler = startScheduler(app.log);
const stopAlerts = startAlerts(app.log);
const stopPbsPoller = startPbsPoller(app.log);
const stopOffsitePoller = startOffsitePoller(app.log);
const stopMountReconciler = startMountReconciler(app.log);
const stopBrowseSweeper = startBrowseSweeper(app.log);
const stopPvePoller = startPvePoller(app.log);
const stopOmadaPoller = startOmadaPoller(app.log);
const stopLogPoller = startLogPoller(app.log);
const stopProbes = startProbes(app.log);
// after the probes: it listens on the connections of their engine
const stopEsphome = startEsphome(app.log, async (d) => syncEsphomeEquipments(d, (await brokerSites()).get(d.brokerId)));
await bridges.sync();
watchSettingsRoles();
// a role changed (a home-assistant one, or the broker of one: edited, moved, its host got other IPs): a bridge does nothing
// when its address, account and settings are the same
const brokerCheck = startBrokerAnonymousCheck(app.log);
// the connections refused by the brokers whose accounts the hub manages (refusedLog.ts)
const watchRefused = () => reconcileRefusedWatch(app.log).catch((err) => app.log.warn({ err }, 'refused connections'));
void watchRefused();
subscribe((event) => {
  if (event === 'probe.config') void watchRefused();
  if (event === 'probe.config') brokerCheck.run();
  if (event === 'probe.config') void bridges.sync();
});

let agentServer: Awaited<ReturnType<typeof startAgentServer>> | null = null;
let uiTlsServer: Awaited<ReturnType<typeof startUiTlsServer>> | null = null;
let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(flushTimer);
  stopScheduler();
  stopAlerts();
  stopPbsPoller();
  stopOffsitePoller();
  stopMountReconciler();
  stopBrowseSweeper();
  stopPvePoller();
  stopOmadaPoller();
  stopLogPoller();
  await stopEsphome();
  stopProbes();
  stopRefusedWatch();
  await bridges.stop();
  await flushLogs().catch(() => {});
  await flushAudit();
  await uiTlsServer?.close();
  await app.close();
  await agentServer?.close();
  await closeDb();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// HTTP_MODE=local: next to the TLS port, http answers on the loopback only (Docker health check, local tools)
const local = config.httpsPort && config.httpMode === 'local';
await app.listen({ port: config.port, host: local ? '127.0.0.1' : config.host });
if (config.httpsPort) uiTlsServer = await startUiTlsServer(app, app.log);
agentServer = await startAgentServer();
