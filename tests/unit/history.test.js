import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Vault } from '../../server/vault.js';
import { History, retain } from '../../server/history.js';
import { createApp } from '../../server/app.js';
import { tmpDir } from './helpers.js';

const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;

/** A vault whose clock we control (the history reads it for throttling). */
async function setup() {
  const dir = await tmpDir();
  const clock = { t: Date.UTC(2026, 11, 1, 9, 0, 0) };
  const history = new History(path.join(dir, 'state', 'history'), { now: () => clock.t });
  const v = new Vault(path.join(dir, 'vault'), { history });
  await v.ensure();
  const save = async (rel, text, advance = 0) => {
    clock.t += advance;
    const n = await v.write(rel, text);
    await fs.utimes(path.join(v.root, rel), clock.t / 1000, clock.t / 1000); // the file's own clock follows the test clock
    return n;
  };
  return { v, history, clock, save, dir };
}

test('the first change to a note keeps what it said before; the live note is not in the list', async () => {
  const { v, history, save } = await setup();
  await save('A.md', 'one');
  assert.deepEqual(await history.list('A.md'), [], 'a brand new note has no earlier version');
  await save('A.md', 'two');
  const list = await history.list('A.md');
  assert.equal(list.length, 1);
  assert.equal(await history.read('A.md', list[0].id), 'one');
  assert.equal((await v.read('A.md')).content, 'two');
});

test('saves are throttled: a burst of saves makes one version, then one every five minutes of writing', async () => {
  const { history, save } = await setup();
  await save('A.md', 'v0');
  for (let i = 1; i <= 20; i++) await save('A.md', `v${i}`, 10_000); // 20 saves in ~3 minutes
  assert.equal((await history.list('A.md')).length, 1);
  await save('A.md', 'v21', 3 * MIN); // newest version is now >5 minutes old: the text it replaces is kept
  const list = await history.list('A.md');
  assert.equal(list.length, 2);
  assert.equal(await history.read('A.md', list[0].id), 'v20');
  assert.equal(await history.read('A.md', list[1].id), 'v0');
});

test('identical, empty and unchanged text never makes a version', async () => {
  const { history, save } = await setup();
  await save('A.md', '');
  await save('A.md', 'x', 10 * MIN);
  await save('A.md', 'x', 10 * MIN);
  assert.deepEqual(await history.list('A.md'), []);
  assert.equal(await history.snapshot('A.md', '   '), null);
});

test('retention: everything for a day, then one per day, one per week, nothing past six months; newest five always stay', () => {
  const now = Date.UTC(2026, 11, 20, 12, 0, 0);
  const mk = (ageMs, n) => ({ id: String(n), at: now - ageMs, size: 100 });
  const recent = Array.from({ length: 10 }, (_, i) => mk(i * HOUR, i + 1));
  const lastWeek = [mk(3 * DAY, 100), mk(3 * DAY + HOUR, 101), mk(4 * DAY, 102)];
  const lastQuarter = [mk(60 * DAY, 200), mk(60 * DAY + 2 * DAY / 3, 201), mk(90 * DAY, 202)];
  const old = [mk(300 * DAY, 300), mk(400 * DAY, 301)];
  const drop = retain([...recent, ...lastWeek, ...lastQuarter, ...old], now);
  for (const r of recent) assert.ok(!drop.includes(r.id), `kept ${r.id}`);
  assert.ok(drop.includes('101'), 'two in one day: only the newest stays');
  assert.ok(!drop.includes('100') && !drop.includes('102'));
  assert.ok(drop.includes('300') && drop.includes('301'), 'older than six months is gone');
  // A note that was last touched years ago still keeps its five newest.
  const stale = Array.from({ length: 8 }, (_, i) => mk(800 * DAY + i * DAY, 400 + i));
  assert.equal(retain(stale, now).length, 3);
  // And never more than the cap.
  const many = Array.from({ length: 150 }, (_, i) => mk(i * MIN, 500 + i));
  assert.equal(retain(many, now, { recentMax: 500 }).length, 50);
});

test('history follows a renamed or moved note, and survives the note going to the Trash', async () => {
  const { v, history, save } = await setup();
  await save('A.md', 'one');
  await save('A.md', 'two');
  await v.rename('A.md', 'Alpha');
  assert.equal((await history.list('A.md')).length, 0);
  assert.equal((await history.list('Alpha.md')).length, 1);
  await v.createFolder({ name: 'Work' });
  await v.move('Alpha.md', 'Work');
  const list = await history.list('Work/Alpha.md');
  assert.equal(await history.read('Work/Alpha.md', list[0].id), 'one');
  const t = await v.trash('Work/Alpha.md');
  await v.undoTrash(t.token);
  assert.equal((await history.list('Work/Alpha.md')).length, 1);
});

test('versions live in app data, never in the notes folder', async () => {
  const { v, history, save, dir } = await setup();
  await save('A.md', 'one');
  await save('A.md', 'two');
  assert.ok(history.dir.startsWith(path.join(dir, 'state')));
  assert.deepEqual((await fs.readdir(v.root)).sort(), ['A.md']);
});

test('cleanup forgets history of notes deleted over a month ago, and only those', async () => {
  const { history, clock, save, v } = await setup();
  await save('Gone.md', 'a'); await save('Gone.md', 'b');
  await save('Here.md', 'a'); await save('Here.md', 'b');
  await fs.rm(path.join(v.root, 'Gone.md'));
  const exists = (rel) => v.exists(rel);
  assert.equal(await history.cleanup(exists), 0, 'not yet');
  clock.t += 45 * DAY;
  assert.equal(await history.cleanup(exists), 1);
  assert.equal((await history.list('Gone.md')).length, 0);
  assert.equal((await history.list('Here.md')).length, 1);
});

test('API: list, preview, diff against the current text, restore, and undo the restore', async () => {
  const dir = await tmpDir();
  const { server, vault, history } = await createApp({ vaultDir: path.join(dir, 'v'), configDir: path.join(dir, 'c'), ai: 'off', seed: false });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
  };
  try {
    await vault.write('N.md', 'line one\nline two\n');
    await vault.write('N.md', 'line one\nline two\nline three\n');
    const list = (await call('GET', '/api/history?path=N.md')).body.versions;
    assert.equal(list.length, 1);
    assert.equal(list[0].preview, 'line one');
    const old = await call('GET', `/api/history/version?path=N.md&id=${list[0].id}`);
    assert.equal(old.body.content, 'line one\nline two\n');
    assert.deepEqual(old.body.stats, { added: 1, removed: 0 }, 'since that version one line was added');

    const restored = await call('POST', '/api/history/restore', { path: 'N.md', id: list[0].id });
    assert.equal(restored.body.content, 'line one\nline two\n');
    assert.equal((await vault.read('N.md')).content, 'line one\nline two\n');
    assert.ok(restored.body.undoId);
    // The text that was replaced is itself a version now, so the restore can be undone.
    const undone = await call('POST', '/api/history/restore', { path: 'N.md', id: restored.body.undoId });
    assert.equal(undone.body.content, 'line one\nline two\nline three\n');
    assert.equal((await vault.read('N.md')).content, 'line one\nline two\nline three\n');
    assert.equal((await call('GET', '/api/history/version?path=N.md&id=1')).status, 404);
    assert.equal((await call('POST', '/api/history/snapshot', { path: 'N.md' })).status, 200);
  } finally { server.close(); }
  assert.ok(history);
});
