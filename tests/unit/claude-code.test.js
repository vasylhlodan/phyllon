import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Vault } from '../../server/vault.js';
import { Settings } from '../../server/ai/settings.js';
import { Agents } from '../../server/ai/agents.js';
import { ClaudeCodeProvider, childEnv, findClaude } from '../../server/ai/claude-code.js';
import { createApp } from '../../server/app.js';
import { tmpDir } from './helpers.js';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'fake-claude.mjs');

async function setup(files, { env = {}, ai, consent = true } = {}) {
  const v = new Vault(await tmpDir());
  for (const [p, c] of Object.entries(files)) await v.write(p, c);
  const log = path.join(await tmpDir(), 'calls.jsonl');
  const fullEnv = { ...process.env, ANTHROPIC_API_KEY: 'sk-should-not-leak', PHYLLON_CLAUDE_BIN: FAKE, FAKE_CLAUDE_LOG: log, ...env };
  const settings = await new Settings(await tmpDir(), fullEnv).load();
  if (consent) await settings.update({ aiConsent: true });
  const provider = new ClaudeCodeProvider(settings, { vaultRoot: v.root, env: fullEnv, ...(ai || {}) });
  const agents = await new Agents({ vault: v, settings, provider }).load();
  const calls = async () => (await fs.readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { v, agents, provider, settings, calls };
}

test('finds claude, reports version, login and plan', async () => {
  const { provider } = await setup({});
  const info = await provider.check();
  assert.equal(info.installed, true);
  assert.equal(info.version, '9.9.9 (Claude Code)');
  assert.equal(info.loggedIn, true);
  assert.equal(info.plan, 'max');
  assert.equal(provider.ready, true);
});

test('missing claude is reported clearly and blocks runs with a 412', async () => {
  const { agents, provider } = await setup({ 'N.md': 'hi\n' }, { env: { PHYLLON_CLAUDE_BIN: '/nope/claude' } });
  const info = await provider.check();
  assert.equal(info.installed, false);
  assert.match(info.problem, /not installed/);
  assert.equal(agents.configured, false);
  await assert.rejects(agents.start({ action: 'rewrite', path: 'N.md' }), (e) => e.status === 412);
});

test('claude is found in the usual install folders even when PATH is bare', async () => {
  const found = await findClaude({ env: { PATH: '/nonexistent' } });
  // Only meaningful on a machine that has claude installed in one of those folders.
  if (found) assert.match(found, /claude$/);
});

test('not logged in is reported clearly', async () => {
  const { agents, provider } = await setup({ 'N.md': 'hi\n' }, { env: { FAKE_CLAUDE_LOGGED_IN: '0' } });
  const info = await provider.check();
  assert.equal(info.installed, true);
  assert.equal(info.loggedIn, false);
  assert.match(info.problem, /not logged in/);
  assert.equal(agents.configured, false);
  await assert.rejects(agents.start({ action: 'rewrite', path: 'N.md' }), /not logged in/);
});

test('the child never sees an API key or a parent session', () => {
  const env = childEnv({ PATH: '/bin', ANTHROPIC_API_KEY: 'x', ANTHROPIC_AUTH_TOKEN: 'y', CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 's', CLAUDE_CONFIG_DIR: '/cfg', HOME: '/h' });
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(env.CLAUDECODE, undefined);
  assert.equal(env.CLAUDE_CODE_SESSION_ID, undefined);
  assert.equal(env.CLAUDE_CONFIG_DIR, '/cfg');
  assert.equal(env.HOME, '/h');
});

test('an agent edits a scratch copy; the vault is untouched until the diff is accepted', async () => {
  const { v, agents, calls } = await setup({ 'Note.md': 'first line here. more.\n', 'Other.md': 'other\n' });
  const run = await agents.start({ action: 'summarize', path: 'Note.md' });
  assert.equal(run.status, 'running');
  await agents.idle();
  const ready = agents.get(run.id);
  assert.equal(ready.status, 'ready', ready.error);
  assert.deepEqual(ready.changes.map((c) => [c.path, c.action]), [['Note.md', 'update']]);
  assert.match(ready.summary, /summary/i);
  assert.equal((await v.read('Note.md')).content, 'first line here. more.\n', 'vault not written yet');
  // activity was recorded for the UI
  const detail = agents.detail(run.id);
  assert.ok(detail.events.some((e) => e.kind === 'tool' && /Reading Note\.md/.test(e.text)), JSON.stringify(detail.events));
  assert.ok(detail.events.some((e) => e.kind === 'text'));
  // how claude was launched
  const [call] = await calls().then((c) => c.filter((x) => x.argv.includes('-p')));
  assert.ok(call.argv.includes('stream-json'));
  assert.equal(call.hasApiKey, false);
  assert.ok(call.cwd.includes('phyllon-run-'), 'works in a scratch dir, not the vault');
  assert.ok(call.argv.join(' ').includes('--tools Read,Edit,Write,Glob,Grep'));
  assert.ok(!call.argv.join(' ').includes('Bash'));
  await fs.access(call.cwd).then(() => assert.fail('scratch dir should be removed'), () => {});

  const done = await agents.decide(run.id, 0, 'accept');
  assert.equal(done.status, 'applied');
  assert.match((await v.read('Note.md')).content, /^> \*\*Summary:\*\* fake summary/);
});

test('new notes come back as creates; editing the note meanwhile is a conflict', async () => {
  const { v, agents } = await setup({ 'Plan.md': '- need to call Sam\n' });
  const run = await agents.start({ action: 'tasks', path: 'Plan.md' });
  await agents.idle();
  const r = agents.get(run.id);
  assert.deepEqual(r.changes.map((c) => [c.path, c.action]), [['Plan.md', 'update'], ['Tasks - Plan.md', 'create']]);
  await v.write('Plan.md', '- need to call Sam\n- typed while agent worked\n');
  let after = await agents.decide(run.id, 'all', 'accept');
  assert.equal(after.changes.find((c) => c.path === 'Plan.md').status, 'conflict');
  assert.equal(after.changes.find((c) => c.path === 'Tasks - Plan.md').status, 'accepted');
  assert.equal((await v.read('Plan.md')).content, '- need to call Sam\n- typed while agent worked\n');
});

test('no changes, failures and login errors surface on the run', async () => {
  const { agents, provider } = await setup({ 'N.md': 'hello FAKE_NOOP\n', 'F.md': 'FAKE_FAIL\n', 'L.md': 'FAKE_NOT_LOGGED_IN\n' });
  const a = await agents.start({ action: 'rewrite', path: 'N.md' });
  const b = await agents.start({ action: 'rewrite', path: 'F.md' });
  const c = await agents.start({ action: 'rewrite', path: 'L.md' });
  await agents.idle();
  assert.equal(agents.get(a.id).status, 'done');
  assert.match(agents.get(a.id).summary, /Nothing to change/);
  assert.equal(agents.get(b.id).status, 'failed');
  assert.match(agents.get(b.id).error, /something went wrong/i);
  assert.equal(agents.get(c.id).status, 'failed');
  assert.match(agents.get(c.id).error, /not logged in/i);
  assert.equal(provider.ready, false);
});

test('several agents run at once, extra ones queue, and a run can be cancelled', async () => {
  const { agents, settings } = await setup(
    { 'A.md': 'a\n', 'B.md': 'b\n', 'C.md': 'c\n' },
    { env: { FAKE_CLAUDE_DELAY_MS: '400' } },
  );
  await settings.update({ maxConcurrent: 2 });
  const runs = [];
  for (const p of ['A.md', 'B.md', 'C.md']) runs.push(await agents.start({ action: 'rewrite', path: p }));
  await new Promise((r) => setTimeout(r, 150));
  const st = () => agents.list().reverse().map((r) => r.status);
  assert.deepEqual(st(), ['running', 'running', 'queued']);
  const cancelled = await agents.cancel(runs[1].id);
  assert.equal(cancelled.status, 'cancelled');
  await agents.idle();
  assert.deepEqual(st(), ['ready', 'cancelled', 'ready'], 'third run took the freed slot');
  assert.equal(agents.get(runs[1].id).changes.length, 0);
});

test('chat answers in text and proposes a diff only when asked to edit', async () => {
  const { v, agents } = await setup({ 'N.md': 'one two three\n' });
  let t = await agents.send('N.md', 'how long is this?');
  assert.match(t.messages[1].content, /3 words/);
  assert.equal(t.messages[1].runId, undefined);
  t = await agents.send('N.md', 'please add a todo');
  const last = t.messages[t.messages.length - 1];
  assert.ok(last.runId);
  assert.equal(agents.get(last.runId).changes[0].path, 'N.md');
  assert.equal((await v.read('N.md')).content, 'one two three\n');
});

test('background suggestions parse the JSON reply, and are off by default on Claude Code', async () => {
  const { agents } = await setup({ 'Gardening plan.md': 'Plans for the spring garden and what to plant first this year.\n' });
  assert.equal(agents.backgroundOn, false);
  const s = await agents.suggest('Gardening plan.md');
  assert.equal(s.status, 'ready');
  assert.deepEqual(s.tags, ['gardening', 'fake']);
});

test('HTTP: status exposes Claude Code state; default backend is Claude Code', async () => {
  const dir = await tmpDir();
  const env = { ...process.env, PHYLLON_CLAUDE_BIN: FAKE, FAKE_CLAUDE_LOGGED_IN: '0' };
  const { server, aiStatus } = await createApp({ vaultDir: path.join(dir, 'vault'), configDir: path.join(dir, 'cfg'), ai: 'auto', env });
  let s = await aiStatus();
  assert.equal(s.choice, 'claude-code');
  assert.equal(s.configured, false);
  assert.equal(s.claude.installed, true);
  assert.equal(s.claude.loggedIn, false);
  assert.match(s.claude.problem, /not logged in/);
  server.close();
});
