import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Vault } from '../../server/vault.js';
import { VaultWatcher } from '../../server/watch.js';
import { createApp } from '../../server/app.js';
import { tmpDir } from './helpers.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 4000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await wait(40); } return false; };

test('a change made by someone else is reported once, with the note path', async () => {
  const dir = await tmpDir();
  const w = new VaultWatcher(dir, { debounceMs: 60, pollMs: 60000 });
  const events = [];
  w.on('change', (e) => events.push(e));
  const release = w.acquire();
  try {
    await wait(150);
    await fs.writeFile(path.join(dir, 'From phone.md'), 'hi');
    assert.ok(await until(() => events.some((e) => e.paths.includes('From phone.md'))));
  } finally { release(); }
});

test('sync temp files and hidden files do not trigger a refresh', async () => {
  const dir = await tmpDir();
  const w = new VaultWatcher(dir, { debounceMs: 60, pollMs: 60000 });
  const events = [];
  w.on('change', (e) => events.push(e));
  const release = w.acquire();
  try {
    await wait(150);
    for (const n of ['.DS_Store', 'a.md.tmp', '.~lock.a.md#', 'Icon\r', '.a.md.1.phyllon-tmp']) await fs.writeFile(path.join(dir, n), 'x');
    await wait(500);
    assert.deepEqual(events, []);
  } finally { release(); }
});

test('the slow check still notices a change when fs.watch misses it', async () => {
  const dir = await tmpDir();
  const w = new VaultWatcher(dir, { debounceMs: 30, pollMs: 120 });
  const events = [];
  w.on('change', (e) => events.push(e));
  const release = w.acquire();
  try {
    await wait(100);
    w.watcher?.close(); // pretend the OS gave us nothing
    await fs.writeFile(path.join(dir, 'Late.md'), 'x');
    assert.ok(await until(() => events.length > 0));
  } finally { release(); }
});

test('writes go through a hidden temp file and leave nothing behind', async () => {
  const dir = await tmpDir();
  const v = new Vault(dir);
  const seen = new Set();
  const stop = setInterval(async () => { for (const n of await fs.readdir(dir).catch(() => [])) seen.add(n); }, 1);
  for (let i = 0; i < 20; i++) await v.write('A.md', `v${i}`);
  clearInterval(stop);
  assert.deepEqual(await fs.readdir(dir), ['A.md']);
  assert.equal(await fs.readFile(path.join(dir, 'A.md'), 'utf8'), 'v19');
});

test('conflict copies from sync tools show up as ordinary notes; temp and placeholder files do not', async () => {
  const dir = await tmpDir();
  for (const n of ['Plan.md', 'Plan (conflict copy 2026-01-01).md', 'Plan.md.tmp', '.Plan.md.icloud', '~$Plan.md', '.DS_Store', 'Icon\r']) await fs.writeFile(path.join(dir, n), '# x');
  const v = new Vault(dir);
  assert.deepEqual((await v.list()).map((n) => n.path).sort(), ['Plan (conflict copy 2026-01-01).md', 'Plan.md']);
});

test('a note that is slow to arrive from the cloud is listed as downloading, then fills in when it lands', async () => {
  const dir = await tmpDir();
  await fs.writeFile(path.join(dir, 'Fast.md'), 'fast');
  await fs.writeFile(path.join(dir, 'Slow.md'), 'slow content #cloud');
  let release;
  const gate = new Promise((r) => { release = r; });
  const v = new Vault(dir, {
    readTimeoutMs: 80,
    readFile: async (p) => { if (p.endsWith('Slow.md')) await gate; return fs.readFile(p, 'utf8'); },
  });
  let late = null;
  v.onLate = (rel) => { late = rel; };
  const t = Date.now();
  const list = await v.list();
  assert.ok(Date.now() - t < 2000, 'the app does not freeze on one slow file');
  assert.equal(list.find((n) => n.path === 'Fast.md').excerpt, 'fast');
  assert.equal(list.find((n) => n.path === 'Slow.md').downloading, true);
  await assert.rejects(v.note('Slow.md'), /still downloading/);
  release();
  assert.ok(await until(() => late === 'Slow.md'));
  const after = (await v.list()).find((n) => n.path === 'Slow.md');
  assert.equal(after.downloading, undefined);
  assert.deepEqual(after.tags, ['cloud']);
});

test('an unreadable file does not break the list', async () => {
  const dir = await tmpDir();
  await fs.writeFile(path.join(dir, 'Ok.md'), 'ok');
  await fs.writeFile(path.join(dir, 'Bad.md'), 'bad');
  const v = new Vault(dir, { readFile: async (p) => { if (p.endsWith('Bad.md')) throw Object.assign(new Error('offline'), { code: 'EIO' }); return fs.readFile(p, 'utf8'); } });
  const list = await v.list();
  assert.equal(list.length, 2);
  assert.equal(list.find((n) => n.path === 'Bad.md').downloading, true);
});

test('the app keeps chats and runs out of the notes folder, and serves events + location', async () => {
  const vaultDir = await tmpDir();
  const configDir = await tmpDir();
  const home = await tmpDir();
  await fs.mkdir(path.join(home, 'Library/CloudStorage/GoogleDrive-a@b.c/My Drive'), { recursive: true });
  await fs.mkdir(path.join(vaultDir, '.quire'), { recursive: true });
  await fs.writeFile(path.join(vaultDir, '.quire', 'runs.json'), '[]');
  const app = await createApp({ vaultDir, configDir, env: {}, ai: 'mock', home, watch: { debounceMs: 50, pollMs: 60000 } });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const ac = new AbortController();
  try {
    const loc = await (await fetch(`${base}/api/location`)).json();
    assert.equal(loc.cloud[0].service, 'google-drive');
    assert.ok(loc.notes >= 1);
    assert.ok(loc.stateDir.startsWith(path.join(configDir, 'state')));
    const vault = await (await fetch(`${base}/api/vault`)).json();
    assert.equal(vault.location.service, 'other');
    await fetch(`${base}/api/note`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'T', content: 'x' }) });
    await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: 'T.md', message: 'hello' }) });
    assert.deepEqual((await fs.readdir(vaultDir, { recursive: true })).filter((n) => n.includes('.quire')), [], 'nothing hidden in the synced folder');
    assert.ok((await fs.readdir(app.stateDir)).length > 0);
    // Server-sent events: an outside write arrives as a "changed" event.
    const res = await fetch(`${base}/api/events`, { signal: ac.signal });
    assert.equal(res.headers.get('content-type'), 'text/event-stream');
    const reader = res.body.getReader();
    await wait(200);
    await fs.writeFile(path.join(vaultDir, 'Outside.md'), 'hello');
    let text = '';
    const dec = new TextDecoder();
    const t = Date.now();
    while (!text.includes('Outside.md') && Date.now() - t < 5000) { const { value } = await reader.read(); text += dec.decode(value); }
    assert.match(text, /event: changed/);
    assert.match(text, /Outside\.md/);
  } finally {
    ac.abort();
    app.server.closeAllConnections?.();
    await new Promise((r) => app.server.close(r));
  }
});
