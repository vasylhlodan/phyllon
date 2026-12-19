import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Vault } from '../../server/vault.js';
import { createApp } from '../../server/app.js';
import { rewritePathLinks } from '../../server/markdown.js';
import { tmpDir } from './helpers.js';

async function vaultWith(files, opts) {
  const v = new Vault(await tmpDir(), opts);
  for (const [p, c] of Object.entries(files)) await v.write(p, c);
  return v;
}
const exists = (v, rel) => fs.access(path.join(v.root, rel)).then(() => true, () => false);

test('folders: lists empty folders too, creates with free names, rejects bad paths', async () => {
  const v = await vaultWith({ 'A/B/Note.md': 'x' });
  await fs.mkdir(path.join(v.root, 'Empty'));
  await fs.mkdir(path.join(v.root, '.phyllon'));
  assert.deepEqual(await v.folders(), ['A', 'A/B', 'Empty']);
  assert.deepEqual(await v.createFolder({ name: 'New folder' }), { path: 'New folder' });
  assert.deepEqual(await v.createFolder({ name: 'New folder' }), { path: 'New folder 2' });
  assert.deepEqual(await v.createFolder({ name: 'Sub', parent: 'A' }), { path: 'A/Sub' });
  assert.ok(await exists(v, 'A/Sub'));
  await assert.rejects(v.createFolder({ name: 'x', parent: '../..' }), /Invalid|outside/);
  await assert.rejects(v.createFolder({ name: '  ' }), /empty/);
});

test('moving a note keeps title links working and rewrites path links', async () => {
  const v = await vaultWith({
    'Plan.md': 'the plan',
    'Home.md': 'see [[Plan]] and [[Plan|the plan]] and [[Archive/Plan#Goals]]',
    'Archive/Old.md': 'x',
  });
  await v.createFolder({ name: 'Work' });
  const r = await v.move('Plan.md', 'Work');
  assert.equal(r.path, 'Work/Plan.md');
  assert.ok(!(await exists(v, 'Plan.md')) && (await exists(v, 'Work/Plan.md')));
  // Title links resolve to the new place with no rewrite needed.
  await v.scan();
  assert.equal(v.resolve('Plan', 'Home.md'), 'Work/Plan.md');
  assert.equal((await v.read('Home.md')).content, 'see [[Plan]] and [[Plan|the plan]] and [[Archive/Plan#Goals]]');
  // A path link is rewritten.
  await v.write('Link.md', 'go [[Work/Plan]] or [[Work/Plan#A|alias]]');
  const r2 = await v.move('Work/Plan.md', 'Archive');
  assert.deepEqual(r2.updated, ['Link.md']);
  assert.equal((await v.read('Link.md')).content, 'go [[Archive/Plan]] or [[Archive/Plan#A|alias]]');
  assert.equal((await v.read('Home.md')).content, 'see [[Plan]] and [[Plan|the plan]] and [[Archive/Plan#Goals]]');
});

test('moving or renaming a folder moves every note inside and rewrites path links', async () => {
  const v = await vaultWith({
    'Projects/Alpha.md': 'a',
    'Projects/Deep/Beta.md': 'links [[Projects/Alpha]]',
    'Index.md': '[[Projects/Deep/Beta]] and [[Alpha]]',
  });
  const r = await v.renameFolder('Projects', 'Work');
  assert.equal(r.path, 'Work');
  assert.deepEqual(r.moved.map((m) => m.to).sort(), ['Work/Alpha.md', 'Work/Deep/Beta.md']);
  assert.ok(!(await exists(v, 'Projects')));
  assert.equal((await v.read('Index.md')).content, '[[Work/Deep/Beta]] and [[Alpha]]');
  assert.equal((await v.read('Work/Deep/Beta.md')).content, 'links [[Work/Alpha]]');
  await v.createFolder({ name: 'Archive' });
  const m = await v.move('Work', 'Archive', { kind: 'folder' });
  assert.equal(m.path, 'Archive/Work');
  assert.equal((await v.read('Index.md')).content, '[[Archive/Work/Deep/Beta]] and [[Alpha]]');
  assert.deepEqual(await v.folders(), ['Archive', 'Archive/Work', 'Archive/Work/Deep']);
});

test('moves refuse clashes, moving a folder into itself, and the vault root', async () => {
  const v = await vaultWith({ 'A/Note.md': '1', 'B/Note.md': '2', 'A/Inner/X.md': 'x' });
  await assert.rejects(v.move('A/Note.md', 'B'), /already exists/);
  await assert.rejects(v.move('A', 'A/Inner', { kind: 'folder' }), /into itself/);
  await assert.rejects(v.move('A', 'A', { kind: 'folder' }), /into itself/);
  await assert.rejects(v.move('Nope.md', 'A'), /not found/);
  await assert.rejects(v.move('A/Note.md', 'Missing'), /not found/);
  await assert.rejects(v.trash('', 'folder'), /vault itself|Invalid/);
  assert.equal((await v.read('A/Note.md')).content, '1');
});

test('duplicate makes an independent copy next to the original', async () => {
  const v = await vaultWith({ 'F/Idea.md': 'body' });
  const a = await v.duplicate('F/Idea.md');
  const b = await v.duplicate('F/Idea.md');
  assert.equal(a.path, 'F/Idea copy.md');
  assert.equal(b.path, 'F/Idea copy 2.md');
  assert.equal((await v.read(a.path)).content, 'body');
});

test('trash uses the injected system trash and undo restores a note and a non-empty folder', async () => {
  const trashed = [];
  const v = await vaultWith(
    { 'Keep.md': 'k', 'Box/One.md': 'one', 'Box/Sub/Two.md': 'two' },
    { trash: async (full) => { trashed.push(full); await fs.rm(full, { recursive: true }); } }, // like shell.trashItem: gone, no location back
  );
  await fs.writeFile(path.join(v.root, 'Box', 'pic.png'), Buffer.from([1, 2, 3, 255]));
  const n = await v.trash('Keep.md', 'note');
  assert.equal(n.undo, true);
  assert.deepEqual(trashed, [path.join(v.root, 'Keep.md')]);
  assert.ok(!(await exists(v, 'Keep.md')));
  await v.undoTrash(n.token);
  assert.equal((await v.read('Keep.md')).content, 'k');

  const f = await v.trash('Box', 'folder');
  assert.ok(!(await exists(v, 'Box')));
  assert.deepEqual((await v.list()).map((x) => x.path), ['Keep.md']);
  await v.undoTrash(f.token);
  assert.equal((await v.read('Box/Sub/Two.md')).content, 'two');
  assert.deepEqual([...(await fs.readFile(path.join(v.root, 'Box', 'pic.png')))], [1, 2, 3, 255]);
  await assert.rejects(v.undoTrash(f.token), /Nothing to undo/);
});

test('trash without a system trash parks the item in .phyllon/trash and undo moves it back; undo never overwrites', async () => {
  const v = await vaultWith({ 'Gone.md': 'g', 'Dir/N.md': 'n' });
  const t = await v.trash('Gone.md', 'note');
  assert.ok(!(await exists(v, 'Gone.md')));
  const stash = path.join(v.root, '.phyllon', 'trash');
  assert.equal((await fs.readdir(stash)).length, 1);
  await v.write('Gone.md', 'someone made a new one');
  await assert.rejects(v.undoTrash(t.token), /already exists/);
  await fs.unlink(path.join(v.root, 'Gone.md'));
  await v.undoTrash(t.token);
  assert.equal((await v.read('Gone.md')).content, 'g');
  assert.ok(!(await v.list()).some((n) => n.path.startsWith('.')));
});

test('rewritePathLinks only touches path-style links to moved notes', () => {
  const { text, count } = rewritePathLinks('[[A/N]] [[N]] [[A/N#h|x]] [[B/M]] `[[A/N]]`', [{ from: 'A/N.md', to: 'C/N.md' }]);
  assert.equal(count, 3); // the one in code is still rewritten textually: the vault only calls this on real notes
  assert.match(text, /^\[\[C\/N\]\] \[\[N\]\] \[\[C\/N#h\|x\]\] \[\[B\/M\]\]/);
});

test('HTTP API: folder, move, duplicate, trash and undo end to end', async () => {
  const vaultDir = await tmpDir();
  const app = await createApp({ vaultDir, configDir: await tmpDir(), env: {}, ai: 'off', seed: false });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (method, url, body) => {
    const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  try {
    assert.equal((await call('POST', '/api/folder', { name: 'Trips' })).body.path, 'Trips');
    await call('POST', '/api/note', { title: 'Rome', content: 'pizza' });
    await call('POST', '/api/note', { title: 'Journal', content: 'went to [[Rome]]' });
    let v = (await call('GET', '/api/vault')).body;
    assert.deepEqual(v.folders, ['Trips']);
    const mv = await call('POST', '/api/move', { path: 'Rome.md', kind: 'note', folder: 'Trips' });
    assert.equal(mv.body.path, 'Trips/Rome.md');
    assert.equal((await call('GET', '/api/note?path=Journal.md')).body.outgoing[0].path, 'Trips/Rome.md');
    assert.equal((await call('POST', '/api/move', { path: 'Rome.md', folder: 'Nope' })).status, 404);
    const ren = await call('POST', '/api/folder/rename', { path: 'Trips', name: 'Travel' });
    assert.equal(ren.body.path, 'Travel');
    const dup = await call('POST', '/api/note/duplicate', { path: 'Travel/Rome.md' });
    assert.equal(dup.body.path, 'Travel/Rome copy.md');
    const del = await call('DELETE', '/api/folder?path=Travel');
    assert.equal(del.body.ok, true);
    assert.equal(del.body.undo, true);
    v = (await call('GET', '/api/vault')).body;
    assert.deepEqual(v.folders, []);
    assert.deepEqual(v.notes.map((n) => n.title), ['Journal']);
    assert.equal((await call('POST', '/api/trash/undo', { token: del.body.token })).status, 200);
    v = (await call('GET', '/api/vault')).body;
    assert.deepEqual(v.folders, ['Travel']);
    assert.equal(v.notes.length, 3);
    const one = await call('DELETE', '/api/note?path=Journal.md');
    assert.ok(one.body.token);
    assert.equal((await call('POST', '/api/trash/undo', { token: 'bogus' })).status, 404);
  } finally {
    await new Promise((r) => app.server.close(r));
  }
});
