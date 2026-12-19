import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  detectCloudFolders, describeLocation, isIgnorable, inspectFolder, copyNotes, stateDirFor, migrateLegacyState, copyState,
} from '../../server/location.js';
import { tmpDir } from './helpers.js';

async function fakeHome() {
  const home = await tmpDir('phyllon-home-');
  const cs = path.join(home, 'Library', 'CloudStorage');
  await fs.mkdir(path.join(cs, 'GoogleDrive-me@example.com', 'My Drive'), { recursive: true });
  await fs.mkdir(path.join(cs, 'Dropbox'), { recursive: true });
  await fs.mkdir(path.join(cs, 'OneDrive-Personal'), { recursive: true });
  await fs.mkdir(path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs'), { recursive: true });
  return home;
}

test('finds Google Drive, iCloud Drive, Dropbox and OneDrive, each with a "Phyllon" folder as the target', async () => {
  const home = await fakeHome();
  const found = await detectCloudFolders({ home });
  assert.deepEqual(found.map((f) => f.service).sort(), ['dropbox', 'google-drive', 'icloud', 'onedrive']);
  const g = found.find((f) => f.service === 'google-drive');
  assert.equal(g.account, 'me@example.com');
  assert.equal(g.label, 'Google Drive');
  assert.equal(g.dir, path.join(home, 'Library/CloudStorage/GoogleDrive-me@example.com/My Drive/Phyllon'));
  assert.equal(found.find((f) => f.service === 'icloud').dir, path.join(home, 'Library/Mobile Documents/com~apple~CloudDocs/Phyllon'));
  assert.deepEqual(await detectCloudFolders({ home: await tmpDir() }), []);
});

test('names a folder by its service in plain words', async () => {
  const home = '/Users/me';
  const d = (p) => describeLocation(p, { home });
  assert.equal(d('/Users/me/Library/CloudStorage/GoogleDrive-me@example.com/My Drive/Phyllon').short, 'Google Drive · Phyllon');
  assert.equal(d('/Users/me/Library/CloudStorage/GoogleDrive-me@example.com/My Drive/Work/Notes').short, 'Google Drive · Work / Notes');
  assert.equal(d('/Users/me/Library/Mobile Documents/com~apple~CloudDocs/Phyllon').short, 'iCloud Drive · Phyllon');
  assert.equal(d('/Users/me/Library/CloudStorage/Dropbox/Phyllon').short, 'Dropbox · Phyllon');
  assert.equal(d('/Users/me/Library/CloudStorage/OneDrive-Personal/Phyllon').short, 'OneDrive · Phyllon');
  assert.equal(d('/Users/me/Documents/Phyllon').short, 'This Mac · Phyllon');
  assert.equal(d('/Volumes/Backup/Notes').short, 'Notes');
  assert.equal(d('/Users/me/Documents/Phyllon').cloud, false);
  assert.equal(d('/Users/me/Dropbox/Notes').service, 'dropbox');
});

test('sync leftovers are never notes', () => {
  for (const n of ['.DS_Store', 'Icon\r', 'a.md.tmp', '.a.md.123.phyllon-tmp', '.~lock.a.md#', '~$a.md', 'a.md~', '.a.md.icloud', 'x.crdownload', '.tmp.drivedownload']) assert.ok(isIgnorable(n), n);
  for (const n of ['a.md', 'My note (conflict copy 2).md', 'photo.png', 'Notes']) assert.ok(!isIgnorable(n), n);
});

async function notesDir(files) {
  const dir = await tmpDir('phyllon-src-');
  for (const [p, c] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(dir, p)), { recursive: true });
    await fs.writeFile(path.join(dir, p), c);
  }
  return dir;
}
const read = (...p) => fs.readFile(path.join(...p), 'utf8');
const has = (...p) => fs.access(path.join(...p)).then(() => true, () => false);

test('copy brings every note, folder, empty folder and image across, verified, keeping the originals', async () => {
  const src = await notesDir({ 'A.md': 'see [[B]]', 'Trips/B.md': 'b', 'pics/dot.png': 'PNG', '.DS_Store': 'x', 'A.md.tmp': 'junk' });
  await fs.mkdir(path.join(src, 'Empty'));
  const dest = path.join(await tmpDir(), 'Phyllon');
  const seen = [];
  const r = await copyNotes(src, dest, { onProgress: (p) => seen.push(p) });
  assert.deepEqual([r.copied, r.failed.length, r.total], [3, 0, 3]);
  assert.equal(await read(dest, 'A.md'), 'see [[B]]');
  assert.equal(await read(dest, 'Trips/B.md'), 'b');
  assert.ok(await has(dest, 'Empty'));
  assert.ok(!(await has(dest, '.DS_Store')) && !(await has(dest, 'A.md.tmp')));
  assert.ok(await has(src, 'A.md') && await has(src, 'Trips/B.md'), 'originals stay');
  assert.equal(seen.at(-1).phase, 'done');
  assert.equal(seen.at(-1).done, 3);
  assert.deepEqual((await fs.readdir(dest)).filter((n) => n.startsWith('.')), [], 'no temp files left behind');
});

test('move removes each original only after its copy checked out', async () => {
  const src = await notesDir({ 'A.md': 'a', 'x/B.md': 'b' });
  const dest = path.join(await tmpDir(), 'Phyllon');
  const r = await copyNotes(src, dest, { move: true });
  assert.equal(r.removed, 2);
  assert.equal(await read(dest, 'x/B.md'), 'b');
  assert.ok(!(await has(src, 'A.md')) && !(await has(src, 'x')));
});

test('copying into a folder that already has notes never overwrites: identical is skipped, different is kept beside', async () => {
  const src = await notesDir({ 'Same.md': 'same', 'Clash.md': 'mine', 'New.md': 'new' });
  const dest = await notesDir({ 'Same.md': 'same', 'Clash.md': 'theirs' });
  const r = await copyNotes(src, dest, { label: 'this Mac' });
  assert.deepEqual([r.copied, r.skipped], [2, 1]);
  assert.equal(await read(dest, 'Clash.md'), 'theirs');
  assert.equal(await read(dest, 'Clash (from this Mac).md'), 'mine');
  assert.deepEqual(r.renamed, [{ from: 'Clash.md', to: 'Clash (from this Mac).md' }]);
  assert.equal(await read(dest, 'New.md'), 'new');
});

test('refuses nonsense destinations', async () => {
  const src = await notesDir({ 'A.md': 'a' });
  await assert.rejects(copyNotes(src, src), /already where/);
  await assert.rejects(copyNotes(src, path.join(src, 'inside')), /outside/);
  await assert.rejects(copyNotes(path.join(src, 'x'), path.dirname(src)), /does not contain/);
});

test('inspect counts notes without reading them', async () => {
  const d = await notesDir({ 'A.md': 'a', 'x/B.md': 'b', 'c.png': 'p', '.DS_Store': '' });
  assert.deepEqual(await inspectFolder(d), { exists: true, notes: 2, files: 3, bytes: 3, empty: false });
  assert.equal((await inspectFolder(path.join(d, 'nope'))).exists, false);
  assert.equal((await inspectFolder(await tmpDir())).empty, true);
});

test('app state lives in app data, one folder per notes folder, and old in-folder state is moved out', async () => {
  const cfg = await tmpDir();
  const a = await tmpDir();
  assert.ok(stateDirFor(cfg, a).startsWith(path.join(cfg, 'state')));
  assert.notEqual(stateDirFor(cfg, a), stateDirFor(cfg, await tmpDir()));
  assert.equal(stateDirFor(cfg, a), stateDirFor(cfg, a));
  await fs.mkdir(path.join(a, '.quire', 'chats'), { recursive: true });
  await fs.writeFile(path.join(a, '.quire', 'runs.json'), '[1]');
  await fs.writeFile(path.join(a, '.quire', 'chats', 'x.json'), '{}');
  const state = stateDirFor(cfg, a);
  assert.equal(await migrateLegacyState(a, state), true);
  assert.equal(await read(state, 'runs.json'), '[1]');
  assert.equal(await read(state, 'chats/x.json'), '{}');
  assert.ok(!(await has(a, '.quire')), 'nothing hidden is left in the synced folder');
  const b = stateDirFor(cfg, await tmpDir());
  await copyState(state, b);
  assert.equal(await read(b, 'runs.json'), '[1]');
});
