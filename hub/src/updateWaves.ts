import type { AptReport, DockerReport, DockerUpdates, Package } from './types.js';

// Publication of the updates (homelab#450): as they come (continuous), or in 1 to 3 waves a day. In waves, the hub receives
// everything but a novelty waits for the next wave: the documents keep the published state in apt / dockerUpdates (what
// every reader uses: monitoring, alerts, counters, Home Assistant, web) and the raw reports with what waits beside them.
// A novelty is published at once when it is an APT security fix, when the mode is continuous, or when it was first seen
// before the cut-off: the last wave passed (a pure function of the settings and the clock, nothing stored: a restart of the
// hub neither loses nor anticipates anything), or the end of the last manual check of the host.

export type UpdatePublication = { mode: 'continuous' } | { mode: 'waves'; times: string[] };

export const CONTINUOUS: UpdatePublication = { mode: 'continuous' };
export const MAX_WAVES = 3;
// the checks of the hosts run this long before each wave
export const WAVE_LEAD_MS = 30 * 60_000;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

// Valid list of wave times: 1 to 3 distinct HH:MM, returned sorted. null: invalid.
export function cleanTimes(times: unknown): string[] | null {
  if (!Array.isArray(times) || !times.length || times.length > MAX_WAVES) return null;
  if (!times.every((t) => typeof t === 'string' && TIME_RE.test(t))) return null;
  const sorted = [...new Set(times as string[])].sort();
  return sorted.length === times.length ? sorted : null;
}

export function cleanPublication(p: unknown): UpdatePublication | null {
  const x = p as UpdatePublication | undefined;
  if (x?.mode === 'continuous') return CONTINUOUS;
  if (x?.mode === 'waves') {
    const times = cleanTimes(x.times);
    return times ? { mode: 'waves', times } : null;
  }
  return null;
}

// Instants of the waves of the day of `day` and the days around it, in the time zone of the hub (TZ of the process).
function wavesAround(times: string[], now: number): number[] {
  const d = new Date(now);
  const out: number[] = [];
  for (const offset of [-1, 0, 1]) {
    for (const t of times) {
      const [h, m] = t.split(':').map(Number);
      out.push(new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset, h, m).getTime());
    }
  }
  return out.sort((a, b) => a - b);
}

// Last wave at or before now (ms); continuous: +Infinity (everything is published).
export function lastWave(p: UpdatePublication, now: number): number {
  if (p.mode === 'continuous') return Infinity;
  return Math.max(...wavesAround(p.times, now).filter((w) => w <= now));
}

// Next wave after now (ms); null when continuous.
export function nextWave(p: UpdatePublication, now: number): number | null {
  if (p.mode === 'continuous') return null;
  return wavesAround(p.times, now).find((w) => w > now) ?? null;
}

// Last check slot (a wave minus the lead) at or before now; 0 when continuous.
export function lastCheckSlot(p: UpdatePublication, now: number): number {
  if (p.mode === 'continuous') return 0;
  return Math.max(...wavesAround(p.times, now).map((w) => w - WAVE_LEAD_MS).filter((s) => s <= now));
}

// Next instant the waves need the hub: a check slot or a wave. null when continuous.
export function nextEvent(p: UpdatePublication, now: number): number | null {
  if (p.mode === 'continuous') return null;
  return wavesAround(p.times, now).flatMap((w) => [w - WAVE_LEAD_MS, w]).filter((t) => t > now).sort((a, b) => a - b)[0] ?? null;
}

// Cut-off of a host: what was first seen at or before it is published.
export function cutoff(p: UpdatePublication, now: number, releasedAt?: Date | number | null) {
  const released = releasedAt ? new Date(releasedAt).getTime() : 0;
  return Math.max(lastWave(p, now), released);
}

// --- APT ----------------------------------------------------------------------------------------------------------------

// A package waiting for the wave, by name: first seen at seenAt, kept as long as it stays upgradable (even with another candidate).
export interface PendingPackage {
  name: string;
  seenAt: number;
}

export interface AptState {
  // the last report as the agent sent it
  aptRaw: AptReport;
  aptPending: PendingPackage[];
  // what is published: the raw report without the pending packages
  apt: AptReport;
}

// The published report: the raw one without the packages that wait.
export function publishedApt(raw: AptReport, pending: PendingPackage[]): AptReport {
  if (!pending.length) return raw;
  const waiting = new Set(pending.map((p) => p.name));
  const keptBack = raw.keptBack?.filter((n) => !waiting.has(n));
  return {
    ...raw,
    upgradable: raw.upgradable.filter((p) => !waiting.has(p.name)),
    ...(keptBack ? { keptBack } : {}),
    // what a full upgrade removes only matters for the packages kept back that are shown
    ...(raw.fullUpgradeRemoves && keptBack ? { fullUpgradeRemoves: keptBack.length ? raw.fullUpgradeRemoves : [] } : {}),
  };
}

const releasedPackage = (p: Package | undefined, seenAt: number, cut: number) => !p || p.security || seenAt <= cut;

// Pending packages still waiting at the cut-off (an upgradable one that turned security is published, a gone one dropped).
export function promoteApt(raw: AptReport, pending: PendingPackage[], cut: number): PendingPackage[] {
  const byName = new Map(raw.upgradable.map((p) => [p.name, p]));
  return pending.filter((p) => byName.has(p.name) && !releasedPackage(byName.get(p.name), p.seenAt, cut));
}

// A new report: a package already shown stays shown, a waiting one keeps its first sighting, a new one waits (unless
// security, or the cut-off is past it). prev: the stored state (an older hub stored only apt: everything in it is shown).
export function ingestApt(
  prev: { apt?: AptReport; aptRaw?: AptReport; aptPending?: PendingPackage[] },
  report: AptReport,
  now: number,
  cut: number,
): AptState {
  const before = prev.aptRaw ?? prev.apt;
  const waiting = new Map((prev.aptRaw ? prev.aptPending ?? [] : []).map((p) => [p.name, p.seenAt]));
  const known = new Set((before?.upgradable ?? []).map((p) => p.name));
  const pending: PendingPackage[] = [];
  for (const p of report.upgradable) {
    const seenAt = waiting.get(p.name) ?? (known.has(p.name) ? null : now);
    // null: shown before this report
    if (seenAt !== null && !releasedPackage(p, seenAt, cut)) pending.push({ name: p.name, seenAt });
  }
  return { aptRaw: report, aptPending: pending, apt: publishedApt(report, pending) };
}

// --- Docker -------------------------------------------------------------------------------------------------------------

// A registry digest waiting for the wave, by image reference; shown: the registry digest published meanwhile.
export interface PendingImage {
  ref: string;
  digest: string;
  seenAt: number;
  shown?: string;
}

export interface DockerState {
  dockerUpdatesRaw: DockerUpdates;
  dockerPending: PendingImage[];
  dockerUpdates: DockerUpdates;
}

// Digests the host has for an image reference (docker.ts serviceUpdate: one image can have several).
export function localDigests(report: DockerReport | undefined, ref: string): string[] {
  const img = report?.images.find((i) => i.ref === ref);
  return img?.digests?.length ? img.digests : img?.digest ? [img.digest] : [];
}

export function publishedDocker(raw: DockerUpdates, pending: PendingImage[]): DockerUpdates {
  if (!pending.length) return raw;
  const byRef = new Map(pending.map((p) => [p.ref, p]));
  return {
    ...raw,
    images: raw.images.map((i) => {
      const p = byRef.get(i.ref);
      return p ? { ref: i.ref, ...(p.shown ? { digest: p.shown } : {}) } : i;
    }),
  };
}

export function promoteDocker(pending: PendingImage[], cut: number): PendingImage[] {
  return pending.filter((p) => p.seenAt > cut);
}

// A new registry check. An image waits only when its new digest makes an update where the published state showed none
// (an update already shown takes the newer digest at once; a first check is shown as is). A failed or local check of a
// waiting image leaves it waiting; a digest the host already has ends the wait.
export function ingestDockerUpdates(
  prev: { dockerUpdates?: DockerUpdates; dockerUpdatesRaw?: DockerUpdates; dockerPending?: PendingImage[]; docker?: DockerReport },
  raw: DockerUpdates,
  now: number,
  cut: number,
): DockerState {
  const waiting = new Map((prev.dockerUpdatesRaw ? prev.dockerPending ?? [] : []).map((p) => [p.ref, p]));
  const shownBefore = new Map((prev.dockerUpdates?.images ?? []).map((i) => [i.ref, i.digest]));
  const pending: PendingImage[] = [];
  for (const img of raw.images) {
    const wait = waiting.get(img.ref);
    const local = localDigests(prev.docker, img.ref);
    if (!img.digest || img.error || img.local) {
      if (wait) pending.push(wait);
      continue;
    }
    if (local.includes(img.digest)) continue;
    if (wait) {
      pending.push({ ...wait, digest: img.digest });
      continue;
    }
    const shown = shownBefore.get(img.ref);
    // nothing shown yet, or an update already shown
    if (!shown || !local.includes(shown)) continue;
    pending.push({ ref: img.ref, digest: img.digest, seenAt: now, shown });
  }
  const left = promoteDocker(pending, cut);
  return { dockerUpdatesRaw: raw, dockerPending: left, dockerUpdates: publishedDocker(raw, left) };
}

// A new local report: an image pulled up to the digest that waited is no longer waiting.
export function settleDockerPending(pending: PendingImage[], report: DockerReport): PendingImage[] {
  return pending.filter((p) => !localDigests(report, p.ref).includes(p.digest));
}

// --- what an upgrade installs besides ---------------------------------------------------------------------------------

// Pending packages an APT job installs too: a full upgrade (no package list) takes every upgradable one.
export function pendingInstalledByApt(action: string, packages: string[], pending: PendingPackage[] = []): string[] {
  if (action === 'apt_full_upgrade' || (action === 'apt_upgrade' && !packages.length)) return pending.map((p) => p.name).sort();
  return [];
}

// Pending images a Docker update pulls too: those of the stack (or of the service) the job updates.
export function pendingPulledByDocker(
  report: DockerReport | undefined,
  pending: PendingImage[] = [],
  stack: string,
  service?: string,
): string[] {
  const st = report?.stacks.find((s) => s.name === stack);
  if (!st) return [];
  const refs = new Set(st.services.filter((s) => !service || s.name === service).map((s) => s.image));
  return pending.filter((p) => refs.has(p.ref)).map((p) => p.ref).sort();
}
