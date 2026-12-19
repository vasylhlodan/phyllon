import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Vault } from '../../server/vault.js';
import { Pins, PINS_FILE } from '../../server/pins.js';
import { tmpDir } from './helpers.js';

async function vaultOf(files) {
  const v = new Vault(await tmpDir());
  for (const [p, c] of Object.entries(files)) await v.write(p, c);
  return v;
}

test('pin and unpin: kept in phyllon-pins.json inside the notes folder, oldest pin first', async () => {
  const v = await vaultOf({ 'A.md': 'a', 'B.md': 'b', 'C.md': 'c' });
  assert.deepEqual(await v.pinned(), []);
  await v.setPinned('B.md', true);
  await new Promise((r) => setTimeout(r, 3));
  await v.setPinned('A.md', true);
  assert.deepEqual(await v.pinned(), ['B.md', 'A.md']);
  const file = JSON.parse(await fs.readFile(path.join(v.root, PINS_FILE), 'utf8'));
  assert.equal(file.version, 1);
  assert.deepEqual(file.pinned.map((p) => p.path), ['B.md', 'A.md']);
  await v.setPinned('B.md', false);
  assert.deepEqual(await v.pinned(), ['A.md']);
  await assert.rejects(v.setPinned('Nope.md', true), /not found/);
});

test('pins follow a renamed or moved note, and a moved or renamed folder', async () => {
  const v = await vaultOf({ 'A.md': 'a', 'Work/B.md': 'b', 'Work/Deep/C.md': 'c' });
  await v.setPinned('A.md', true);
  await v.setPinned('Work/B.md', true);
  await v.setPinned('Work/Deep/C.md', true);
  await v.rename('A.md', 'Alpha');
  await v.renameFolder('Work', 'Projects');
  await v.createFolder({ name: 'Archive' });
  await v.move('Projects', 'Archive');
  assert.deepEqual((await v.pinned()).sort(), ['Alpha.md', 'Archive/Projects/B.md', 'Archive/Projects/Deep/C.md']);
});

test('pins to notes that no longer exist are ignored, and come back if the note does (undo from the Trash)', async () => {
  const v = await vaultOf({ 'A.md': 'a', 'B.md': 'b' });
  await v.setPinned('A.md', true);
  const t = await v.trash('A.md');
  assert.deepEqual(await v.pinned(), []);
  await v.undoTrash(t.token);
  assert.deepEqual(await v.pinned(), ['A.md']);
});

test('two devices pinning different notes both survive (every change re-reads the file)', async () => {
  const v = await vaultOf({ 'A.md': 'a', 'B.md': 'b' });
  const other = new Pins(v.root); // another device's copy of the app
  await v.setPinned('A.md', true);
  await other.set('B.md', true);
  assert.deepEqual(await v.pinned(), ['A.md', 'B.md']);
});

test('a damaged or hand-edited pins file is treated as empty, not as a crash', async () => {
  const v = await vaultOf({ 'A.md': 'a' });
  await fs.writeFile(path.join(v.root, PINS_FILE), '{ not json');
  assert.deepEqual(await v.pinned(), []);
  await v.setPinned('A.md', true);
  assert.deepEqual(await v.pinned(), ['A.md']);
  await fs.writeFile(path.join(v.root, PINS_FILE), JSON.stringify(['A.md'])); // a plain list works too
  assert.deepEqual(await v.pinned(), ['A.md']);
});

test('the pins file is not a note and does not show up in the list', async () => {
  const v = await vaultOf({ 'A.md': 'a' });
  await v.setPinned('A.md', true);
  assert.deepEqual((await v.list()).map((n) => n.path), ['A.md']);
});
