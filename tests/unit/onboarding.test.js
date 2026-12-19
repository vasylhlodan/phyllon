import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../server/app.js';
import { Settings, CONSENT_VERSION } from '../../server/ai/settings.js';
import { loginCommand, openLoginTerminal, shq } from '../../server/ai/terminal.js';
import { aiPhase, aiPill, onboardingHtml } from '../../public/onboarding.js';
import { tmpDir } from './helpers.js';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'fake-claude.mjs');

async function start(env = {}, opts = {}) {
  const dir = await tmpDir();
  const home = path.join(dir, 'home');
  await fs.mkdir(home, { recursive: true });
  const full = { ...process.env, CLAUDE_CONFIG_DIR: '', HOME: home, PHYLLON_CLAUDE_BIN: FAKE, PHYLLON_TERMINAL: 'off', ...env };
  const app = await createApp({ vaultDir: path.join(dir, 'vault'), configDir: path.join(dir, 'cfg'), ai: 'auto', env: full, ...opts });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (method, url, body) => {
    const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return { ...app, call, dir, home, close: () => new Promise((r) => { app.server.closeAllConnections?.(); app.server.close(r); }) };
}

test('consent: Claude Code never runs before the person allows it, and can be taken back', async () => {
  const a = await start();
  try {
    let s = (await a.call('GET', '/api/ai/status')).body;
    assert.equal(s.claude.installed, true);
    assert.equal(s.claude.loggedIn, true);
    assert.equal(s.consent, false);
    assert.equal(s.configured, false, 'logged in is not enough');
    assert.equal(s.usesClaudeCode, true);
    const blocked = await a.call('POST', '/api/agents/runs', { action: 'rewrite', path: 'Welcome.md' });
    assert.equal(blocked.status, 412);
    assert.match(blocked.body.error, /permission|not set up/i);

    s = (await a.call('POST', '/api/ai/consent', { granted: true })).body;
    assert.equal(s.consent, true);
    assert.equal(s.configured, true);
    assert.ok(s.consentAt);
    const saved = JSON.parse(await fs.readFile(a.settings.file, 'utf8'));
    assert.equal(saved.aiConsent.version, CONSENT_VERSION);
    const run = await a.call('POST', '/api/agents/runs', { action: 'rewrite', path: 'Welcome.md' });
    assert.equal(run.status, 200);

    s = (await a.call('POST', '/api/ai/consent', { granted: false })).body;
    assert.equal(s.consent, false);
    assert.equal(s.configured, false);
  } finally { await a.close(); }
});

test('consent is per version: a new scope asks again', async () => {
  const dir = await tmpDir();
  await fs.writeFile(path.join(dir, 'settings.json'), JSON.stringify({ aiConsent: { version: CONSENT_VERSION - 1, at: 'old' } }));
  const s = await new Settings(dir, {}).load();
  assert.equal(s.aiConsent, false);
  await s.update({ aiConsent: true });
  assert.equal(s.aiConsent, true);
});

test('mock and API-key backends are not gated by Claude Code consent', async () => {
  const a = await start({}, { ai: 'mock' });
  try {
    const s = (await a.call('GET', '/api/ai/status')).body;
    assert.equal(s.configured, true);
    assert.equal(s.usesClaudeCode, false);
  } finally { await a.close(); }
});

test('finds a login that lives in a custom config folder (like an Orca profile)', async () => {
  const dir = await tmpDir();
  const home = path.join(dir, 'home');
  const profile = path.join(home, 'Library', 'Application Support', 'orca', 'claude-profiles', 'p1', 'home');
  await fs.mkdir(profile, { recursive: true });
  await fs.writeFile(path.join(profile, '.claude.json'), '{}');
  await fs.mkdir(path.join(home, '.claude'), { recursive: true });
  await fs.writeFile(path.join(home, '.claude', '.claude.json'), '{}');
  const a = await start({ HOME: home, FAKE_CLAUDE_LOGIN_DIR: profile });
  try {
    const s = (await a.call('GET', '/api/ai/status')).body;
    assert.equal(s.claude.loggedIn, false, 'default folder is not logged in');
    const { logins } = (await a.call('POST', '/api/ai/discover')).body;
    const real = await fs.realpath(profile);
    assert.deepEqual(logins.filter((l) => l.loggedIn).map((l) => l.dir), [real]);
    assert.equal(logins.length, 2);
    // Using it: the setting is stored and the next check passes.
    const after = (await a.call('PUT', '/api/ai/settings', { claudeConfigDir: real })).body;
    assert.equal(after.claude.loggedIn, true);
    assert.equal(after.claudeConfigDir, real);
  } finally { await a.close(); }
});

test('login terminal: command is quoted, and macOS gets a .command file handed to Terminal', async () => {
  assert.equal(shq("it's"), `'it'\\''s'`);
  assert.equal(loginCommand({}), 'claude auth login');
  assert.equal(loginCommand({ bin: '/usr/local/bin/claude', configDir: "/a b/c'd" }), `export CLAUDE_CONFIG_DIR='/a b/c'\\''d'; '/usr/local/bin/claude' auth login`);
  const calls = [];
  const run = (cmd, args) => { calls.push([cmd, ...args]); return { on: (ev, cb) => ev === 'close' && setImmediate(() => cb(0)) }; };
  const dir = await tmpDir();
  const r = await openLoginTerminal({ bin: '/x/claude', configDir: '/cfg', platform: 'darwin', run, dir });
  assert.equal(r.opened, true);
  assert.deepEqual(calls[0].slice(0, 3), ['open', '-a', 'Terminal']);
  const script = await fs.readFile(calls[0][3], 'utf8');
  assert.match(script, /CLAUDE_CONFIG_DIR='\/cfg'/);
  assert.match(script, /auth login/);
  assert.ok(((await fs.stat(calls[0][3])).mode & 0o100) !== 0, 'executable');
  const other = await openLoginTerminal({ platform: 'linux', run, dir });
  assert.equal(other.opened, false);
  assert.equal(calls.length, 1);
});

test('vault images are served from inside the vault only', async () => {
  const a = await start();
  try {
    await fs.mkdir(path.join(a.vault.root, 'pics'));
    await fs.mkdir(path.join(a.vault.root, '.hidden'));
    await fs.writeFile(path.join(a.vault.root, 'pics', 'a.png'), Buffer.from([137, 80, 78, 71]));
    await fs.writeFile(path.join(a.vault.root, '.hidden', 'b.png'), 'x');
    await fs.writeFile(path.join(a.vault.root, 'secret.txt'), 'nope');
    const addr = a.server.address();
    const get = (p) => fetch(`http://127.0.0.1:${addr.port}${p}`);
    const ok = await get('/vault-file/pics/a.png');
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('content-type'), 'image/png');
    for (const p of ['/vault-file/secret.txt', '/vault-file/.hidden/b.png', '/vault-file/pics/missing.png', '/vault-file/..%2Fpackage.json', '/vault-file/pics/%2e%2e/%2e%2e/x.png']) {
      assert.equal((await get(p)).status, 404, p);
    }
    await fs.symlink('/etc/hosts', path.join(a.vault.root, 'pics', 'link.png'));
    assert.equal((await get('/vault-file/pics/link.png')).status, 404);
  } finally { await a.close(); }
});

test('onboarding screen: phases, pill text and what each state offers', () => {
  const base = { usesClaudeCode: true, pinned: false, choice: 'claude-code', claudeModel: 'sonnet', terminalSupported: true, loginCommand: 'claude auth login', configured: false, consent: false };
  const missing = { ...base, claude: { installed: false } };
  const loggedOut = { ...base, claude: { installed: true, loggedIn: false, version: '2.1', path: '/usr/local/bin/claude' } };
  const noConsent = { ...base, claude: { installed: true, loggedIn: true, version: '2.1', path: '/x/claude', plan: 'max' } };
  const ready = { ...noConsent, consent: true, configured: true, provider: 'claude-code', consentAt: '2026-01-02T00:00:00Z' };
  assert.equal(aiPhase(missing), 'no-install');
  assert.equal(aiPhase(loggedOut), 'no-login');
  assert.equal(aiPhase(noConsent), 'no-consent');
  assert.equal(aiPhase(ready), 'ready');
  assert.equal(aiPhase({ ...base, pinned: true }), 'other');
  assert.deepEqual([missing, loggedOut, noConsent, ready].map((a) => aiPill(a).label), ['Claude Code not found', 'Claude Code: log in', 'Claude Code: allow', 'Claude Code · sonnet']);
  assert.equal(aiPill(ready).tone, 'on');

  const h1 = onboardingHtml(missing);
  assert.match(h1, /not installed/);
  assert.match(h1, /data-ob="allow" disabled/);
  const h2 = onboardingHtml(loggedOut, { logins: [{ dir: '/Users/me/Library/orca/home', loggedIn: true, plan: 'max' }, { dir: '/Users/me/.claude', loggedIn: false }] });
  assert.match(h2, /Open Terminal to log in/);
  assert.match(h2, /Choose config folder/);
  assert.match(h2, /data-ob="use-login" data-dir="\/Users\/me\/Library\/orca\/home"/);
  assert.doesNotMatch(h2, /data-dir="\/Users\/me\/.claude"/);
  assert.match(h2, /data-ob="allow" disabled/);
  assert.doesNotMatch(onboardingHtml({ ...loggedOut, terminalSupported: false }), /Open Terminal to log in/);
  const h3 = onboardingHtml(noConsent);
  assert.match(h3, /Allow &amp; use Claude Code/);
  assert.doesNotMatch(h3, /data-ob="allow" disabled/);
  for (const h of [h1, h2, h3]) {
    assert.match(h, /scratch copy/i);
    assert.match(h, /Read, Edit, Write/);
    assert.match(h, /your Claude subscription/);
  }
  const h4 = onboardingHtml(ready);
  assert.match(h4, /data-ob="done"/);
  assert.match(h4, /Take permission back/);
  // Paths from disk are escaped.
  assert.doesNotMatch(onboardingHtml({ ...noConsent, claude: { ...noConsent.claude, path: '/x/<img onerror=1>' } }), /<img/);
});
