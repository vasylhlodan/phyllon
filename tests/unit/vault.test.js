import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Vault, VaultError } from '../../server/vault.js';
import { tmpDir } from './helpers.js';

async function vaultWith(files) {
  const dir = await tmpDir();
  const v = new Vault(dir);
  for (const [p, c] of Object.entries(files)) await v.write(p, c);
  return v;
}

test('lists notes from disk including subfolders, skipping dot folders', async () => {
  const v = await vaultWith({ 'A.md': 'hello #x', 'sub/B.md': 'b' });
  await fs.mkdir(path.join(v.root, '.phyllon'), { recursive: true });
  await fs.writeFile(path.join(v.root, '.phyllon', 'Hidden.md'), 'no');
  await fs.writeFile(path.join(v.root, 'notes.txt'), 'no');
  const list = await v.list();
  assert.deepEqual(list.map((n) => n.path).sort(), ['A.md', 'sub/B.md']);
  assert.deepEqual((await v.tags()).map((t) => t.tag), ['x']);
});

test('backlinks, outgoing links and unlinked mentions', async () => {
  const v = await vaultWith({
    'Alpha.md': 'Links to [[Beta]] and [[Missing]]',
    'Beta.md': 'Beta body',
    'Gamma.md': 'I talk about beta without linking',
  });
  const beta = await v.note('Beta.md');
  assert.deepEqual(beta.backlinks.map((b) => b.path), ['Alpha.md']);
  assert.deepEqual(beta.unlinked.map((b) => b.path), ['Gamma.md']);
  const alpha = await v.note('Alpha.md');
  assert.deepEqual(alpha.outgoing, [{ target: 'Beta', path: 'Beta.md' }, { target: 'Missing', path: null }]);
});

test('picks up files changed outside the app', async () => {
  const v = await vaultWith({ 'A.md': 'one' });
  await v.list();
  await new Promise((r) => setTimeout(r, 20));
  await fs.writeFile(path.join(v.root, 'A.md'), 'two [[B]]');
  await fs.writeFile(path.join(v.root, 'B.md'), 'new');
  const b = await v.note('B.md');
  assert.equal(b.backlinks.length, 1);
});

test('rename moves the file and rewrites links everywhere', async () => {
  const v = await vaultWith({
    'Old Name.md': 'self [[Old Name]]',
    'Other.md': 'see [[Old Name|it]] and [[old name#part]]',
  });
  const r = await v.rename('Old Name.md', 'New Name');
  assert.equal(r.path, 'New Name.md');
  assert.deepEqual(r.updated, ['Other.md']);
  assert.equal((await v.read('Other.md')).content, 'see [[New Name|it]] and [[New Name#part]]');
  assert.equal((await v.read('New Name.md')).content, 'self [[New Name]]');
  assert.equal(await v.exists('Old Name.md'), false);
});

test('rename refuses to overwrite', async () => {
  const v = await vaultWith({ 'A.md': 'a', 'B.md': 'b' });
  await assert.rejects(v.rename('A.md', 'B'), (e) => e.status === 409);
});

test('rejects paths outside the vault', async () => {
  const v = await vaultWith({});
  for (const bad of ['../x.md', '/etc/passwd', 'a/../../x.md', '.phyllon/runs.md', 'x.txt', '']) {
    assert.throws(() => v.abs(bad), VaultError, bad);
  }
});

test('create picks a free name and sanitizes titles', async () => {
  const v = await vaultWith({ 'Untitled.md': '' });
  const n = await v.create({});
  assert.equal(n.path, 'Untitled 2.md');
  const m = await v.create({ title: 'a/b: c?' });
  assert.equal(m.path, 'a-b c.md');
});

test('write with stale baseMtime is a conflict', async () => {
  const v = await vaultWith({ 'A.md': 'a' });
  const n = await v.read('A.md');
  await new Promise((r) => setTimeout(r, 20));
  await v.write('A.md', 'changed elsewhere');
  await assert.rejects(v.write('A.md', 'mine', { baseMtime: n.mtimeMs }), (e) => e.status === 409);
});

test('search ranks titles and filters by tag', async () => {
  const v = await vaultWith({
    'Garden plan.md': 'tomatoes #home/garden',
    'Work.md': 'the garden of ideas #work',
    'Other.md': 'nothing',
  });
  const r = await v.search('garden');
  assert.equal(r[0].path, 'Garden plan.md');
  assert.equal(r.length, 2);
  const t = await v.search('#home');
  assert.deepEqual(t.map((x) => x.path), ['Garden plan.md']);
});
