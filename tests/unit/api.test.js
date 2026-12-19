import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createApp } from '../../server/app.js';
import { tmpDir } from './helpers.js';

async function start(opts) {
  const vaultDir = await tmpDir();
  const configDir = await tmpDir();
  const app = await createApp({ vaultDir, configDir, env: {}, ...opts });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (method, url, body, headers = {}) => {
    const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return { ...app, base, call, vaultDir, configDir, close: () => new Promise((r) => app.server.close(r)) };
}

test('without a key the app works and AI reports a setup state', async () => {
  const a = await start({ ai: 'anthropic' });
  try {
    const s = await a.call('GET', '/api/ai/status');
    assert.equal(s.body.configured, false);
    assert.equal(s.body.model, 'claude-opus-5-5');
    const v = await a.call('GET', '/api/vault');
    assert.ok(v.body.notes.some((n) => n.title === 'Welcome'), 'vault is seeded');
    const created = await a.call('POST', '/api/note', { title: 'Hello', content: 'see [[Welcome]]' });
    assert.equal(created.body.path, 'Hello.md');
    const w = await a.call('GET', '/api/note?path=Welcome.md');
    assert.ok(w.body.backlinks.some((b) => b.path === 'Hello.md'));
    const run = await a.call('POST', '/api/agents/runs', { action: 'rewrite', path: 'Hello.md' });
    assert.equal(run.status, 412);
    assert.equal(run.body.code, 'ai_not_configured');
    const chat = await a.call('POST', '/api/chat', { path: 'Hello.md', message: 'hi' });
    assert.equal(chat.status, 412);
  } finally {
    await a.close();
  }
});

test('saving a key in settings turns AI on and stores it outside the vault', async () => {
  const a = await start({ ai: 'anthropic' });
  try {
    const s = await a.call('PUT', '/api/ai/settings', { apiKey: 'sk-ant-test', model: 'claude-opus-5-5', backgroundAgents: false });
    assert.equal(s.body.configured, true);
    assert.equal(s.body.keySource, 'settings');
    assert.equal(s.body.backgroundAgents, false);
    assert.ok(!JSON.stringify(s.body).includes('sk-ant-test'), 'key is never sent back');
    const saved = JSON.parse(await fs.readFile(path.join(a.configDir, 'settings.json'), 'utf8'));
    assert.equal(saved.apiKey, 'sk-ant-test');
    const off = await a.call('PUT', '/api/ai/settings', { apiKey: '' });
    assert.equal(off.body.configured, false);
  } finally {
    await a.close();
  }
});

test('agent run over HTTP: propose, review, accept', async () => {
  const a = await start({ ai: 'mock' });
  try {
    const run = await a.call('POST', '/api/agents/runs', { action: 'summarize', path: 'Ideas.md' });
    assert.equal(run.body.status, 'running');
    await a.agents.idle();
    const got = await a.call('GET', `/api/agents/runs/${run.body.id}`);
    assert.equal(got.body.status, 'ready');
    assert.equal(got.body.changes[0].before, undefined, 'full text is not sent, only the diff');
    const acc = await a.call('POST', `/api/agents/runs/${run.body.id}/changes/0/accept`, {});
    assert.equal(acc.body.status, 'applied');
    const note = await fs.readFile(path.join(a.vaultDir, 'Ideas.md'), 'utf8');
    assert.match(note, /^> \*\*Summary:\*\*/);
  } finally {
    await a.close();
  }
});

test('rejects bad input and cross-origin requests', async () => {
  const a = await start({ ai: 'mock' });
  try {
    assert.equal((await a.call('GET', '/api/note?path=../../etc/passwd.md')).status, 400);
    assert.equal((await a.call('GET', '/api/note?path=Nope.md')).status, 404);
    assert.equal((await a.call('POST', '/api/agents/runs', { action: 'explode', path: 'Ideas.md' })).status, 400);
    const x = await a.call('PUT', '/api/note', { path: 'Ideas.md', content: 'pwned' }, { origin: 'https://evil.example' });
    assert.equal(x.status, 403);
    const res = await fetch(a.base + '/');
    assert.match(await res.text(), /<title>Phyllon<\/title>/);
  } finally {
    await a.close();
  }
});
