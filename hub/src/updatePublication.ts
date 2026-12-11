import type { ObjectId } from 'mongodb';
import { hosts } from './db.js';
import { publish } from './events.js';
import { hostDto, summarize } from './hostDto.js';
import type { HostDoc } from './types.js';
import { CONTINUOUS, cutoff, promoteApt, promoteDocker, publishedApt, publishedDocker, type UpdatePublication } from './updateWaves.js';

// Publication of the updates in the database (homelab#450; the rules: updateWaves.ts).

// The setting, as last read from the agent settings (loadAgentSettings keeps it here): read synchronously by hostDto, for
// display only (what publishes is given the setting read from the database).
let current: UpdatePublication = CONTINUOUS;

export function rememberPublication(p: UpdatePublication) {
  current = p;
}

export function publicationSetting() {
  return current;
}

// Publishes what is due on a host: the pending items first seen at or before its cut-off. Written only if the raw
// report is still the one read (a newer report publishes again after its own write). Returns true when it changed.
export async function promoteHost(hostId: ObjectId, now: number, p: UpdatePublication): Promise<boolean> {
  const h = await hosts.findOne(
    { _id: hostId },
    { projection: { aptRaw: 1, aptPending: 1, dockerUpdatesRaw: 1, dockerPending: 1, updatesReleasedAt: 1 } },
  );
  if (!h) return false;
  const cut = cutoff(p, now, h.updatesReleasedAt);
  let changed = false;
  if (h.aptRaw && h.aptPending?.length) {
    const left = promoteApt(h.aptRaw, h.aptPending, cut);
    if (left.length !== h.aptPending.length) {
      const apt = publishedApt(h.aptRaw, left);
      const res = await hosts.updateOne(
        { _id: hostId, 'aptRaw.checkedAt': h.aptRaw.checkedAt },
        { $set: { apt, aptPending: left, aptSummary: summarize(apt) } },
      );
      changed ||= res.modifiedCount > 0;
    }
  }
  if (h.dockerUpdatesRaw && h.dockerPending?.length) {
    const left = promoteDocker(h.dockerPending, cut);
    if (left.length !== h.dockerPending.length) {
      const res = await hosts.updateOne(
        { _id: hostId, 'dockerUpdatesRaw.checkedAt': h.dockerUpdatesRaw.checkedAt },
        { $set: { dockerUpdates: publishedDocker(h.dockerUpdatesRaw, left), dockerPending: left } },
      );
      changed ||= res.modifiedCount > 0;
    }
  }
  return changed;
}

// Every host with something waiting (a wave, a change of the setting, the start of the hub): the changed ones are sent
// to the web, the alerts and Home Assistant.
export async function promoteAll(now: number, p: UpdatePublication) {
  const waiting = await hosts
    .find({ $or: [{ 'aptPending.0': { $exists: true } }, { 'dockerPending.0': { $exists: true } }] }, { projection: { _id: 1 } })
    .toArray();
  let count = 0;
  for (const { _id } of waiting) {
    if (!(await promoteHost(_id, now, p))) continue;
    count++;
    const h = await hosts.findOne({ _id });
    if (h) publish('host', hostDto(h));
  }
  return count;
}

// The end of a manual check (UI or Home Assistant): what the host reported until then is published.
export async function releaseHost(hostId: ObjectId, at: number, p: UpdatePublication) {
  await hosts.updateOne({ _id: hostId }, { $max: { updatesReleasedAt: new Date(at) } });
  return promoteHost(hostId, at, p);
}

// Pending items of a host, for the web (the detail of the host only: never in the counters, alerts or Home Assistant).
export function pendingDto(h: Pick<HostDoc, 'aptRaw' | 'aptPending' | 'dockerPending'>) {
  const raw = new Map((h.aptRaw?.upgradable ?? []).map((p) => [p.name, p]));
  return {
    apt: (h.aptPending ?? []).flatMap((p) => {
      const pkg = raw.get(p.name);
      return pkg ? [{ name: p.name, current: pkg.current, candidate: pkg.candidate, seenAt: p.seenAt }] : [];
    }),
    docker: (h.dockerPending ?? []).map((p) => ({ ref: p.ref, seenAt: p.seenAt })),
  };
}
