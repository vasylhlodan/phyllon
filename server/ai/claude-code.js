// Claude Code backend: runs the locally installed `claude` CLI headless, so AI uses
// the user's own Claude Code login (their subscription) and no API key.
//
// Edits never touch the vault directly. Each run gets a scratch copy of the vault's
// notes as its working directory; the agent edits files there with its normal tools,
// and we diff scratch against the originals to build the change set the user reviews.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AIError } from './providers.js';

const EXTRA_DIRS = () => [
  path.join(os.homedir(), '.local', 'bin'),
  path.join(os.homedir(), '.claude', 'local'),
  path.join(os.homedir(), '.npm-global', 'bin'),
  path.join(os.homedir(), '.bun', 'bin'),
  '/opt/homebrew/bin',
  '/usr/local/bin',
];

const children = new Set();
const killAll = () => { for (const c of children) try { c.kill('SIGTERM'); } catch {} };
process.on('exit', killAll);

async function isExecutable(file) {
  try {
    const st = await fs.stat(file);
    if (!st.isFile()) return false;
    await fs.access(file, 1 /* X_OK */);
    return true;
  } catch {
    return false;
  }
}

/** Find the claude binary. GUI apps start with a bare PATH, so also look in the usual install spots. */
export async function findClaude({ configured, env = process.env } = {}) {
  const candidates = [];
  if (configured && !env.PHYLLON_CLAUDE_BIN) candidates.push(configured);
  // An explicit override is exact: no falling back to some other claude (used by tests and wrappers).
  if (env.PHYLLON_CLAUDE_BIN) return (await isExecutable(env.PHYLLON_CLAUDE_BIN)) ? env.PHYLLON_CLAUDE_BIN : null;
  for (const d of (env.PATH || '').split(path.delimiter).filter(Boolean)) candidates.push(path.join(d, 'claude'));
  for (const d of EXTRA_DIRS()) candidates.push(path.join(d, 'claude'));
  for (const c of candidates) if (await isExecutable(c)) return c;
  return null;
}

/** Environment for the child: never let an API key (or a parent Claude session) steer it away from the login. */
export function childEnv(env = process.env, { configDir } = {}) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (/^ANTHROPIC_(API_KEY|AUTH_TOKEN)$/.test(k)) continue;
    if (/^(CLAUDECODE|CLAUDE_PID|CLAUDE_AGENT_SDK_VERSION)$/.test(k)) continue;
    if (/^CLAUDE_CODE_(ENTRYPOINT|EXECPATH|SESSION_|CHILD_|MESSAGING_|EMIT_|ARTIFACT)/.test(k)) continue;
    out[k] = v;
  }
  const dirs = [...(env.PATH || '').split(path.delimiter).filter(Boolean), ...EXTRA_DIRS()];
  out.PATH = [...new Set(dirs)].join(path.delimiter);
  if (configDir) out.CLAUDE_CONFIG_DIR = configDir; // log in from a non-default Claude Code profile
  return out;
}

/** Run a short command and collect its output. */
function exec(bin, args, { timeoutMs = 15000, env, cwd } = {}) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let child;
    try {
      child = spawn(bin, args, { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      return resolve({ code: -1, out, err: e.message });
    }
    const t = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => { clearTimeout(t); resolve({ code: -1, out, err: err || e.message }); });
    child.on('close', (code) => { clearTimeout(t); resolve({ code, out, err }); });
  });
}

/** Walk a vault and return { relPath: content } for every .md file (hidden folders skipped). */
export async function readNotes(root) {
  const out = new Map();
  async function walk(dir, rel) {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(path.join(dir, e.name), r);
      else if (e.isFile() && e.name.toLowerCase().endsWith('.md')) out.set(r, await fs.readFile(path.join(dir, e.name), 'utf8'));
    }
  }
  await walk(root, '');
  return out;
}

/** Copy the notes into a fresh temp dir. Returns the dir and the original contents. */
export async function makeScratch(root) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'phyllon-run-'));
  const base = await readNotes(root);
  for (const [rel, content] of base) {
    const dest = path.join(dir, rel);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, content);
  }
  return { dir: await fs.realpath(dir), base };
}

/** Compare the scratch dir with the originals: changed and new notes become changes. */
export async function collectChanges(dir, base) {
  const after = await readNotes(dir);
  const changes = [];
  for (const [rel, content] of after) {
    const before = base.get(rel);
    if (before === content) continue;
    changes.push({ path: rel, action: before === undefined ? 'create' : 'update', content, base: before === undefined ? null : before });
  }
  return changes.sort((a, b) => a.path.localeCompare(b.path));
}

function describeTool(block, cwd) {
  const i = block.input || {};
  const rel = (p) => (p ? String(p).replace(cwd + path.sep, '').replace(cwd, '.') : '');
  switch (block.name) {
    case 'Read': return `Reading ${rel(i.file_path)}`;
    case 'Edit': return `Editing ${rel(i.file_path)}`;
    case 'Write': return `Writing ${rel(i.file_path)}`;
    case 'Glob': return `Listing ${i.pattern || 'files'}`;
    case 'Grep': return `Searching for “${i.pattern || ''}”`;
    default: return `Using ${block.name}`;
  }
}

export class ClaudeCodeProvider {
  name = 'claude-code';
  ready = null; // null = not checked yet, true / false afterwards
  info = { installed: null };

  constructor(settings, { vaultRoot, env = process.env, timeoutMs = Number(env.PHYLLON_CLAUDE_TIMEOUT_MS || 600000) } = {}) {
    this.settings = settings;
    this.vaultRoot = vaultRoot;
    this.env = env;
    this.timeoutMs = timeoutMs;
    this.checkedAt = 0;
    this.inflight = null;
  }

  #env() {
    return childEnv(this.env, { configDir: this.settings.claudeConfigDir });
  }

  /** Claude Code only runs on notes after the person has said yes (see the AI setup screen). */
  get consented() {
    return this.settings.aiConsent;
  }

  get problem() {
    return this.ready === false ? this.info.problem : null;
  }

  /** Is `claude` installed and logged in? Cached for `maxAge` ms. */
  async check({ maxAge = 0 } = {}) {
    if (this.inflight) return this.inflight;
    if (maxAge && this.ready !== null && Date.now() - this.checkedAt < maxAge) return this.info;
    this.inflight = this.#check().finally(() => { this.inflight = null; });
    return this.inflight;
  }

  async #check() {
    const env = this.#env();
    const bin = await findClaude({ configured: this.settings.claudePath, env: this.env });
    let info;
    if (!bin) {
      info = {
        installed: false, loggedIn: false,
        problem: 'Claude Code is not installed. Install it from claude.com/claude-code, run `claude` once in a terminal to log in, then check again.',
      };
    } else {
      const v = await exec(bin, ['--version'], { env });
      const version = v.code === 0 ? v.out.trim().split('\n')[0] : null;
      if (!version) {
        info = { installed: false, path: bin, loggedIn: false, problem: `Found ${bin} but it did not run (${(v.err || v.out || 'no output').trim().slice(0, 200)}).` };
      } else {
        const a = await exec(bin, ['auth', 'status'], { env });
        let auth = null;
        try { auth = JSON.parse(a.out); } catch {}
        // Old CLIs have no `auth status`: don't block, the first run will say if login is missing.
        const loggedIn = auth ? !!auth.loggedIn : null;
        info = {
          installed: true, path: bin, version, loggedIn,
          authMethod: auth?.authMethod || null,
          configDir: auth?.configDirectory || null,
          plan: auth?.subscriptionType || null,
          problem: loggedIn === false ? 'Claude Code is installed but not logged in. Run `claude` in a terminal, use /login, then check again.' : null,
        };
      }
    }
    this.info = info;
    this.ready = info.installed && info.loggedIn !== false;
    this.checkedAt = Date.now();
    return info;
  }

  /**
   * Look for Claude Code logins in other config folders: a Dock app does not inherit the CLAUDE_CONFIG_DIR a
   * terminal (or Orca) sets. Returns every folder that exists, with whether `claude auth status` says it is logged in.
   */
  async discover() {
    const bin = this.info.path || (await findClaude({ configured: this.settings.claudePath, env: this.env }));
    if (!bin) return [];
    const home = this.env.HOME || os.homedir();
    const cands = [this.env.CLAUDE_CONFIG_DIR, path.join(home, '.claude'), path.join(home, '.config', 'claude')];
    const profiles = path.join(home, 'Library', 'Application Support', 'orca', 'claude-profiles');
    try {
      for (const e of await fs.readdir(profiles, { withFileTypes: true })) {
        if (e.isDirectory()) cands.push(path.join(profiles, e.name, 'home'), path.join(profiles, e.name));
      }
    } catch {}
    const dirs = [];
    for (const c of [...new Set(cands.filter(Boolean))]) {
      try {
        const st = await fs.stat(c);
        if (!st.isDirectory()) continue;
        // A config folder has a .claude.json (or credentials); skip look-alike folders.
        const names = await fs.readdir(c);
        if (names.some((n) => n === '.claude.json' || n === '.credentials.json' || n === 'settings.json')) dirs.push(await fs.realpath(c));
      } catch {}
    }
    const uniq = [...new Set(dirs)];
    return Promise.all(uniq.map(async (dir) => {
      const r = await exec(bin, ['auth', 'status'], { env: childEnv(this.env, { configDir: dir }), timeoutMs: 10000 });
      let a = null;
      try { a = JSON.parse(r.out); } catch {}
      return { dir, loggedIn: !!a?.loggedIn, authMethod: a?.authMethod || null, plan: a?.subscriptionType || null, current: dir === (this.info.configDir || '') || dir === this.settings.claudeConfigDir };
    }));
  }

  /** Throw a friendly error if the CLI isn't usable. */
  async ensureReady() {
    if (!this.consented) throw new AIError('Phyllon needs your permission before it runs Claude Code on your notes. Open the AI status (top right) to review and allow it.', 412);
    const info = await this.check({ maxAge: 30000 });
    if (!this.ready) throw new AIError(info.problem || 'Claude Code is not available.', 412);
  }

  async generate(req) {
    await this.ensureReady();
    const { task } = req;
    if (task === 'suggest') return this.#suggest(req);
    return this.#agentRun(req);
  }

  #args({ tools, extraSystem }) {
    const args = [
      '-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--no-session-persistence', '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands',
      '--tools', tools,
      '--permission-mode', 'acceptEdits',
      '--effort', this.settings.effort,
    ];
    if (tools) args.push('--allowedTools', tools);
    const model = this.settings.claudeModel;
    if (model) args.push('--model', model);
    if (extraSystem) args.push('--append-system-prompt', extraSystem);
    return args;
  }

  async #agentRun({ files, task, messages, onEvent, signal }) {
    const { dir, base } = await makeScratch(this.vaultRoot);
    try {
      const prompt = task === 'chat' ? chatPrompt(messages, files.prompt) : files.prompt;
      const run = await this.#spawn({
        args: this.#args({ tools: 'Read,Edit,Write,Glob,Grep', extraSystem: files.system }),
        cwd: dir, prompt, onEvent, signal,
      });
      const changes = await collectChanges(dir, base);
      const text = run.text.trim();
      if (task === 'chat') {
        return {
          reply: text || (changes.length ? 'I prepared an edit for you to review.' : 'Done.'),
          proposal: changes.length ? { summary: firstLines(text) || 'Edits proposed from chat.', changes } : null,
        };
      }
      return { summary: firstLines(text) || (changes.length ? 'Edited the note.' : 'No changes needed.'), changes };
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }

  async #suggest({ files, schema, onEvent, signal }) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'phyllon-run-'));
    try {
      const run = await this.#spawn({
        args: this.#args({ tools: '', extraSystem: files.system }),
        cwd: dir, prompt: `${files.prompt}\n\nReply with ONLY a JSON object: {"tags": string[], "links": [{"title": string, "reason": string}]}. No prose, no code fence.`,
        onEvent, signal,
      });
      const m = run.text.match(/\{[\s\S]*\}/);
      if (!m) throw new AIError('Claude Code returned an answer that could not be parsed.');
      try {
        return schema.parse(JSON.parse(m[0]));
      } catch {
        throw new AIError('Claude Code returned an answer that could not be parsed.');
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }

  /** Spawn claude, feed the prompt on stdin, stream events, resolve with the final text. */
  #spawn({ args, cwd, prompt, onEvent = () => {}, signal }) {
    return new Promise((resolve, reject) => {
      const bin = this.info.path;
      if (signal?.aborted) return reject(new AIError('Cancelled', 499));
      const child = spawn(bin, args, { cwd, env: this.#env(), stdio: ['pipe', 'pipe', 'pipe'] });
      children.add(child);
      let buf = '';
      let stderr = '';
      let text = '';
      let final = null;
      let killedBy = null;
      const finish = (fn) => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); children.delete(child); fn(); };
      const onAbort = () => { killedBy = 'cancel'; child.kill('SIGTERM'); };
      const timer = setTimeout(() => { killedBy = 'timeout'; child.kill('SIGTERM'); }, this.timeoutMs);
      signal?.addEventListener('abort', onAbort);

      const handle = (line) => {
        let ev;
        try { ev = JSON.parse(line); } catch { return; }
        if (ev.type === 'system' && ev.subtype === 'init') {
          onEvent({ kind: 'status', text: `Claude Code ${ev.claude_code_version || ''} · ${ev.model || 'default model'}`.trim() });
        } else if (ev.type === 'stream_event') {
          const d = ev.event?.delta;
          if (ev.event?.type === 'content_block_delta' && d?.type === 'text_delta' && d.text) onEvent({ kind: 'delta', text: d.text });
        } else if (ev.type === 'assistant') {
          for (const b of ev.message?.content || []) {
            if (b.type === 'text' && b.text) { text = b.text; onEvent({ kind: 'text', text: b.text }); }
            else if (b.type === 'tool_use') onEvent({ kind: 'tool', text: describeTool(b, cwd) });
          }
        } else if (ev.type === 'result') {
          final = ev;
        }
      };

      child.stdout.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) { handle(buf.slice(0, i)); buf = buf.slice(i + 1); }
      });
      child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
      child.stdin.on('error', () => {});
      child.stdin.end(prompt);
      child.on('error', (e) => finish(() => reject(new AIError(`Could not start Claude Code: ${e.message}`))));
      child.on('close', (code) => finish(() => {
        if (buf.trim()) handle(buf);
        if (killedBy === 'cancel') return reject(new AIError('Cancelled', 499));
        if (killedBy === 'timeout') return reject(new AIError('Claude Code took too long and was stopped.', 504));
        const out = final?.result ?? text;
        if (final?.is_error || (code !== 0 && !final)) {
          const msg = String(final?.result || stderr || `claude exited with code ${code}`).trim();
          if (/not logged in|\/login|invalid api key|authentication|401/i.test(msg)) {
            this.ready = false;
            this.info = { ...this.info, loggedIn: false, problem: 'Claude Code is not logged in. Run `claude` in a terminal, use /login, then check again.' };
            return reject(new AIError(this.info.problem, 401));
          }
          if (/limit|quota|rate/i.test(msg)) return reject(new AIError(`Claude Code usage limit: ${msg.slice(0, 300)}`, 429));
          return reject(new AIError(`Claude Code failed: ${msg.slice(0, 400)}`));
        }
        onEvent({ kind: 'done', text: '', meta: { durationMs: final?.duration_ms, turns: final?.num_turns, costUsd: final?.total_cost_usd } });
        resolve({ text: out || text, final });
      }));
    });
  }
}

function chatPrompt(messages, last) {
  const earlier = messages.slice(0, -1);
  if (!earlier.length) return last;
  const t = earlier.map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`).join('\n\n');
  return `<conversation_so_far>\n${t}\n</conversation_so_far>\n\n${last}`;
}

function firstLines(text, max = 500) {
  const t = String(text || '').trim();
  return t.length > max ? t.slice(0, max).replace(/\s+\S*$/, '') + '…' : t;
}
