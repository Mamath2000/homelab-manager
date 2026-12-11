import type { ObjectId } from 'mongodb';
import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import type { TLSSocket } from 'node:tls';
import type { X509Certificate } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { hosts } from './db.js';
import { publish } from './events.js';
import { hostDto, summarize } from './hostDto.js';
import { loadAgentSettings, maybeAutoUpdate } from './agentUpdate.js';
import { recentlyInstalled } from './installed.js';
import { appendJobLog, createJob, failRunningJobs, finishJob, knownJobs, hasRunningJob, replaysJobs } from './jobs.js';
import { cleanAutoReport, reconcileAutoUpgrade } from './autoUpgrade.js';
import { checkHostSetup, onAgentHello } from './setup.js';
import { refreshLinks } from './pve.js';
import { isResult, onResult, onSynced, syncHost } from './backupJobs.js';
import { isDockerReport, isDockerUpdates, staleRegistryCheck } from './docker.js';
import { reconcileDockerLogs } from './dockerLogs.js';
import { isHaBackupReport, refreshHaBackups } from './haBackups.js';
import { isSeriesReport, onOffsiteHello, onOffsiteReport, onOffsiteSynced } from './offsite.js';
import { onMountHello, settleMount } from './pbsMount.js';
import { isUpsReport } from './ups.js';
import { isSessionReport } from './sessions.js';
import { healthConfigForHost, receiveHealthReport } from './health.js';
import { randomUUID } from 'node:crypto';
import { BROKER_SCHEMES, type AptReport, type HostDoc, type HostInfo, type HostPolicy, type RoleCandidate } from './types.js';
import { removeStackProbes } from './probes.js';
import { carriedBy } from './roles.js';
import { hostByCertificate, maybeRenewAgentCert } from './certRenew.js';
import { promoteHost, releaseHost } from './updatePublication.js';
import { cutoff, ingestApt, ingestDockerUpdates, publishedDocker, settleDockerPending } from './updateWaves.js';
import { runWaveChecks } from './scheduler.js';

declare module 'fastify' {
  interface FastifyRequest {
    agentHost?: HostDoc;
    agentPeer?: PeerCertificate;
  }
}

const connections = new Map<string, WebSocket>();

// Client certificate an agent connected with: its key is the one a renewal is signed for (certRenew.ts).
export interface PeerCertificate {
  spki: Buffer; // DER SubjectPublicKeyInfo
  notAfter: Date;
}
const peers = new Map<string, PeerCertificate>();

export function peerCertificate(hostId: string) {
  return connections.has(hostId) ? peers.get(hostId) : undefined;
}

export function isOnline(hostId: string) {
  return connections.has(hostId);
}

// Runs the registry check left due by a docker report, once the host is free (one job at a time):
// the flag is cleared when the job starts, so a failing check is not retried in a loop.
async function dockerRecheck(hostId: ObjectId) {
  const id = hostId.toHexString();
  if (!isOnline(id) || hasRunningJob(id)) return;
  const host = await hosts.findOneAndUpdate({ _id: hostId, dockerRecheck: true }, { $unset: { dockerRecheck: '' } });
  if (host) await createJob(host, 'docker_check', [], 'schedule');
}

// Jobs of an agent that replays its results (job_replay) wait this long for it to come back, then fail.
const REPLAY_WAIT_MS = 5 * 60_000;
const replayTimers = new Map<string, NodeJS.Timeout>();

export function awaitAgent(hostId: string) {
  clearTimeout(replayTimers.get(hostId));
  const timer = setTimeout(() => {
    replayTimers.delete(hostId);
    if (!isOnline(hostId)) failRunningJobs(hostId, 'agent disconnected (no result after 5 min)').catch(() => {});
  }, REPLAY_WAIT_MS);
  timer.unref();
  replayTimers.set(hostId, timer);
}

export function sendToAgent(hostId: string, msg: unknown) {
  const ws = connections.get(hostId);
  if (!ws || ws.readyState !== ws.OPEN) return false;
  ws.send(JSON.stringify(msg));
  return true;
}

// Requests answered by the agent outside the job queue (logs, compose files...).
interface Pending {
  hostId: string;
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}
const pending = new Map<string, Pending>();

export class AgentRequestError extends Error {}

export function agentRequest<T>(hostId: string, op: string, params: Record<string, unknown>, timeoutMs = 25_000): Promise<T> {
  const reqId = randomUUID();
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(reqId);
      reject(new AgentRequestError("l'agent n'a pas répondu à temps"));
    }, timeoutMs);
    pending.set(reqId, { hostId, resolve: resolve as (v: unknown) => void, reject, timer });
    if (!sendToAgent(hostId, { type: 'rpc', reqId, op, ...params })) {
      clearTimeout(timer);
      pending.delete(reqId);
      reject(new AgentRequestError('hôte hors ligne'));
    }
  });
}

// What an agent reads again on request (agent refresh.go); none asked: all it can read.
export const REFRESH_SCOPES = ['info', 'apt', 'docker', 'ha_backups', 'ups', 'health'] as const;
export type RefreshScope = (typeof REFRESH_SCOPES)[number];

// Asks an agent to read again what it reports on its own; its reports arrive before the answer, which
// lists the scopes refreshed.
export function refreshAgent(hostId: string, scopes?: RefreshScope[]) {
  return agentRequest<{ scopes: RefreshScope[] }>(hostId, 'refresh', scopes?.length ? { scopes } : {}, 60_000);
}

function settle(hostId: string, reqId: string | undefined, result: unknown, error?: string) {
  const p = reqId ? pending.get(reqId) : undefined;
  if (!p || p.hostId !== hostId) return;
  pending.delete(reqId!);
  clearTimeout(p.timer);
  if (error) p.reject(new AgentRequestError(error));
  else p.resolve(result);
}

function failPending(hostId: string) {
  for (const [reqId, p] of pending) if (p.hostId === hostId) settle(hostId, reqId, null, 'agent déconnecté');
}

export function disconnectAgent(hostId: string) {
  connections.get(hostId)?.close(4001, 'revoked');
}

// Mutual TLS: the client certificate must be issued by the hub CA (checked by the TLS layer) and
// be the one currently recorded for a host, or its renewal (revocation = the fingerprints are removed).
async function authenticate(req: FastifyRequest) {
  const socket = req.raw.socket as TLSSocket;
  if (!socket.encrypted || !socket.authorized) return null;
  const cert = socket.getPeerCertificate();
  if (!cert?.fingerprint256) return null;
  const fingerprint = cert.fingerprint256.replaceAll(':', '').toLowerCase();
  const x509: X509Certificate | undefined = socket.getPeerX509Certificate();
  const notAfter = x509 ? new Date(x509.validTo) : null;
  if (x509 && notAfter && !Number.isNaN(notAfter.getTime())) {
    req.agentPeer = { spki: x509.publicKey.export({ type: 'spki', format: 'der' }), notAfter };
  }
  return hostByCertificate(fingerprint, req.agentPeer?.notAfter ?? null);
}

async function emitHost(hostId: HostDoc['_id']) {
  const h = await hosts.findOne({ _id: hostId });
  if (h) publish('host', hostDto(h));
}

function isReport(r: unknown): r is AptReport {
  const x = r as AptReport;
  return !!x && Array.isArray(x.upgradable) && Array.isArray(x.held) && typeof x.checkedAt === 'number';
}

// What an agent reports it found listening: only the known shapes are kept.
export function cleanCandidates(raw: unknown[]): RoleCandidate[] {
  const out: RoleCandidate[] = [];
  for (const c of raw as Record<string, unknown>[]) {
    if (!c || (c.type !== 'mqtt-broker' && c.type !== 'omada-controller' && c.type !== 'log-server') || typeof c.process !== 'string' || !Number.isInteger(c.port) || (c.port as number) < 1 || (c.port as number) > 65535) continue;
    const scheme = c.type === 'omada-controller' ? 'https' : c.type === 'log-server' ? (c.scheme === 'http' ? 'http' : 'syslog') : typeof c.scheme === 'string' && (BROKER_SCHEMES as readonly string[]).includes(c.scheme) ? c.scheme : 'mqtt';
    out.push({ type: c.type, process: c.process.slice(0, 32), port: c.port as number, scheme, ...(c.local ? { local: true } : {}), ...(c.type === 'mqtt-broker' && typeof c.version === 'string' && /^\d+\.\d+(\.\d+)?$/.test(c.version) ? { version: c.version } : {}), ...(c.type === 'mqtt-broker' && c.dynsec === true ? { dynsec: true } : {}) });
    if (out.length >= 20) break;
  }
  return out;
}

// the local policy of the host as its agent reports it: kept only in its form
const str = (v: unknown, max = 512) => (typeof v === 'string' ? v.slice(0, max) : '');
const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 64).map((x) => x.slice(0, 512)) : []);
export function cleanPolicy(v: unknown): HostPolicy | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const p = v as Record<string, unknown>;
  return {
    file: str(p.file),
    invalid: p.invalid === true,
    agentInstall: p.agentInstall === true,
    deny: strs(p.deny),
    pbsFingerprints: strs(p.pbsFingerprints),
    pinPbs: p.pinPbs === true,
    pinnedPbs: str(p.pinnedPbs, 256),
    pinFile: str(p.pinFile),
  };
}

interface AgentMessage {
  type: string;
  version?: string;
  info?: HostInfo;
  capabilities?: unknown;
  roleCandidates?: unknown;
  policy?: unknown;
  binaryHash?: unknown;
  minVersion?: unknown;
  report?: unknown;
  docker?: unknown;
  updates?: unknown;
  haBackups?: unknown;
  offsite?: unknown;
  ups?: unknown;
  upsGone?: unknown;
  sessions?: unknown;
  healthSystem?: unknown;
  healthDisks?: unknown;
  healthSmart?: unknown;
  healthRaid?: unknown;
  reqId?: string;
  result?: unknown;
  jobId?: string;
  data?: string;
  exitCode?: number;
  error?: string;
  jobs?: unknown;
}

export function registerAgentSocket(app: FastifyInstance) {
  app.get(
    '/agent/ws',
    {
      websocket: true,
      preValidation: async (req, reply) => {
        const host = await authenticate(req);
        if (!host) return reply.code(401).send({ error: 'unknown or revoked agent certificate' });
        req.agentHost = host;
      },
    },
    async (socket, req) => {
      const host = req.agentHost!;
      const id = host._id.toHexString();
      const log = req.log.child({ host: host.name });

      const connectedAt = Date.now();
      const previous = connections.get(id);
      if (previous) {
        previous.close(4000, 'replaced by a new connection');
        // output of jobs started on the old connection can no longer reach us (unless the agent replays it)
        (async () => (await replaysJobs(id)) || (await failRunningJobs(id, 'agent reconnected')))().catch((err) =>
          log.error({ err }, 'failed to close jobs'),
        );
      }
      connections.set(id, socket);
      if (req.agentPeer) peers.set(id, req.agentPeer);
      else peers.delete(id);
      clearTimeout(replayTimers.get(id));
      replayTimers.delete(id);
      log.info('agent connected');

      let alive = true;
      socket.on('pong', () => (alive = true));
      const heartbeat = setInterval(() => {
        if (!alive) return socket.terminate();
        alive = false;
        socket.ping();
      }, 30_000);

      socket.on('message', async (raw) => {
        // taken before any await: what a report brings was seen before the end of the job announced after it (homelab#450)
        const receivedAt = Date.now();
        let msg: AgentMessage;
        try {
          msg = JSON.parse(raw.toString());
        } catch {
          return;
        }
        try {
          switch (msg.type) {
            case 'hello': {
              const before = await hosts.findOne({ _id: host._id }, { projection: { 'info.macs': 1, 'info.osId': 1, 'info.ips': 1 } });
              // first hello of a Windows workstation: switched off at night, it is roaming (can be unset)
              const roaming = msg.info?.osId === 'windows' && !before?.info ? { roaming: true } : {};
              await hosts.updateOne(
                { _id: host._id },
                {
                  $set: {
                    info: msg.info,
                    agentVersion: msg.version,
                    capabilities: Array.isArray(msg.capabilities) ? msg.capabilities.filter((c) => typeof c === 'string') : [],
                    agentHash: typeof msg.binaryHash === 'string' ? msg.binaryHash : '',
                    agentMinVersion: typeof msg.minVersion === 'string' ? msg.minVersion : '',
                    lastSeenAt: new Date(),
                    ...roaming,
                    // absent: this agent cannot tell (old, or no `ss`): what was known stays
                    ...(Array.isArray(msg.roleCandidates) ? { roleCandidates: cleanCandidates(msg.roleCandidates) } : {}),
                    // absent: agent older than the local policy
                    ...(cleanPolicy(msg.policy) ? { policy: cleanPolicy(msg.policy)! } : {}),
                  },
                },
              );
              await emitHost(host._id);
              // the address of a broker follows the IPs of its host
              if (carriedBy(host._id).length && JSON.stringify(before?.info?.ips ?? null) !== JSON.stringify(msg.info?.ips ?? null)) publish('probe.config', {});
              const healthHost = await hosts.findOne({ _id: host._id });
              if (healthHost?.capabilities?.includes('health')) sendToAgent(id, await healthConfigForHost(healthHost));
              await maybeAutoUpdate(host._id);
              // the client certificate, when its renewal is due (it reconnects with the new one): not awaited
              // req.log: certRenew.ts names the host itself (the scheduler calls it too)
              maybeRenewAgentCert(host._id, req.log).catch((err) => log.warn({ err }, 'certificate renewal failed'));
              // answered through this socket: not awaited
              onAgentHello(host._id).catch((err) => log.warn({ err }, 'standardisation check failed'));
              // its backups: the agent keeps them on disk, this resends the current definition
              syncHost(host._id).catch((err) => log.warn({ err }, 'backup sync failed'));
              // the secondary PBS: the definition of the daily series of the copies
              onOffsiteHello(host._id).catch((err) => log.warn({ err }, 'offsite series sync failed'));
              // a mounted snapshot: lost at a reboot, or an unmount / a revocation waiting for this agent
              onMountHello(host._id, log).catch((err) => log.warn({ err }, 'PBS mount reconciliation failed'));
              // new MAC addresses: the link with a Proxmox VE guest may change
              if (JSON.stringify(before?.info?.macs ?? null) !== JSON.stringify(msg.info?.macs ?? null)) {
                refreshLinks().then(() => publish('backups', {})).catch((err) => log.warn({ err }, 'PVE link failed'));
              }
              break;
            }
            case 'apt_report':
              if (!isReport(msg.report)) return;
              {
                const report = cleanAutoReport(msg.report);
                const current = await hosts.findOne({ _id: host._id }, { projection: { apt: 1, aptRaw: 1, aptPending: 1, recentlyInstalled: 1, updatesReleasedAt: 1 } });
                const { publication } = await loadAgentSettings();
                // the novelties wait for the next wave (updateWaves.ts)
                const state = ingestApt(current ?? {}, report, receivedAt, cutoff(publication, receivedAt, current?.updatesReleasedAt));
                await hosts.updateOne(
                  { _id: host._id },
                  {
                    $set: {
                      ...state,
                      aptSummary: summarize(state.apt),
                      // compared with the raw report: a waiting package installed by an upgrade shows as installed too
                      recentlyInstalled: recentlyInstalled(current?.aptRaw ?? current?.apt, report, current?.recentlyInstalled),
                      lastSeenAt: new Date(),
                    },
                  },
                );
                // a manual check may have ended meanwhile
                await promoteHost(host._id, receivedAt, publication);
              }
              await emitHost(host._id);
              // the choice of its options not in place yet (saved while offline, file changed by hand...)
              {
                const fresh = await hosts.findOne({ _id: host._id });
                if (fresh) reconcileAutoUpgrade(fresh, 'retry').catch((err) => log.warn({ err }, 'automatic security updates not applied'));
              }
              break;
            case 'docker_report':
              if (!isDockerReport(msg.docker)) return;
              {
                const current = await hosts.findOne({ _id: host._id }, { projection: { docker: 1, dockerUpdates: 1, dockerUpdatesRaw: 1, dockerPending: 1 } });
                const recheck = staleRegistryCheck(current?.docker, msg.docker, current?.dockerUpdates);
                // an image pulled up to the digest waiting for the wave: no longer waiting
                const pending = current?.dockerPending?.length && current.dockerUpdatesRaw ? settleDockerPending(current.dockerPending, msg.docker) : null;
                const settled = pending && pending.length !== current!.dockerPending!.length
                  ? { dockerPending: pending, dockerUpdates: publishedDocker(current!.dockerUpdatesRaw!, pending) }
                  : {};
                await hosts.updateOne(
                  { _id: host._id },
                  { $set: { docker: msg.docker, lastSeenAt: new Date(), ...settled, ...(recheck ? { dockerRecheck: true } : {}) } },
                );
                await emitHost(host._id);
                await removeStackProbes(host._id, msg.docker.stacks.map((st) => st.name));
                if (recheck) log.info('local images changed since the registry check');
                await dockerRecheck(host._id);
                // the collector of the journals of the containers follows the log server of the host
                const fresh = await hosts.findOne({ _id: host._id });
                if (fresh) reconcileDockerLogs(fresh).catch((err) => log.warn({ err }, 'journals of the containers not set again'));
              }
              break;
            case 'docker_updates':
              if (!isDockerUpdates(msg.updates)) return;
              {
                const current = await hosts.findOne({ _id: host._id }, { projection: { docker: 1, dockerUpdates: 1, dockerUpdatesRaw: 1, dockerPending: 1, updatesReleasedAt: 1 } });
                const { publication } = await loadAgentSettings();
                const state = ingestDockerUpdates(current ?? {}, msg.updates, receivedAt, cutoff(publication, receivedAt, current?.updatesReleasedAt));
                await hosts.updateOne({ _id: host._id }, { $set: state, $unset: { dockerRecheck: '' } });
                await promoteHost(host._id, receivedAt, publication);
              }
              await emitHost(host._id);
              break;
            case 'ha_backups':
              if (!isHaBackupReport(msg.haBackups)) return;
              await refreshHaBackups(host._id, msg.haBackups);
              await emitHost(host._id);
              break;
            case 'session_report':
              if (!isSessionReport(msg.sessions)) return;
              await hosts.updateOne({ _id: host._id }, { $set: { sessions: msg.sessions, lastSeenAt: new Date() } });
              await emitHost(host._id);
              break;
            case 'ups_report':
              if (msg.upsGone === true) {
                // sent by every agent without a UPS after a connection: only a host that holds a report changes
                const gone = await hosts.updateOne({ _id: host._id, ups: { $exists: true } }, { $unset: { ups: '' } });
                if (gone.modifiedCount) await emitHost(host._id);
                return;
              }
              if (!isUpsReport(msg.ups)) return;
              await hosts.updateOne({ _id: host._id }, { $set: { ups: msg.ups, lastSeenAt: new Date() } });
              await emitHost(host._id);
              break;
            case 'health_system':
              if (await receiveHealthReport(host._id, 'system', msg.healthSystem)) await emitHost(host._id);
              else log.warn('discarded invalid health system report');
              break;
            case 'health_disks':
              if (await receiveHealthReport(host._id, 'disks', msg.healthDisks)) await emitHost(host._id);
              else log.warn('discarded invalid health disk report');
              break;
            case 'health_smart':
              if (await receiveHealthReport(host._id, 'smart', msg.healthSmart)) await emitHost(host._id);
              else log.warn('discarded invalid health SMART report');
              break;
            case 'health_raid':
              if (await receiveHealthReport(host._id, 'raid', msg.healthRaid)) await emitHost(host._id);
              else log.warn('discarded invalid health RAID report');
              break;
            case 'backup_synced':
              await onSynced(host._id, msg.data, msg.error);
              break;
            case 'offsite_synced':
              await onOffsiteSynced(host._id, msg.data, msg.error, log);
              break;
            case 'offsite_report':
              if (!isSeriesReport(msg.offsite)) return;
              await onOffsiteReport(host._id, msg.offsite, log);
              break;
            case 'backup_result':
              if (!isResult(msg.result)) return;
              {
                const current = await hosts.findOne({ _id: host._id });
                if (current) await onResult(current, msg.result);
              }
              break;
            case 'rpc_result':
              settle(id, msg.reqId, msg.result, msg.error);
              break;
            case 'job_log':
              if (msg.jobId && typeof msg.data === 'string') appendJobLog(msg.jobId, id, msg.data);
              break;
            case 'job_done':
              if (msg.jobId) {
                const job = await finishJob(msg.jobId, id, msg.exitCode ?? 0, msg.error);
                // the agent keeps the result until then (also one already closed here: sent twice)
                sendToAgent(id, { type: 'job_done_ack', jobId: msg.jobId });
                // the mount read by a database restore goes with its job
                if (job?.action === 'db_restore') settleMount(log).catch((err) => log.warn({ err }, 'PBS mount reconciliation failed'));
                if (job?.action === 'setup_apply') checkHostSetup(host._id).catch((err) => log.warn({ err }, 'standardisation check failed'));
                // a manual check publishes what it found at once, waves or not (homelab#450)
                if ((job?.action === 'apt_update' || job?.action === 'docker_check') && (job.trigger === 'manual' || job.trigger === 'homeassistant')) {
                  if (await releaseHost(host._id, receivedAt, (await loadAgentSettings()).publication)) await emitHost(host._id);
                }
                // a report received during the job (docker_update...) may have left a registry check due
                await dockerRecheck(host._id);
                // waves: the registry check follows the apt-get update of the same slot (one job at a time)
                if (job?.action === 'apt_update' && job.trigger === 'schedule') await runWaveChecks(log, host._id);
              }
              break;
            case 'jobs_known':
              // after the results kept during a disconnection: a job sent before this connection that the
              // agent has no record of never reached it
              {
                const known = knownJobs(msg.jobs);
                if (!known) return;
                await failRunningJobs(id, "job non reçu par l'agent", (jobId, since) => known.has(jobId) || since >= connectedAt);
                await dockerRecheck(host._id);
              }
              break;
          }
        } catch (err) {
          log.error({ err }, 'failed to handle agent message');
        }
      });

      socket.on('close', async () => {
        clearInterval(heartbeat);
        // a reconnect may already have replaced this socket
        if (connections.get(id) !== socket) return;
        connections.delete(id);
        peers.delete(id);
        log.info('agent disconnected');
        failPending(id);
        // an agent that replays its results sends them at its next connection, if it comes back in time
        if (await replaysJobs(id)) awaitAgent(id);
        else await failRunningJobs(id, 'agent disconnected');
        await hosts.updateOne({ _id: host._id }, { $set: { lastSeenAt: new Date() } });
        await emitHost(host._id);
      });

      // Listeners must be attached before the first await, so this comes last.
      const now = new Date();
      await hosts.updateOne({ _id: host._id }, { $set: { lastSeenAt: now, ...(req.agentPeer ? { certNotAfter: req.agentPeer.notAfter } : {}) } });
      await hosts.updateOne({ _id: host._id, enrolledAt: { $exists: false } }, { $set: { enrolledAt: now } });
      await emitHost(host._id);
    },
  );
}
