import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import Fastify from 'fastify';
import { Db, MongoClient, ObjectId } from 'mongodb';
import { purgeOrphanJobs } from '../src/backupJobs.js';
import { connectDb } from '../src/db.js';
import { registerHostRoutes } from '../src/routes/hosts.js';

// In-memory stand-in for MongoDB: only the filters and updates the code under test uses (homelab#380).
type Doc = Record<string, any>;
const store = new Map<string, Doc[]>();
const docs = (name: string) => store.get(name) ?? store.set(name, []).get(name)!;
const get = (d: Doc, path: string) => path.split('.').reduce<any>((v, k) => v?.[k], d);
const matches = (d: Doc, filter: Doc = {}): boolean =>
  Object.entries(filter).every(([k, want]) => {
    if (k === '$or') return (want as Doc[]).some((f) => matches(d, f));
    const v = get(d, k);
    if (want && typeof want === 'object' && !(want instanceof ObjectId)) {
      if ('$exists' in want) return (v !== undefined) === want.$exists;
      if ('$in' in want) return want.$in.map(String).includes(String(v));
      if ('$nin' in want) return !want.$nin.map(String).includes(String(v));
      return true;
    }
    return String(v) === String(want);
  });
const remove = (name: string, f: Doc) => {
  const keep = docs(name).filter((d) => !matches(d, f));
  const deletedCount = docs(name).length - keep.length;
  store.set(name, keep);
  return { deletedCount };
};
const collection = (name: string) => ({
  createIndex: async () => '',
  find: (f?: Doc) => ({ toArray: async () => docs(name).filter((d) => matches(d, f)) }),
  findOne: async (f?: Doc) => docs(name).find((d) => matches(d, f)) ?? null,
  distinct: async (key: string) => docs(name).map((d) => get(d, key)),
  countDocuments: async (f?: Doc) => docs(name).filter((d) => matches(d, f)).length,
  findOneAndDelete: async (f: Doc) => {
    const found = docs(name).find((d) => matches(d, f)) ?? null;
    if (found) remove(name, { _id: found._id });
    return found;
  },
  updateMany: async (f: Doc, u: Doc) => {
    const found = docs(name).filter((d) => matches(d, f));
    for (const d of found) {
      for (const [k, v] of Object.entries(u.$set ?? {})) {
        const path = k.split('.');
        const last = path.pop()!;
        path.reduce((o, p) => o[p], d)[last] = v;
      }
      for (const k of Object.keys(u.$unset ?? {})) delete d[k];
    }
    return { modifiedCount: found.length };
  },
  deleteMany: async (f: Doc) => remove(name, f),
});

mock.method(MongoClient.prototype, 'connect', async function (this: MongoClient) { return this; });
mock.method(MongoClient.prototype, 'db', () => ({ collection, command: async () => ({}) }) as unknown as Db);
await connectDb();

beforeEach(() => store.clear());

const app = Fastify();
registerHostRoutes(app);

const hostId = new ObjectId();
const other = new ObjectId();

function seed() {
  docs('hosts').push({ _id: hostId, name: 'pve5', pbsCredential: { tokenId: 'host-pve5@pbs!backup' } }, { _id: other, name: 'web' });
  docs('backupJobs').push({ _id: new ObjectId(), hostId, name: 'etc' }, { _id: new ObjectId(), hostId: other, name: 'data' });
  docs('backups').push({ _id: 'ds0/Hosts/host/pve5', hostId, offsite: { enabled: true } });
}

test('delete: the host goes with its jobs, its groups are kept as archives, a token not revoked is said', async () => {
  seed();
  // main PBS not linked to an agent: the token cannot be revoked
  const res = await app.inject({ method: 'DELETE', url: `/api/hosts/${hostId.toHexString()}` });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().tokenNotRevoked, 'host-pve5@pbs!backup');
  assert.deepEqual(docs('hosts').map((h) => h.name), ['web']);
  assert.deepEqual(docs('backupJobs').map((j) => j.name), ['data']);
  const [group] = docs('backups');
  assert.equal(group.hostId, null);
  assert.equal(group.archived.host, 'pve5');
  assert.equal(group.offsite.enabled, true);
});

test('delete: the copy of the archives can be stopped', async () => {
  seed();
  await app.inject({ method: 'DELETE', url: `/api/hosts/${hostId.toHexString()}?stopOffsite=true` });
  assert.equal(docs('backups')[0].offsite.enabled, false);
});

test('startup: the jobs of hosts already deleted are removed', async () => {
  seed();
  docs('backupJobs').push({ _id: new ObjectId(), hostId: new ObjectId(), name: 'orphan' });
  await purgeOrphanJobs();
  assert.deepEqual(docs('backupJobs').map((j) => j.name), ['etc', 'data']);
});
