import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { authorize } from '../src/profiles.js';
import { PbsBrowseError, cleanPath, shapeEntries, zipStream } from '../src/pbsBrowse.js';

test('shapeEntries: dirs first, filter, cut with the count kept', () => {
  const list = [
    { text: 'b.txt', type: 'f', size: 3, mtime: 10 },
    { text: 'Zdir', type: 'd' },
    { text: 'a.txt', type: 'f', size: 1 },
    { text: 'link', type: 'l' },
    { text: 'sock', type: 's' },
  ];
  const all = shapeEntries(list);
  assert.deepEqual(all.entries.map((e) => e.name), ['Zdir', 'a.txt', 'b.txt', 'link', 'sock']);
  assert.equal(all.entries[4].kind, 'other');
  assert.equal(all.entries[2].mtime, 10);
  const f = shapeEntries(list, 'TXT');
  assert.equal(f.matched, 2);
  assert.equal(f.total, 5);
  const cut = shapeEntries(list, '', 2);
  assert.equal(cut.entries.length, 2);
  assert.equal(cut.matched, 5);
});

test('shapeEntries: name from the base64 path when the text is missing', () => {
  const r = shapeEntries([{ filepath: Buffer.from('/root.pxar.didx/etc/hosts').toString('base64'), type: 'f' }]);
  assert.equal(r.entries[0].name, 'hosts');
});

test('cleanPath: absolute, normalized, no parent', () => {
  assert.equal(cleanPath('/'), '/');
  assert.equal(cleanPath('/etc//pve/'), '/etc/pve');
  assert.throws(() => cleanPath('etc'), PbsBrowseError);
  assert.throws(() => cleanPath('/etc/../root'), PbsBrowseError);
  assert.throws(() => cleanPath('/a\0b'), PbsBrowseError);
  assert.throws(() => cleanPath(42), PbsBrowseError);
});

test('zipStream: a valid archive that keeps names and contents', async () => {
  const big = Buffer.alloc(300_000, 'x');
  const files = [
    { name: 'etc/ssh/sshd_config', mtime: 1_700_000_000, open: async () => (async function* () { yield Buffer.from('Port 22\n'); yield Buffer.from('PermitRootLogin no\n'); })() },
    { name: 'root/é.bin', mtime: null, open: async () => (async function* () { yield big; })() },
    { name: 'empty', mtime: 0, open: async () => (async function* () {})() },
  ];
  const parts: Buffer[] = [];
  for await (const c of zipStream(files)) parts.push(c);
  const dir = mkdtempSync(join(tmpdir(), 'zip-'));
  writeFileSync(join(dir, 'a.zip'), Buffer.concat(parts));
  const py = "import sys,zipfile\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nd={i.filename:z.read(i) for i in z.infolist()}\nprint(sorted(d))\nassert d['etc/ssh/sshd_config']==b'Port 22\\nPermitRootLogin no\\n'\nassert len(d['root/é.bin'])==300000\nassert d['empty']==b''\n";
  const r = spawnSync('python3', ['-I', '-c', py, join(dir, 'a.zip')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});

test('profiles: the file explorer of a backup is for admins, reads included', () => {
  for (const [method, route] of [['POST', '/api/pbs-browse'], ['GET', '/api/pbs-browse/:id/list'], ['POST', '/api/pbs-browse/:id/download'], ['POST', '/api/pbs-browse/:id/check'], ['DELETE', '/api/pbs-browse/:id']]) {
    assert.equal(authorize('admin', method, route), true);
    assert.equal(authorize('operator', method, route), false, `operator ${method} ${route}`);
    assert.equal(authorize('viewer', method, route), false, `viewer ${method} ${route}`);
  }
});
