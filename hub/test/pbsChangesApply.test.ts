import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { Db, MongoClient, ObjectId } from 'mongodb';
import { connectDb } from '../src/db.js';
import { applyChanges, changesView, pendingCount, resolveServerChange } from '../src/pbsChanges.js';

// In-memory stand-in for MongoDB: only the filters and updates the code under test uses (#378).
type Doc = Record<string, any>;
const store = new Map<string, Doc[]>();
const docs = (name: string) => store.get(name) ?? store.set(name, []).get(name)!;
const get = (d: Doc, path: string) => path.split('.').reduce<any>((v, k) => v?.[k], d);
const same = (a: unknown, b: unknown) => String(a) === String(b);
const matches = (d: Doc, filter: Doc = {}) =>
  Object.entries(filter).every(([k, want]) => {
    const v = get(d, k);
    if (want && typeof want === 'object' && !(want instanceof ObjectId)) {
      if ('$exists' in want) return (v !== undefined) === want.$exists;
      if ('$in' in want) return want.$in.some((x: unknown) => same(x, v));
      if ('$ne' in want) return v !== want.$ne;
      return true;
    }
    return same(v, want);
  });
const update = (d: Doc, u: Doc) => {
  Object.assign(d, u.$set);
  for (const k of Object.keys(u.$unset ?? {})) delete d[k];
};
const cursor = (list: Doc[]) => ({ toArray: async () => list, sort: () => cursor(list) });
const collection = (name: string) => ({
  createIndex: async () => '',
  find: (f?: Doc) => cursor(docs(name).filter((d) => matches(d, f))),
  findOne: async (f?: Doc) => docs(name).find((d) => matches(d, f)) ?? null,
  updateOne: async (f: Doc, u: Doc) => {
    const d = docs(name).find((x) => matches(x, f));
    if (d) update(d, u);
    return { modifiedCount: d ? 1 : 0 };
  },
  updateMany: async (f: Doc, u: Doc) => {
    const found = docs(name).filter((x) => matches(x, f));
    if (!Array.isArray(u)) for (const d of found) update(d, u);
    return { modifiedCount: found.length };
  },
  deleteOne: async (f: Doc) => {
    const i = docs(name).findIndex((d) => matches(d, f));
    if (i >= 0) docs(name).splice(i, 1);
    return { deletedCount: i >= 0 ? 1 : 0 };
  },
  deleteMany: async (f: Doc) => {
    const keep = docs(name).filter((d) => !matches(d, f));
    const deletedCount = docs(name).length - keep.length;
    store.set(name, keep);
    return { deletedCount };
  },
});

mock.method(MongoClient.prototype, 'connect', async function (this: MongoClient) { return this; });
mock.method(MongoClient.prototype, 'db', () => ({ collection, command: async () => ({}) }) as unknown as Db);
await connectDb();

beforeEach(() => store.clear());

const hostId = new ObjectId();
const group = (storeName: string, backupId: string, extra: Doc = {}) => ({
  _id: `${storeName}/Hosts/host/${backupId}`,
  store: storeName,
  ns: 'Hosts',
  type: 'host',
  backupId,
  hostId: null,
  lastBackup: 0,
  count: 1,
  ...extra,
});
const settingsDoc = () => docs('settings').find((d) => d._id === 'pbs')!;
const connected = { _id: 'pbs', url: 'https://pbs:8007', fingerprint: 'BB', tokenId: 'homelab@pbs!hub', stores: ['ds0'] };

test('apply: a moved group hands over its settings and statistics, the chosen gone ones are forgotten', async () => {
  docs('settings').push({ ...connected, tokenSecret: 'secret', pollError: null });
  docs('backups').push(
    group('ds3', 'web', { gone: true, hostId, staleHours: 48 }),
    group('ds0', 'web'),
    group('ds3', 'db', { gone: true }),
    group('ds3', 'kept', { gone: true }),
  );
  docs('backupStats').push({ _id: 'task', groupId: 'ds3/Hosts/host/web' });
  const report = await applyChanges({ move: ['ds3/Hosts/host/web'], forget: ['ds3/Hosts/host/db'] });
  assert.deepEqual(report, { moved: 1, forgotten: 1, kept: 0, jobs: 0, errors: [] });
  assert.deepEqual(docs('backups').map((b) => b._id).sort(), ['ds0/Hosts/host/web', 'ds3/Hosts/host/kept']);
  const moved = docs('backups').find((b) => b._id === 'ds0/Hosts/host/web')!;
  assert.equal(moved.hostId, hostId);
  assert.equal(moved.staleHours, 48);
  assert.equal(docs('backupStats')[0].groupId, 'ds0/Hosts/host/web');
});

test('apply: a gone group that is kept is not asked again', async () => {
  docs('settings').push({ ...connected, tokenSecret: 'secret', pollError: null });
  docs('backups').push(group('ds3', 'old', { gone: true }), group('ds0', 'web'));
  assert.equal(pendingCount(await changesView()), 1);
  const report = await applyChanges({ keep: ['ds3/Hosts/host/old', 'ds0/Hosts/host/web'] });
  assert.equal(report.kept, 1); // only a gone one
  const view = await changesView();
  assert.equal(pendingCount(view), 0);
  assert.deepEqual(view.removedStores, []);
  assert.equal(docs('backups').length, 2);
});

const agent = (id: ObjectId) => ({ hostId: id.toHexString(), mode: 'native' });
const pending = () => ({ at: new Date(), from: { agent: agent(new ObjectId()), url: 'https://old:8007', fingerprint: 'AA', tokenId: 'homelab@pbs!hub' } });

test('new server: kept pending while a token cannot be created, nothing revoked', async () => {
  // the agent of the new PBS is not connected
  const pbsHost = new ObjectId();
  docs('settings').push({ ...connected, agent: agent(pbsHost), serverChange: pending() });
  docs('hosts').push(
    { _id: pbsHost, name: 'pbs', capabilities: ['pbs'] },
    { _id: hostId, name: 'srv', pbsCredential: { tokenId: 'homelab@pbs!srv', tokenSecret: 'old', updatedAt: new Date() } },
  );
  const report = await resolveServerChange(false);
  assert.equal(report.pending, true);
  assert.deepEqual([report.hosts, report.revoked], [[], []]);
  assert.equal(report.errors.length, 1);
  assert.ok(settingsDoc().serverChange);
  assert.equal(settingsDoc().aclStores, undefined);
});

test('new server: closed once every token is there, an old server that does not answer is only reported', async () => {
  docs('settings').push({ ...connected, agent: agent(new ObjectId()), serverChange: pending() });
  const report = await resolveServerChange(false);
  assert.equal(report.pending, false);
  assert.match(report.errors.join(), /non révoqué/);
  assert.equal(settingsDoc().serverChange, undefined);
  assert.deepEqual(settingsDoc().aclStores, ['ds0']);
});
