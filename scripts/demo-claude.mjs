#!/usr/bin/env node
// A stand-in for `claude` used only to make marketing screenshots: it answers like a polished rewrite agent.
// PHYLLON_DEMO_REWRITES points at a JSON file { "<note title>": "<new text>" }.
import fs from 'node:fs';
import path from 'node:path';
const argv = process.argv.slice(2);
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (argv[0] === '--version') { console.log('2.1.0 (Claude Code)'); process.exit(0); }
if (argv[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max' })); process.exit(0); }
let prompt = ''; for await (const c of process.stdin) prompt += c;
const sid = 's';
const say = (text) => out({ type: 'assistant', message: { content: [{ type: 'text', text }] }, session_id: sid });
out({ type: 'system', subtype: 'init', cwd: process.cwd(), model: 'sonnet', session_id: sid });
if (prompt.includes('Reply with ONLY a JSON')) { const j = '{"tags":[],"links":[]}'; say(j); out({ type: 'result', subtype: 'success', is_error: false, result: j, session_id: sid }); process.exit(0); }
const p = (prompt.match(/<current_note path="([^"]*)"/) || [])[1];
const title = (prompt.match(/<current_note path="[^"]*" title="([^"]*)"/) || [])[1];
const rewrites = JSON.parse(fs.readFileSync(process.env.PHYLLON_DEMO_REWRITES, 'utf8'));
await sleep(600);
out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name: 'Read', input: { file_path: path.join(process.cwd(), p) } }] }, session_id: sid });
await sleep(600);
out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't2', name: 'Edit', input: { file_path: path.join(process.cwd(), p) } }] }, session_id: sid });
if (rewrites[title]) fs.writeFileSync(path.join(process.cwd(), p), rewrites[title]);
const reply = 'Reorganised the note into decisions, actions and next steps, and fixed the typos.';
say(reply);
out({ type: 'result', subtype: 'success', is_error: false, result: reply, session_id: sid });
