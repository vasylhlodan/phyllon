#!/usr/bin/env node
// A stand-in for the `claude` CLI, for tests. Speaks just enough of
// `claude -p --output-format stream-json` and `claude auth status`, and edits files in cwd
// the way the real agent would with its Edit/Write tools.
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const env = process.env;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');

if (env.FAKE_CLAUDE_LOG) fs.appendFileSync(env.FAKE_CLAUDE_LOG, JSON.stringify({ argv, cwd: process.cwd(), hasApiKey: !!env.ANTHROPIC_API_KEY, hasNested: !!env.CLAUDECODE }) + '\n');

if (argv[0] === '--version') { console.log('9.9.9 (Claude Code)'); process.exit(0); }
if (argv[0] === 'auth' && argv[1] === 'status') {
  // FAKE_CLAUDE_LOGIN_DIR: only logged in when run with that CLAUDE_CONFIG_DIR (a login that lives in a custom folder).
  const real = (p) => { try { return fs.realpathSync(p); } catch { return p; } };
  const dirOk = !env.FAKE_CLAUDE_LOGIN_DIR || (env.CLAUDE_CONFIG_DIR && real(env.CLAUDE_CONFIG_DIR) === real(env.FAKE_CLAUDE_LOGIN_DIR));
  const loggedIn = env.FAKE_CLAUDE_LOGGED_IN !== '0' && dirOk;
  console.log(JSON.stringify(loggedIn ? { loggedIn, authMethod: 'claude.ai', subscriptionType: 'max', configDirectory: env.CLAUDE_CONFIG_DIR || '~/.claude' } : { loggedIn }));
  process.exit(loggedIn ? 0 : 1);
}

let prompt = '';
for await (const c of process.stdin) prompt += c;
const delay = /FAKE_SLOW/.test(prompt) ? 8000 : Number(env.FAKE_CLAUDE_DELAY_MS || 0);
const sid = 'fake-session';
const say = (text) => out({ type: 'assistant', message: { content: [{ type: 'text', text }] }, session_id: sid });
const tool = (name, input) => out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name, input }] }, session_id: sid });
const delta = (text) => out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } }, session_id: sid });
const finish = (result, isError = false) => {
  out({ type: 'result', subtype: isError ? 'error' : 'success', is_error: isError, result, duration_ms: 5, num_turns: 2, total_cost_usd: 0, session_id: sid });
  process.exit(isError ? 1 : 0);
};

out({ type: 'system', subtype: 'init', cwd: process.cwd(), model: 'fake-sonnet', claude_code_version: '9.9.9', session_id: sid });
if (prompt.includes('FAKE_FAIL')) finish('Something went wrong in the fake agent', true);
if (prompt.includes('FAKE_NOT_LOGGED_IN')) finish('Not logged in · Please run /login', true);

if (prompt.includes('Reply with ONLY a JSON')) {
  const title = (prompt.match(/<current_note path="[^"]*" title="([^"]*)"/) || [])[1] || '';
  const json = JSON.stringify({ tags: [title.toLowerCase().split(/\W+/)[0] || 'note', 'fake'], links: [] });
  delta(json.slice(0, 10)); delta(json.slice(10));
  say(json);
  finish(json);
}

const notePath = (prompt.match(/<current_note path="([^"]*)"/) || [])[1];
const noteTitle = (prompt.match(/<current_note path="[^"]*" title="([^"]*)"/) || [])[1];
const read = (p) => fs.readFileSync(path.join(process.cwd(), p), 'utf8');
const write = (p, c) => { fs.mkdirSync(path.dirname(path.join(process.cwd(), p)), { recursive: true }); fs.writeFileSync(path.join(process.cwd(), p), c); };

delta('Looking at the note');
await sleep(delay);
tool('Read', { file_path: path.join(process.cwd(), notePath) });
const content = read(notePath);
let reply;
if (/FAKE_NOOP/.test(prompt)) {
  reply = 'Nothing to change.';
} else if (prompt.includes('<user_message>')) {
  const msg = prompt.split('<user_message>')[1].split('</user_message>')[0].trim();
  if (/\b(add|append)\b/i.test(msg)) {
    tool('Edit', { file_path: path.join(process.cwd(), notePath) });
    write(notePath, content.replace(/\s+$/, '') + `\n\n- ${msg}\n`);
    reply = 'Done, I appended that to the note.';
  } else {
    reply = `The note "${noteTitle}" has ${content.split(/\s+/).filter(Boolean).length} words.`;
  }
} else if (prompt.includes('> **Summary:**')) {
  tool('Edit', { file_path: path.join(process.cwd(), notePath) });
  write(notePath, `> **Summary:** fake summary\n\n${content}`);
  reply = 'Added a summary at the top.';
} else if (prompt.includes('Turn the action items')) {
  tool('Write', { file_path: path.join(process.cwd(), `Tasks - ${noteTitle}.md`) });
  write(`Tasks - ${noteTitle}.md`, `# Tasks - ${noteTitle}\n\n- [ ] first\n`);
  write(notePath, content.replace(/\s+$/, '') + `\n\nTasks: [[Tasks - ${noteTitle}]]\n`);
  reply = 'Created a task note and linked it.';
} else {
  tool('Edit', { file_path: path.join(process.cwd(), notePath) });
  write(notePath, content.replace(/\s+$/, '') + '\n\n> Edited by fake claude\n');
  reply = 'Appended a line.';
}
await sleep(delay);
say(reply);
finish(reply);
