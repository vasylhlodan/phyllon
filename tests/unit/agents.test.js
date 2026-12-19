import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Vault } from '../../server/vault.js';
import { Settings } from '../../server/ai/settings.js';
import { Agents } from '../../server/ai/agents.js';
import { MockProvider } from '../../server/ai/providers.js';
import { tmpDir } from './helpers.js';

async function setup(files, provider = new MockProvider()) {
  const v = new Vault(await tmpDir());
  for (const [p, c] of Object.entries(files)) await v.write(p, c);
  const settings = await new Settings(await tmpDir(), {}).load();
  const agents = await new Agents({ vault: v, settings, provider }).load();
  return { v, agents, provider };
}

test('a run proposes a diff and nothing is written until accepted', async () => {
  const { v, agents } = await setup({ 'Note.md': 'first line here. more.\n' });
  const run = await agents.start({ action: 'summarize', path: 'Note.md' });
  assert.equal(run.status, 'running');
  await agents.idle();
  const ready = agents.get(run.id);
  assert.equal(ready.status, 'ready');
  assert.equal(ready.changes.length, 1);
  assert.ok(ready.changes[0].stats.added > 0);
  assert.equal((await v.read('Note.md')).content, 'first line here. more.\n');
  const done = await agents.decide(run.id, 0, 'accept');
  assert.equal(done.status, 'applied');
  assert.match((await v.read('Note.md')).content, /^> \*\*Summary:\*\* first line here\./);
});

test('rejecting leaves the note alone', async () => {
  const { v, agents } = await setup({ 'Note.md': 'hello\n' });
  const run = await agents.start({ action: 'rewrite', path: 'Note.md' });
  await agents.idle();
  const r = await agents.decide(run.id, 'all', 'reject');
  assert.equal(r.status, 'rejected');
  assert.equal((await v.read('Note.md')).content, 'hello\n');
});

test('editing the note after the agent read it is a conflict unless forced', async () => {
  const { v, agents } = await setup({ 'Note.md': 'hello\n' });
  const run = await agents.start({ action: 'rewrite', path: 'Note.md' });
  await agents.idle();
  await v.write('Note.md', 'user typed more\n');
  let r = await agents.decide(run.id, 0, 'accept');
  assert.equal(r.changes[0].status, 'conflict');
  assert.equal((await v.read('Note.md')).content, 'user typed more\n');
  r = await agents.decide(run.id, 0, 'accept', { force: true });
  assert.equal(r.status, 'applied');
});

test('tasks run creates a new note and links it', async () => {
  const { v, agents } = await setup({ 'Plan.md': '- need to call Sam\n- nice weather\n' });
  const run = await agents.start({ action: 'tasks', path: 'Plan.md' });
  await agents.idle();
  const r = agents.get(run.id);
  assert.deepEqual(r.changes.map((c) => [c.path, c.action]), [['Tasks - Plan.md', 'create'], ['Plan.md', 'update']]);
  await agents.decide(run.id, 'all', 'accept');
  assert.match((await v.read('Tasks - Plan.md')).content, /- \[ \] need to call Sam/);
  const note = await v.note('Plan.md');
  assert.equal(note.backlinks[0].path, 'Tasks - Plan.md');
});

test('unsafe paths from the model are dropped', async () => {
  const provider = {
    name: 'fake',
    async generate() {
      return { summary: 's', changes: [
        { path: '../escape.md', action: 'create', content: 'x' },
        { path: '.phyllon/runs.json', action: 'update', content: 'x' },
        { path: 'Fine', action: 'create', content: 'ok' },
      ] };
    },
  };
  const { agents } = await setup({ 'Note.md': 'n' }, provider);
  const run = await agents.start({ action: 'ask', path: 'Note.md', instruction: 'go' });
  await agents.idle();
  assert.deepEqual(agents.get(run.id).changes.map((c) => c.path), ['Fine.md']);
});

test('model failures mark the run failed with the message', async () => {
  const { agents } = await setup({ 'Note.md': 'n' });
  const run = await agents.start({ action: 'ask', path: 'Note.md', instruction: 'MOCK_FAIL please' });
  await agents.idle();
  const r = agents.get(run.id);
  assert.equal(r.status, 'failed');
  assert.match(r.error, /Mock failure/);
});

test('without a provider, AI actions need setup but local actions work', async () => {
  const { v, agents } = await setup({ 'Atlas.md': 'a', 'Log.md': 'met about atlas today' }, null);
  await assert.rejects(agents.start({ action: 'rewrite', path: 'Atlas.md' }), (e) => e.status === 412);
  await assert.rejects(agents.send('Atlas.md', 'hi'), (e) => e.status === 412);
  const run = await agents.start({ action: 'link-mention', path: 'Log.md', extra: { title: 'Atlas' } });
  await agents.idle();
  await agents.decide(run.id, 0, 'accept');
  assert.equal((await v.read('Log.md')).content, 'met about [[Atlas|atlas]] today\n');
});

test('chat keeps a thread per note and turns edit requests into reviewable runs', async () => {
  const { agents } = await setup({ 'Note.md': 'hello world\n' });
  let t = await agents.send('Note.md', 'What is this?');
  assert.equal(t.messages.length, 2);
  assert.equal(t.messages[1].runId, undefined);
  t = await agents.send('Note.md', 'add a closing line');
  const runId = t.messages[3].runId;
  assert.ok(runId);
  assert.equal(agents.get(runId).status, 'ready');
  assert.equal((await agents.chat('Note.md')).messages.length, 4);
  await agents.clearChat('Note.md');
  assert.equal((await agents.chat('Note.md')).messages.length, 0);
});

test('background suggestions run after a change and only offer existing notes', async () => {
  const { v, agents } = await setup({
    'Garden Planning.md': 'We should talk to the Composting group and read Seeds. This is long enough to analyse.',
    'Composting.md': 'c',
    'Seeds.md': 's',
  });
  agents.noteChanged('Garden Planning.md', (await v.read('Garden Planning.md')).content, 5);
  assert.equal(agents.suggestionsFor('Garden Planning.md').status, 'pending');
  await new Promise((r) => setTimeout(r, 30));
  await agents.idle();
  const s = agents.suggestionsFor('Garden Planning.md');
  assert.equal(s.status, 'ready');
  assert.deepEqual(s.links.map((l) => l.title).sort(), ['Composting', 'Seeds']);
  assert.deepEqual(s.tags, ['garden', 'planning']);
});

test('apply-suggestions builds a reviewable change without AI', async () => {
  const { v, agents } = await setup({ 'A.md': 'body #x\n', 'B.md': 'b' }, null);
  const run = await agents.start({ action: 'apply-suggestions', path: 'A.md', extra: { tags: ['x', 'new'], links: ['B'] } });
  await agents.idle();
  await agents.decide(run.id, 0, 'accept');
  assert.equal((await v.read('A.md')).content, 'body #x\n\n## Related\n\n- [[B]]\n\n#new\n');
});

test('runs survive a restart; in-flight ones are marked failed', async () => {
  const { v, agents } = await setup({ 'Note.md': 'n' });
  const slow = new MockProvider({ delayMs: 200 });
  agents.provider = slow;
  await agents.start({ action: 'rewrite', path: 'Note.md' });
  const again = await new Agents({ vault: v, settings: agents.settings, provider: slow }).load();
  assert.equal(again.list()[0].status, 'failed');
  await agents.idle();
  const raw = JSON.parse(await fs.readFile(path.join(v.root, '.phyllon', 'runs.json'), 'utf8'));
  assert.equal(raw.length, 1);
});
