import { ObjectId } from 'mongodb';
import { hostBinary } from './agentBinaries.js';
import { awaitAgent, sendToAgent } from './agents.js';
import { auditContext, jobBy, recordAudit } from './audit.js';
import { hosts, jobs } from './db.js';
import { publish } from './events.js';
import type { DbRestoreInfo, HostDoc, JobAction, JobDoc, SetupOption } from './types.js';
import { pendingInstalledByApt, pendingPulledByDocker } from './updateWaves.js';

const MAX_LOG = 512 * 1024;
const PKG_RE = /^[a-z0-9][a-z0-9+.\-:]*$/;

// Logs of running jobs live in memory and are flushed to Mongo periodically.
interface Running {
  hostId: string;
  log: string;
  dirty: boolean;
  // run by the hub itself (copy to the secondary PBS): not a job of the agent, kept when it disconnects
  hub?: boolean;
  // when it was sent to the agent (ms; 0: taken up from a previous hub process): jobs_known only closes
  // the jobs sent before the connection that reports it
  since: number;
}
const running = new Map<string, Running>();

export function validPackages(pkgs: string[]) {
  return pkgs.every((p) => PKG_RE.test(p));
}

// Security updates of the last report of a host (apt_upgrade limited to them).
export function securityPackages(h: Pick<HostDoc, 'apt'>) {
  return (h.apt?.upgradable ?? []).filter((p) => p.security).map((p) => p.name);
}

export function jobDto(j: JobDoc, withLog = false) {
  const id = j._id.toHexString();
  return {
    id,
    hostId: j.hostId.toHexString(),
    hostName: j.hostName,
    action: j.action,
    packages: j.packages,
    stack: j.stack ?? null,
    service: j.service ?? null,
    modules: j.modules ?? null,
    backupJobName: j.backupJobName ?? null,
    method: j.method ?? null,
    autoEnabled: j.autoEnabled ?? null,
    logCollect: j.logCollect ?? null,
    dbRestore: j.dbRestore ?? null,
    alsoPending: j.alsoPending ?? [],
    installTarget: j.installTarget ? { cluster: j.installTarget.cluster, vmid: j.installTarget.vmid, node: j.installTarget.node ?? null, hostId: j.installTarget.hostId.toHexString() } : null,
    trigger: j.trigger,
    by: j.by ?? null,
    status: j.status,
    createdAt: j.createdAt,
    finishedAt: j.finishedAt ?? null,
    exitCode: j.exitCode ?? null,
    error: j.error ?? null,
    ...(withLog ? { log: running.get(id)?.log ?? j.log } : {}),
  };
}

export function hasRunningJob(hostId: string) {
  for (const r of running.values()) if (r.hostId === hostId && !r.hub) return true;
  return false;
}

export interface JobTarget {
  stack?: string;
  service?: string;
  // lock: session to lock
  sessionId?: number;
  // setup_apply: what the agent applies (built by setup.ts from the profile, never from the request)
  setup?: { modules: SetupOption[] } & Record<string, unknown>;
  // backup_run: id and name of the backup job
  backupJob?: string;
  backupJobName?: string;
  // backup_install: how to install the client
  method?: 'apt' | 'docker';
  // apt_auto_set: automatic security updates on or off
  enabled?: boolean;
  // docker_log_collect: what the job is about (info, stored) and where the collector sends (sent; address "": removed)
  logCollectInfo?: NonNullable<JobDoc['logCollect']>;
  logCollect?: { address: string; port?: number; protocol?: 'tcp'; recreate?: string[] };
  // agent_install: what the agent runs (holds the enrollment code: only sent, never stored) and what the job is about
  install?: { kind: 'lxc' | 'node'; vmid?: number; node?: string; code: string; installCurl: boolean };
  installTarget?: { cluster: string; vmid: number; node?: string; hostId: ObjectId };
  // db_restore: what is shown (info) and what the agent receives (restore: holds the password, only sent, never stored)
  dbRestoreInfo?: DbRestoreInfo;
  dbRestore?: Record<string, unknown>;
  // a job whose id is known beforehand (db_restore: the mount names it)
  jobId?: ObjectId;
}

// Who launched a job: the account, key or MQTT command being served (audit.ts), for the manual and Home Assistant
// jobs only (a planned job started by a request, such as the agent updates once turned on, is the hub's own).
function launchedBy(trigger: JobDoc['trigger']) {
  const ctx = auditContext();
  return ctx && ctx.actor.kind !== 'anonymous' && (trigger === 'manual' || trigger === 'homeassistant') ? ctx : null;
}

function auditJob(job: JobDoc) {
  void recordAudit({
    category: 'job',
    action: 'job.start',
    target: { kind: 'host', id: job.hostId.toHexString(), name: job.hostName },
    details: {
      job: job._id.toHexString(),
      action: job.action,
      ...(job.packages.length ? { packages: job.packages } : {}),
      ...(job.stack ? { stack: job.stack } : {}),
      ...(job.service ? { service: job.service } : {}),
      ...(job.modules ? { modules: job.modules } : {}),
      ...(job.backupJobName ? { backupJob: job.backupJobName } : {}),
      ...(job.autoEnabled !== undefined ? { enabled: job.autoEnabled } : {}),
      ...(job.logCollect ? { logCollect: job.logCollect } : {}),
      ...(job.dbRestore ? { dbRestore: { source: job.dbRestore.source, target: job.dbRestore.target } } : {}),
      ...(job.installTarget ? { install: { cluster: job.installTarget.cluster, vmid: job.installTarget.vmid, node: job.installTarget.node } } : {}),
    },
    ok: job.status !== 'failed',
    error: job.status === 'failed' ? job.error : undefined,
  });
}

// What waits for the next wave and an upgrade installs too (homelab#450): shown with the job.
export function alsoPending(host: Pick<HostDoc, 'aptPending' | 'dockerPending' | 'docker'>, action: JobAction, packages: string[], target: Pick<JobTarget, 'stack' | 'service'> = {}) {
  if (action === 'docker_update' && target.stack) return pendingPulledByDocker(host.docker, host.dockerPending, target.stack, target.service);
  return pendingInstalledByApt(action, packages, host.aptPending);
}

export async function createJob(host: HostDoc, action: JobAction, packages: string[], trigger: JobDoc['trigger'], target: JobTarget = {}) {
  const by = launchedBy(trigger);
  const pending = alsoPending(host, action, packages, target);
  const job: JobDoc = {
    _id: target.jobId ?? new ObjectId(),
    hostId: host._id,
    hostName: host.name,
    action,
    packages,
    ...(target.stack ? { stack: target.stack } : {}),
    ...(target.service ? { service: target.service } : {}),
    ...(target.sessionId !== undefined ? { sessionId: target.sessionId } : {}),
    ...(target.setup ? { modules: target.setup.modules } : {}),
    ...(target.backupJob ? { backupJobId: new ObjectId(target.backupJob), backupJobName: target.backupJobName } : {}),
    ...(target.method ? { method: target.method } : {}),
    ...(target.enabled !== undefined ? { autoEnabled: target.enabled } : {}),
    ...(target.logCollectInfo ? { logCollect: target.logCollectInfo } : {}),
    ...(target.installTarget ? { installTarget: target.installTarget } : {}),
    ...(target.dbRestoreInfo ? { dbRestore: target.dbRestoreInfo } : {}),
    ...(pending.length ? { alsoPending: pending } : {}),
    trigger,
    ...(by ? { by: jobBy(by.actor) } : {}),
    status: 'running',
    createdAt: new Date(),
    log: '',
  };
  const id = job._id.toHexString();
  const hostId = host._id.toHexString();
  await jobs.insertOne(job);
  running.set(id, { hostId, log: '', dirty: false, since: Date.now() });

  // the agent checks the downloaded binary against this hash
  const bin = action === 'agent_update' ? hostBinary(host) : null;
  if (action === 'agent_update' && !bin) {
    await finishJob(id, hostId, -1, `pas de binaire de l'agent pour l'architecture ${host.info?.arch ?? 'inconnue'}`);
  } else if (
    !sendToAgent(hostId, {
      type: 'run',
      jobId: id,
      action,
      packages,
      ...(target.stack ? { stack: target.stack } : {}),
      ...(target.service ? { service: target.service } : {}),
      ...(target.sessionId !== undefined ? { sessionId: target.sessionId } : {}),
      ...(target.setup ? { setup: target.setup } : {}),
      ...(target.backupJob ? { backupJob: target.backupJob } : {}),
      ...(target.method ? { method: target.method } : {}),
      ...(target.enabled !== undefined ? { enabled: target.enabled } : {}),
      ...(target.logCollect ? { logCollect: target.logCollect } : {}),
      ...(target.install ? { install: target.install } : {}),
      ...(target.dbRestore ? { dbRestore: target.dbRestore } : {}),
      ...(bin ? { sha256: bin.sha256 } : {}),
    })
  ) {
    await finishJob(id, hostId, -1, 'host is offline');
  } else {
    publish('job', jobDto(job));
  }
  const created = (await jobs.findOne({ _id: job._id }))!;
  if (by) auditJob(created);
  return created;
}

// Job run by the hub itself, shown like the others (console, Activité); its caller writes the log
// (appendJobLog) and ends it (finishJob). target.backupJobName: what it is about. jobId: a job of a previous
// hub process taken up again (left running by recoverJobs).
export async function startHubJob(host: Pick<HostDoc, '_id' | 'name'>, action: JobAction, trigger: JobDoc['trigger'], target: { backupJobName: string; createdAt?: Date }, jobId?: string) {
  const hostId = host._id.toHexString();
  if (jobId && ObjectId.isValid(jobId)) {
    const cur = await jobs.findOne({ _id: new ObjectId(jobId), status: 'running' });
    if (cur) {
      if (!running.has(jobId)) running.set(jobId, { hostId, log: cur.log, dirty: false, hub: true, since: 0 });
      return cur;
    }
  }
  const by = launchedBy(trigger);
  const job: JobDoc = {
    _id: new ObjectId(),
    hostId: host._id,
    hostName: host.name,
    action,
    packages: [],
    backupJobName: target.backupJobName,
    trigger,
    ...(by ? { by: jobBy(by.actor) } : {}),
    status: 'running',
    createdAt: target.createdAt ?? new Date(),
    log: '',
  };
  await jobs.insertOne(job);
  running.set(job._id.toHexString(), { hostId, log: '', dirty: false, hub: true, since: Date.now() });
  publish('job', jobDto(job));
  if (by) auditJob(job);
  return job;
}

export function appendJobLog(jobId: string, hostId: string, data: string) {
  const r = running.get(jobId);
  if (!r || r.hostId !== hostId) return;
  r.log += data;
  if (r.log.length > MAX_LOG) r.log = '[...]\n' + r.log.slice(-MAX_LOG);
  r.dirty = true;
  publish('job.log', { jobId, data });
}

export async function finishJob(jobId: string, hostId: string, exitCode: number, error?: string) {
  const r = running.get(jobId);
  if (!r || r.hostId !== hostId) return;
  running.delete(jobId);
  const status = exitCode === 0 && !error ? 'success' : 'failed';
  const updated = await jobs.findOneAndUpdate(
    { _id: new ObjectId(jobId) },
    { $set: { status, exitCode, error: error || undefined, finishedAt: new Date(), log: r.log } },
    { returnDocument: 'after' },
  );
  if (updated) publish('job', jobDto(updated));
  return updated;
}

// Agents that send the result of their jobs again after a lost connection (job_replay, agent jobresult.go):
// their jobs stay running across a disconnection or a hub restart.
export async function replaysJobs(hostId: string) {
  const h = await hosts.findOne({ _id: new ObjectId(hostId) }, { projection: { capabilities: 1 } });
  return !!h?.capabilities?.includes('job_replay');
}

// The ids of a jobs_known message. The agent omits an empty list (omitempty): it then knows of no job, and
// the lost ones must still be closed. null: not a list, the message is ignored.
export function knownJobs(jobs: unknown): Set<string> | null {
  if (jobs === undefined || jobs === null) return new Set();
  return Array.isArray(jobs) ? new Set(jobs.filter((j): j is string => typeof j === 'string')) : null;
}

// keep: jobs left running (jobs_known: those the agent knows of, or sent on the current connection).
export async function failRunningJobs(hostId: string, reason: string, keep: (jobId: string, since: number) => boolean = () => false) {
  for (const [jobId, r] of running) {
    if (r.hostId !== hostId || r.hub || keep(jobId, r.since)) continue;
    // a registry check cut short (agent restarted by its own update...) is still due: the flag
    // was cleared when it started, so it is raised again for the next docker report
    const job = await jobs.findOne({ _id: new ObjectId(jobId) }, { projection: { action: 1 } });
    if (job?.action === 'docker_check') await hosts.updateOne({ _id: new ObjectId(hostId) }, { $set: { dockerRecheck: true } });
    await finishJob(jobId, hostId, -1, reason);
  }
}

// Removes a job record. A job still running is forgotten too: the late output or result of its agent is ignored
// (finishJob/appendJobLog find nothing). Jobs run by the hub itself are refused: their caller still writes to them.
export async function deleteJob(jobId: ObjectId) {
  const id = jobId.toHexString();
  if (running.get(id)?.hub) return 'hub' as const;
  const gone = await jobs.findOneAndDelete({ _id: jobId }, { projection: { hostId: 1, hostName: 1, action: 1 } });
  if (!gone) return null;
  running.delete(id);
  publish('job.deleted', { id, hostId: gone.hostId.toHexString() });
  return gone;
}

export async function flushLogs() {
  for (const [jobId, r] of running) {
    if (!r.dirty) continue;
    r.dirty = false;
    await jobs.updateOne({ _id: new ObjectId(jobId) }, { $set: { log: r.log } });
  }
}

// Jobs left "running" by a previous hub process: those of an agent that replays its results are taken up
// (the hub restarted by the stack update it ran, typically); the others can never complete. Those that only
// a hub restart interrupted must not count as an attempt: the agent update is retried at the next hello,
// and the registry check left due is run again at the next docker report.
export function interruptedByRestart(running: Pick<JobDoc, 'action' | 'hostId'>[]) {
  const on = (action: JobAction) => running.filter((j) => j.action === action).map((j) => j.hostId);
  return { agentUpdate: on('agent_update'), dockerCheck: on('docker_check') };
}

// Copies to the secondary PBS go on without the hub: their job is taken up again (offsite.ts).
export async function recoverJobs() {
  const left = await jobs.find({ status: 'running', action: { $ne: 'offsite_run' } }).toArray();
  const replay = new Set(
    (await hosts.find({ _id: { $in: left.map((j) => j.hostId) }, capabilities: 'job_replay' }, { projection: { _id: 1 } }).toArray()).map((h) =>
      h._id.toHexString(),
    ),
  );
  const cut = left.filter((j) => !replay.has(j.hostId.toHexString()));
  for (const j of left) {
    const hostId = j.hostId.toHexString();
    if (!replay.has(hostId)) continue;
    running.set(j._id.toHexString(), { hostId, log: j.log ?? '', dirty: false, since: 0 });
    awaitAgent(hostId);
  }
  const interrupted = interruptedByRestart(cut);
  await jobs.updateMany({ _id: { $in: cut.map((j) => j._id) } }, { $set: { status: 'failed', error: 'hub restarted', finishedAt: new Date() } });
  if (interrupted.agentUpdate.length) {
    await hosts.updateMany({ _id: { $in: interrupted.agentUpdate } }, { $unset: { lastAgentUpdateAt: '', lastAgentUpdateHash: '' } });
  }
  if (interrupted.dockerCheck.length) await hosts.updateMany({ _id: { $in: interrupted.dockerCheck } }, { $set: { dockerRecheck: true } });
}
