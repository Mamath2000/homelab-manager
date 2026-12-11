import type { FastifyBaseLogger } from 'fastify';
import type { ObjectId } from 'mongodb';
import { isOnline } from './agents.js';
import { healthMetrics, hosts, jobs } from './db.js';
import { publish } from './events.js';
import { loadAgentSettings, maybeAutoUpdate } from './agentUpdate.js';
import { createJob, hasRunningJob } from './jobs.js';
import { renewDueAgentCerts } from './certRenew.js';
import { promoteAll } from './updatePublication.js';
import { lastCheckSlot, nextEvent, type UpdatePublication } from './updateWaves.js';

// Hosts created by the add-host dialog whose agent never connected (dialog closed, page reloaded) and
// whose install code has expired: ghosts, removed.
async function removeGhostHosts(log: FastifyBaseLogger) {
  const ghosts = await hosts
    .find({ enrolledAt: { $exists: false }, certFingerprint: { $exists: false }, tokenHash: { $exists: false }, enrollExpiresAt: { $lt: new Date() } })
    .toArray();
  for (const h of ghosts) {
    // re-checked in the filter: an enrollment may have landed since the read
    const res = await hosts.deleteOne({ _id: h._id, enrolledAt: { $exists: false }, certFingerprint: { $exists: false } });
    if (!res.deletedCount) continue;
    await jobs.deleteMany({ hostId: h._id });
    await healthMetrics.deleteMany({ hostId: h._id });
    publish('host.deleted', { id: h._id.toHexString() });
    log.info({ host: h.name }, 'removed never-enrolled host (install code expired)');
  }
}

// Waves (homelab#450): every online host not checked since the last slot (a wave minus WAVE_LEAD_MS) gets an apt-get
// update, then a registry check of its images (one job at a time: the second one when the first ends, agents.ts). A host
// offline at the slot is checked when it comes back, its novelties wait for the next wave. only: one host.
export async function runWaveChecks(log: FastifyBaseLogger, only?: ObjectId, p?: UpdatePublication) {
  const publication = p ?? (await loadAgentSettings()).publication;
  if (publication.mode !== 'waves') return;
  const slot = new Date(lastCheckSlot(publication, Date.now()));
  const scope = only ? { _id: only } : {};
  const free = (id: ObjectId) => isOnline(id.toHexString()) && !hasRunningJob(id.toHexString());
  for (const host of await hosts.find({ ...scope, capabilities: 'apt_update', $or: [{ lastAutoCheckAt: { $exists: false } }, { lastAutoCheckAt: { $lt: slot } }] }).toArray()) {
    if (!free(host._id)) continue;
    log.info({ host: host.name }, 'wave apt update');
    await hosts.updateOne({ _id: host._id }, { $set: { lastAutoCheckAt: new Date() } });
    await createJob(host, 'apt_update', [], 'schedule');
  }
  for (const host of await hosts.find({ ...scope, capabilities: 'docker', $or: [{ lastDockerAutoCheckAt: { $exists: false } }, { lastDockerAutoCheckAt: { $lt: slot } }] }).toArray()) {
    if (!free(host._id)) continue;
    log.info({ host: host.name }, 'wave docker image check');
    await hosts.updateOne({ _id: host._id }, { $set: { lastDockerAutoCheckAt: new Date() } });
    await createJob(host, 'docker_check', [], 'schedule');
  }
}

// Asks every online agent to refresh its package lists, and to check its Docker images, when
// they are older than the interval (as they come), or before each wave.
async function tick(log: FastifyBaseLogger) {
  await removeGhostHosts(log);
  for (const h of await hosts.find({}, { projection: { _id: 1 } }).toArray()) {
    if (await maybeAutoUpdate(h._id)) log.info({ host: h._id.toHexString() }, 'automatic agent update');
  }
  // agents connected for months without a new hello reach their renewal here
  await renewDueAgentCerts(log);

  const { checkIntervalHours, publication } = await loadAgentSettings();
  // a wave missed by the timer (hub stopped, clock): published here
  const published = await promoteAll(Date.now(), publication);
  if (published) log.info({ hosts: published }, 'pending updates published');
  if (publication.mode === 'waves') return runWaveChecks(log, undefined, publication);
  // an interval of 0 disables the automatic apt-get update only
  if (checkIntervalHours <= 0) return;
  const intervalMs = checkIntervalHours * 3600 * 1000;
  const threshold = Date.now() - intervalMs;
  for (const host of await hosts.find({ capabilities: 'apt_update' }).toArray()) {
    const id = host._id.toHexString();
    if (!isOnline(id) || hasRunningJob(id)) continue;
    const listsAge = host.apt?.listsUpdatedAt ?? 0;
    const lastAuto = host.lastAutoCheckAt?.getTime() ?? 0;
    if (listsAge > threshold || lastAuto > threshold) continue;
    log.info({ host: host.name }, 'scheduled apt update');
    await hosts.updateOne({ _id: host._id }, { $set: { lastAutoCheckAt: new Date() } });
    await createJob(host, 'apt_update', [], 'schedule');
  }

  // same interval for the registry check of the Docker images (one job at a time per host:
  // a host that just got its apt-get update is checked at the next tick)
  for (const host of await hosts.find({ capabilities: 'docker' }).toArray()) {
    const id = host._id.toHexString();
    if (!isOnline(id) || hasRunningJob(id)) continue;
    const checked = host.dockerUpdates?.checkedAt ?? 0;
    const lastAuto = host.lastDockerAutoCheckAt?.getTime() ?? 0;
    if (checked > threshold || lastAuto > threshold) continue;
    log.info({ host: host.name }, 'scheduled docker image check');
    await hosts.updateOne({ _id: host._id }, { $set: { lastDockerAutoCheckAt: new Date() } });
    await createJob(host, 'docker_check', [], 'schedule');
  }
}

// Timer of the waves: the next check slot or wave, armed again after each one and when the setting changes. The tick
// of the scheduler stays the safety net (10 minutes late at most).
let waveTimer: NodeJS.Timeout | undefined;
let waveLog: FastifyBaseLogger | undefined;
const MAX_TIMER_MS = 6 * 3600 * 1000;

export async function armWaves() {
  clearTimeout(waveTimer);
  const log = waveLog;
  if (!log) return;
  const { publication } = await loadAgentSettings();
  const next = nextEvent(publication, Date.now());
  if (next === null) return;
  waveTimer = setTimeout(() => {
    (async () => {
      const published = await promoteAll(Date.now(), publication);
      if (published) log.info({ hosts: published }, 'update wave published');
      await runWaveChecks(log, undefined, publication);
    })()
      .catch((err) => log.error({ err }, 'update wave failed'))
      .finally(() => void armWaves().catch((err) => log.error({ err }, 'update wave timer failed')));
  }, Math.min(Math.max(next - Date.now(), 0) + 1000, MAX_TIMER_MS));
}

export function startScheduler(log: FastifyBaseLogger) {
  const run = () => tick(log).catch((err) => log.error({ err }, 'scheduler failed'));
  const first = setTimeout(run, 60_000);
  const timer = setInterval(run, 10 * 60_000);
  waveLog = log;
  // what a wave passed while the hub was stopped published at once, nothing earlier
  loadAgentSettings()
    .then(({ publication }) => promoteAll(Date.now(), publication))
    .then(() => armWaves())
    .catch((err) => log.error({ err }, 'update waves failed to start'));
  return () => {
    clearTimeout(first);
    clearInterval(timer);
    clearTimeout(waveTimer);
    waveLog = undefined;
  };
}
