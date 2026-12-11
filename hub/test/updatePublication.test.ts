import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
process.env.TZ = 'Europe/Paris';
import { Db, MongoClient, ObjectId } from 'mongodb';
import { connectDb, hosts } from '../src/db.js';
import { subscribe } from '../src/events.js';
import type { AptReport, Package } from '../src/types.js';
import { promoteAll, promoteHost, releaseHost } from '../src/updatePublication.js';
import { ingestApt, type UpdatePublication } from '../src/updateWaves.js';

// In-memory stand-in for MongoDB: only the filters and updates the publication uses (homelab#450).
type Doc = Record<string, any>;
const store = new Map<string, Doc[]>();
const docs = (name: string) => store.get(name) ?? store.set(name, []).get(name)!;
const get = (d: Doc, path: string) => path.split('.').reduce<any>((v, k) => v?.[k], d);
const matches = (d: Doc, filter: Doc = {}): boolean =>
  Object.entries(filter).every(([k, want]) => {
    if (k === '$or') return (want as Doc[]).some((f) => matches(d, f));
    const v = get(d, k);
    if (want && typeof want === 'object' && !(want instanceof ObjectId) && '$exists' in want) return (v !== undefined) === want.$exists;
    return String(v) === String(want);
  });
const collection = (name: string) => ({
  createIndex: async () => '',
  find: (f?: Doc) => ({ toArray: async () => docs(name).filter((d) => matches(d, f)) }),
  findOne: async (f?: Doc) => docs(name).find((d) => matches(d, f)) ?? null,
  // used by connectDb only
  updateMany: async () => ({ modifiedCount: 0 }),
  deleteMany: async () => ({ deletedCount: 0 }),
  updateOne: async (f: Doc, u: Doc) => {
    const d = docs(name).find((x) => matches(x, f));
    if (!d) return { modifiedCount: 0 };
    Object.assign(d, u.$set ?? {});
    for (const [k, v] of Object.entries(u.$max ?? {})) if (!d[k] || (v as Date) > d[k]) d[k] = v;
    return { modifiedCount: 1 };
  },
});

mock.method(MongoClient.prototype, 'connect', async function (this: MongoClient) { return this; });
mock.method(MongoClient.prototype, 'db', () => ({ collection, command: async () => ({}) }) as unknown as Db);
await connectDb();

beforeEach(() => store.clear());

const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).getTime();
const waves: UpdatePublication = { mode: 'waves', times: ['11:00', '17:00'] };
const pkg = (name: string): Package => ({ name, current: '1', candidate: '2', repo: 'stable', security: false });
const report = (names: string[]): AptReport => ({ checkedAt: 1, listsUpdatedAt: 1, upgradable: names.map(pkg), held: [], rebootRequired: false, rebootPkgs: [] });

// A host whose report arrived at 12:00, after the wave of 11:00: curl waits for 17:00.
function seed() {
  const _id = new ObjectId();
  const state = ingestApt({}, report(['curl']), at(10, 12), at(10, 11));
  docs('hosts').push({ _id, name: 'web', createdAt: new Date(), ...state });
  return _id;
}
const shown = (id: ObjectId) => docs('hosts').find((h) => h._id.equals(id))!.apt.upgradable.map((p: Package) => p.name);

test('a restart before the wave publishes nothing, one after it publishes what waited', async () => {
  const id = seed();
  assert.equal(await promoteAll(at(10, 16, 59), waves), 0);
  assert.deepEqual(shown(id), []);
  const events: string[] = [];
  const off = subscribe((e) => events.push(e));
  assert.equal(await promoteAll(at(10, 17, 5), waves), 1);
  off();
  assert.deepEqual(shown(id), ['curl']);
  assert.deepEqual(docs('hosts')[0].aptPending, []);
  assert.equal(docs('hosts')[0].aptSummary.upgradable, 1);
  // web, alerts and Home Assistant are told
  assert.ok(events.includes('host'));
});

test('back to continuous: everything is published at once', async () => {
  const id = seed();
  await promoteAll(at(10, 13), { mode: 'continuous' });
  assert.deepEqual(shown(id), ['curl']);
});

test('the end of a manual check publishes what the host reported until then', async () => {
  const id = seed();
  assert.equal(await releaseHost(id, at(10, 12, 1), waves), true);
  assert.deepEqual(shown(id), ['curl']);
  assert.equal(docs('hosts')[0].updatesReleasedAt.getTime(), at(10, 12, 1));
});

test('a newer report written meanwhile is not overwritten', async () => {
  const id = seed();
  // the read sees the previous raw report: the conditional write must not replace the newer one
  const stale = structuredClone(docs('hosts')[0]);
  stale.aptRaw.checkedAt = 0;
  const spy = mock.method(hosts, 'findOne', async () => stale);
  assert.equal(await promoteHost(id, at(10, 17, 5), waves), false);
  spy.mock.restore();
  assert.deepEqual(shown(id), []);
});
