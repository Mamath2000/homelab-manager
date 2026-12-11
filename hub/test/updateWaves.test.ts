import assert from 'node:assert/strict';
import { test } from 'node:test';
// the waves are wall-clock times of the hub (TZ of the container)
process.env.TZ = 'Europe/Paris';
import type { AptReport, DockerReport, DockerUpdates, Package } from '../src/types.js';
import {
  CONTINUOUS,
  WAVE_LEAD_MS,
  cleanPublication,
  cleanTimes,
  cutoff,
  ingestApt,
  ingestDockerUpdates,
  lastCheckSlot,
  lastWave,
  nextEvent,
  nextWave,
  pendingInstalledByApt,
  pendingPulledByDocker,
  promoteApt,
  promoteDocker,
  publishedApt,
  publishedDocker,
  settleDockerPending,
  type UpdatePublication,
} from '../src/updateWaves.js';

const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).getTime();
const waves = (...times: string[]): UpdatePublication => ({ mode: 'waves', times });

// --- settings -----------------------------------------------------------------------------------------------------------

test('wave times: 1 to 3 distinct HH:MM, sorted', () => {
  assert.deepEqual(cleanTimes(['17:00', '11:00']), ['11:00', '17:00']);
  assert.equal(cleanTimes([]), null);
  assert.equal(cleanTimes(['08:00', '13:00', '18:00', '20:00']), null);
  assert.equal(cleanTimes(['11:00', '11:00']), null);
  assert.equal(cleanTimes(['24:00']), null);
  assert.equal(cleanTimes(['9:00']), null);
  assert.deepEqual(cleanPublication({ mode: 'continuous', times: ['11:00'] }), CONTINUOUS);
  assert.deepEqual(cleanPublication({ mode: 'waves', times: ['18:00', '08:00'] }), waves('08:00', '18:00'));
  assert.equal(cleanPublication({ mode: 'waves' }), null);
  assert.equal(cleanPublication(undefined), null);
});

// --- schedule -----------------------------------------------------------------------------------------------------------

test('last and next wave, across midnight', () => {
  const p = waves('11:00', '17:00');
  assert.equal(lastWave(p, at(10, 12)), at(10, 11));
  assert.equal(lastWave(p, at(10, 11)), at(10, 11));
  assert.equal(lastWave(p, at(10, 9)), at(9, 17));
  assert.equal(nextWave(p, at(10, 12)), at(10, 17));
  assert.equal(nextWave(p, at(10, 18)), at(11, 11));
  assert.equal(lastWave(CONTINUOUS, at(10, 12)), Infinity);
  assert.equal(nextWave(CONTINUOUS, at(10, 12)), null);
});

test('check slots come 30 minutes before each wave', () => {
  const p = waves('08:00', '13:00', '18:00');
  assert.equal(WAVE_LEAD_MS, 30 * 60_000);
  assert.equal(lastCheckSlot(p, at(10, 12, 45)), at(10, 12, 30));
  assert.equal(lastCheckSlot(p, at(10, 12, 29)), at(10, 7, 30));
  assert.equal(lastCheckSlot(p, at(10, 7)), at(9, 17, 30));
  assert.equal(nextEvent(p, at(10, 12)), at(10, 12, 30));
  assert.equal(nextEvent(p, at(10, 12, 30)), at(10, 13));
  assert.equal(nextEvent(p, at(10, 19)), at(11, 7, 30));
  assert.equal(nextEvent(CONTINUOUS, at(10, 19)), null);
});

test('a wave keeps its wall-clock time over a change of time (DST)', () => {
  const p = waves('11:00');
  // 2027-03-28: Europe/Paris goes from UTC+1 to UTC+2
  assert.equal(new Date(nextWave(p, new Date(2027, 2, 27, 12).getTime())!).getHours(), 11);
  assert.equal(nextWave(p, new Date(2027, 2, 27, 12).getTime()), new Date(2027, 2, 28, 11).getTime());
});

test('the cut-off is the last wave, or the end of a later manual check', () => {
  const p = waves('11:00');
  assert.equal(cutoff(p, at(10, 12)), at(10, 11));
  assert.equal(cutoff(p, at(10, 12), new Date(at(10, 11, 45))), at(10, 11, 45));
  assert.equal(cutoff(p, at(10, 12), new Date(at(9, 9))), at(10, 11));
  assert.equal(cutoff(CONTINUOUS, at(10, 12)), Infinity);
});

// --- APT ----------------------------------------------------------------------------------------------------------------

const pkg = (name: string, security = false, candidate = '2'): Package => ({ name, current: '1', candidate, repo: security ? 'stable-security' : 'stable', security });
const report = (pkgs: Package[], extra: Partial<AptReport> = {}): AptReport => ({
  checkedAt: 1,
  listsUpdatedAt: 1,
  upgradable: pkgs,
  held: [],
  rebootRequired: false,
  rebootPkgs: [],
  ...extra,
});
const names = (r: AptReport) => r.upgradable.map((p) => p.name);

test('continuous: everything is published', () => {
  const s = ingestApt({}, report([pkg('curl'), pkg('vim')]), at(10, 12), Infinity);
  assert.deepEqual(names(s.apt), ['curl', 'vim']);
  assert.deepEqual(s.aptPending, []);
});

test('waves: a novelty waits, a security fix does not', () => {
  const now = at(10, 12);
  const s = ingestApt({}, report([pkg('openssl', true), pkg('curl')]), now, at(10, 11));
  assert.deepEqual(names(s.apt), ['openssl']);
  assert.deepEqual(s.aptPending, [{ name: 'curl', seenAt: now }]);
  assert.deepEqual(names(s.aptRaw), ['openssl', 'curl']);
});

test('a report of an older hub (apt only): what it shows stays shown', () => {
  const s = ingestApt({ apt: report([pkg('curl')]) }, report([pkg('curl'), pkg('vim')]), at(10, 12), at(10, 11));
  assert.deepEqual(names(s.apt), ['curl']);
  assert.deepEqual(s.aptPending.map((p) => p.name), ['vim']);
});

test('a waiting package keeps its first sighting, even with another candidate, and is published at the wave', () => {
  const first = ingestApt({}, report([pkg('curl')]), at(10, 12), at(10, 11));
  const again = ingestApt(first, report([pkg('curl', false, '3')]), at(10, 15), at(10, 11));
  assert.deepEqual(again.aptPending, [{ name: 'curl', seenAt: at(10, 12) }]);
  // the wave of 17:00 passed
  const later = ingestApt(again, report([pkg('curl', false, '3')]), at(10, 18), at(10, 17));
  assert.deepEqual(later.aptPending, []);
  assert.deepEqual(names(later.apt), ['curl']);
});

test('a package already shown stays shown when its candidate changes', () => {
  const shown = ingestApt({}, report([pkg('curl')]), at(10, 9), Infinity);
  const next = ingestApt(shown, report([pkg('curl', false, '3')]), at(10, 12), at(10, 11));
  assert.deepEqual(names(next.apt), ['curl']);
  assert.deepEqual(next.aptPending, []);
});

test('an installed package leaves at once, waiting or not; one coming back is new again', () => {
  const s = ingestApt({}, report([pkg('curl'), pkg('vim')]), at(10, 12), at(10, 11));
  const done = ingestApt(s, report([]), at(10, 13), at(10, 11));
  assert.deepEqual(done.aptPending, []);
  assert.deepEqual(names(done.apt), []);
  const back = ingestApt(done, report([pkg('vim')]), at(10, 14), at(10, 11));
  assert.deepEqual(back.aptPending, [{ name: 'vim', seenAt: at(10, 14) }]);
});

test('promotion: the due packages, a waiting one turned security, a gone one dropped', () => {
  const raw = report([pkg('curl'), pkg('vim', true), pkg('git')]);
  const pending = [{ name: 'curl', seenAt: at(10, 12) }, { name: 'vim', seenAt: at(10, 12) }, { name: 'git', seenAt: at(10, 18) }, { name: 'gone', seenAt: 0 }];
  assert.deepEqual(promoteApt(raw, pending, at(10, 17)), [{ name: 'git', seenAt: at(10, 18) }]);
  assert.deepEqual(promoteApt(raw, pending, at(10, 11)).map((p) => p.name), ['curl', 'git']);
  assert.deepEqual(promoteApt(raw, pending, Infinity), []);
});

test('the published report leaves out the packages kept back that wait', () => {
  const raw = report([pkg('curl'), pkg('linux-image-amd64')], { keptBack: ['linux-image-amd64'], fullUpgradeRemoves: ['old-kernel'] });
  const pub = publishedApt(raw, [{ name: 'linux-image-amd64', seenAt: 0 }]);
  assert.deepEqual(names(pub), ['curl']);
  assert.deepEqual(pub.keptBack, []);
  assert.deepEqual(pub.fullUpgradeRemoves, []);
  assert.equal(publishedApt(raw, []), raw);
});

// --- Docker -------------------------------------------------------------------------------------------------------------

const local = (images: Record<string, string>): DockerReport => ({
  checkedAt: 1,
  engine: '27',
  compose: '2',
  images: Object.entries(images).map(([ref, digest]) => ({ ref, digest })),
  stacks: [
    {
      name: 'web',
      status: 'running',
      services: [
        { name: 'app', image: 'nginx:latest', containers: [] },
        { name: 'db', image: 'postgres:16', containers: [] },
      ],
    },
  ],
} as unknown as DockerReport);
const check = (images: Record<string, string | { error: string }>): DockerUpdates => ({
  checkedAt: 2,
  images: Object.entries(images).map(([ref, d]) => (typeof d === 'string' ? { ref, digest: d } : { ref, error: d.error })),
});

test('Docker: a new registry digest waits when nothing was shown, and is published at the wave', () => {
  const docker = local({ 'nginx:latest': 'sha:a' });
  const before = { docker, dockerUpdates: check({ 'nginx:latest': 'sha:a' }) };
  const now = at(10, 12);
  const s = ingestDockerUpdates(before, check({ 'nginx:latest': 'sha:b' }), now, at(10, 11));
  assert.deepEqual(s.dockerPending, [{ ref: 'nginx:latest', digest: 'sha:b', seenAt: now, shown: 'sha:a' }]);
  // published: still the digest the host has, so up to date
  assert.equal(s.dockerUpdates.images[0].digest, 'sha:a');
  assert.deepEqual(promoteDocker(s.dockerPending, at(10, 17)), []);
  assert.equal(publishedDocker(s.dockerUpdatesRaw, []).images[0].digest, 'sha:b');
});

test('Docker: continuous, a first check or an update already shown are published at once', () => {
  const docker = local({ 'nginx:latest': 'sha:a' });
  assert.deepEqual(ingestDockerUpdates({ docker, dockerUpdates: check({ 'nginx:latest': 'sha:a' }) }, check({ 'nginx:latest': 'sha:b' }), at(10, 12), Infinity).dockerPending, []);
  assert.deepEqual(ingestDockerUpdates({ docker }, check({ 'nginx:latest': 'sha:b' }), at(10, 12), at(10, 11)).dockerPending, []);
  const shown = ingestDockerUpdates({ docker, dockerUpdates: check({ 'nginx:latest': 'sha:b' }) }, check({ 'nginx:latest': 'sha:c' }), at(10, 12), at(10, 11));
  assert.deepEqual(shown.dockerPending, []);
  assert.equal(shown.dockerUpdates.images[0].digest, 'sha:c');
});

test('Docker: a waiting image keeps its first sighting; a failed check leaves it waiting', () => {
  const docker = local({ 'nginx:latest': 'sha:a' });
  const first = ingestDockerUpdates({ docker, dockerUpdates: check({ 'nginx:latest': 'sha:a' }) }, check({ 'nginx:latest': 'sha:b' }), at(10, 12), at(10, 11));
  const newer = ingestDockerUpdates({ docker, ...first }, check({ 'nginx:latest': 'sha:c' }), at(10, 14), at(10, 11));
  assert.deepEqual(newer.dockerPending, [{ ref: 'nginx:latest', digest: 'sha:c', seenAt: at(10, 12), shown: 'sha:a' }]);
  const failed = ingestDockerUpdates({ docker, ...newer }, check({ 'nginx:latest': { error: 'timeout' } }), at(10, 15), at(10, 11));
  assert.equal(failed.dockerPending.length, 1);
  assert.deepEqual(failed.dockerUpdates.images[0], { ref: 'nginx:latest', digest: 'sha:a' });
});

test('Docker: pulled up to the waiting digest, the image no longer waits', () => {
  const pending = [{ ref: 'nginx:latest', digest: 'sha:b', seenAt: 1, shown: 'sha:a' }];
  assert.deepEqual(settleDockerPending(pending, local({ 'nginx:latest': 'sha:a' })), pending);
  assert.deepEqual(settleDockerPending(pending, local({ 'nginx:latest': 'sha:b' })), []);
  const docker = local({ 'nginx:latest': 'sha:b' });
  const s = ingestDockerUpdates({ docker, dockerUpdates: check({ 'nginx:latest': 'sha:a' }), dockerUpdatesRaw: check({ 'nginx:latest': 'sha:b' }), dockerPending: pending }, check({ 'nginx:latest': 'sha:b' }), at(10, 15), at(10, 11));
  assert.deepEqual(s.dockerPending, []);
});

// --- what an upgrade installs besides ---------------------------------------------------------------------------------

test('an upgrade of everything takes the waiting packages, a list of packages does not', () => {
  const pending = [{ name: 'vim', seenAt: 1 }, { name: 'curl', seenAt: 1 }];
  assert.deepEqual(pendingInstalledByApt('apt_upgrade', [], pending), ['curl', 'vim']);
  assert.deepEqual(pendingInstalledByApt('apt_full_upgrade', [], pending), ['curl', 'vim']);
  assert.deepEqual(pendingInstalledByApt('apt_upgrade', ['openssl'], pending), []);
  assert.deepEqual(pendingInstalledByApt('apt_update', [], pending), []);
});

test('a stack update pulls the waiting images of the stack (or of the service)', () => {
  const docker = local({});
  const pending = [{ ref: 'nginx:latest', digest: 'b', seenAt: 1 }, { ref: 'redis:7', digest: 'b', seenAt: 1 }];
  assert.deepEqual(pendingPulledByDocker(docker, pending, 'web'), ['nginx:latest']);
  assert.deepEqual(pendingPulledByDocker(docker, pending, 'web', 'db'), []);
  assert.deepEqual(pendingPulledByDocker(docker, pending, 'other'), []);
});
