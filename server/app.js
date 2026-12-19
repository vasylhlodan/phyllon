// HTTP API + static file server. No framework: a small router over node:http.
import { migrateConfigDir } from './legacy.js';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { Vault, VaultError } from './vault.js';
import { Settings } from './ai/settings.js';
import { Agents, ACTIONS } from './ai/agents.js';
import { AnthropicProvider, MockProvider, AIError } from './ai/providers.js';
import { ClaudeCodeProvider } from './ai/claude-code.js';
import { seedVault } from './seed.js';
import { openLoginTerminal, loginCommand } from './ai/terminal.js';
import { VaultWatcher } from './watch.js';
import { History } from './history.js';
import { saveAttachment, unusedAttachments, MAX_ATTACHMENT } from './attachments.js';
import { noteToHtml } from './export.js';
import { diffLines, diffStats } from './diff.js';
import { localImages } from './markdown.js';
import { describeLocation, detectCloudFolders, inspectFolder, stateDirFor, migrateLegacyState } from './location.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const excerptOf = (t) => (t.split('\n').map((l) => l.trim()).find(Boolean) || '').replace(/^#+\s*/, '').slice(0, 90);
const PUBLIC = path.join(here, '..', 'public');
const VENDOR = {
  '/vendor/marked.esm.js': path.join(here, '..', 'node_modules', 'marked', 'lib', 'marked.esm.js'),
};
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };

/**
 * Create the app. `ai` may be "auto" (default: the backend chosen in settings, Claude Code unless changed),
 * "claude-code", "anthropic" (API key), "mock", "off", or a provider object (tests).
 */
export async function createApp({ vaultDir, configDir, ai = process.env.PHYLLON_AI || 'auto', seed = true, env = process.env, trash, home, watch = {} } = {}) {
  // Chats and agent runs are kept in app data, per notes folder, so syncing the folder never carries them to another device.
  const cfgDir = configDir || process.env.PHYLLON_CONFIG_DIR || path.join(os.homedir(), '.config', 'phyllon');
  if (!configDir && !process.env.PHYLLON_CONFIG_DIR) migrateConfigDir(cfgDir); // data from the app's earlier name
  const stateDir = stateDirFor(cfgDir, vaultDir);
  const history = new History(path.join(stateDir, 'history'));
  const vault = new Vault(vaultDir, { trash, stateDir, history });
  await vault.ensure();
  await migrateLegacyState(vault.root, stateDir);
  const watcher = new VaultWatcher(vault.root, watch);
  history.cleanup((rel) => vault.exists(rel)).catch(() => {}); // history of notes deleted over a month ago
  if (seed) await seedVault(vault);
  const settings = await new Settings(configDir, env).load();
  settings.defaultProvider = ai === 'anthropic' ? 'api' : 'claude-code';

  const makeProvider = () => {
    if (ai && typeof ai === 'object') return ai;
    if (ai === 'mock') return new MockProvider();
    if (ai === 'off') return null;
    if (settings.provider === 'api') return settings.apiKey ? new AnthropicProvider(settings) : null;
    return claudeProvider;
  };
  const claudeProvider = new ClaudeCodeProvider(settings, { vaultRoot: vault.root, env });
  const agents = await new Agents({ vault, settings, provider: makeProvider(), stateDir }).load();

  const pinnedEnv = ai === 'mock' || ai === 'off' || typeof ai === 'object';
  const aiStatus = async ({ recheck = false } = {}) => {
    const p = agents.provider;
    const claude = p?.name === 'claude-code' || (ai !== 'mock' && ai !== 'off' && typeof ai !== 'object' && settings.provider === 'claude-code')
      ? await claudeProvider.check({ maxAge: recheck ? 0 : 30000 })
      : null;
    return aiState(claude);
  };
  const aiState = (claude) => ({
    configured: agents.configured,
    provider: agents.provider?.name || null,
    choice: typeof ai === 'object' || ai === 'mock' || ai === 'off' ? agents.provider?.name || 'off' : settings.provider,
    pinned: ai === 'mock' || ai === 'off' || typeof ai === 'object', // fixed by the environment, not changeable in settings
    claude,
    claudeModel: settings.claudeModel,
    claudePath: settings.claudePath,
    claudeConfigDir: settings.claudeConfigDir,
    consent: settings.aiConsent,
    consentAt: settings.aiConsentAt,
    usesClaudeCode: agents.provider?.name === 'claude-code' || (!pinnedEnv && settings.provider === 'claude-code'),
    loginCommand: loginCommand({ bin: claudeProvider.info?.path, configDir: settings.claudeConfigDir }),
    terminalSupported: process.platform === 'darwin' && env.PHYLLON_TERMINAL !== 'off',
    maxConcurrent: settings.maxConcurrent,
    model: settings.model,
    effort: settings.effort,
    keySource: agents.provider?.name === 'mock' ? 'mock' : settings.keySource,
    backgroundAgents: agents.backgroundOn,
    actions: Object.entries(ACTIONS).filter(([, a]) => a.ai).map(([id, a]) => ({ id, label: a.label })),
  });

  const routes = [];
  const route = (method, pattern, fn) => routes.push({ method, pattern, fn });

  route('GET', '/api/vault', async () => ({
    name: path.basename(vault.root), root: vault.root, notes: await vault.list(), folders: await vault.folders(), tags: await vault.tags(),
    pinned: await vault.pinned(),
    location: describeLocation(vault.root, { home }),
  }));
  // Where the notes live, and the cloud folders on this computer that could hold them.
  route('GET', '/api/location', async () => ({
    root: vault.root, ...describeLocation(vault.root, { home }), stateDir, cloud: await detectCloudFolders({ home }),
    ...(await inspectFolder(vault.root)),
  }));
  route('POST', '/api/location/inspect', async ({ body }) => ({ ...describeLocation(String(body.dir || ''), { home }), ...(await inspectFolder(String(body.dir || ''))) }));
  // Server-sent events: tells the page when something else changed a note (another device syncing, another app).
  route('GET', '/api/note', async ({ q }) => ({ ...(await vault.note(q.path)), suggestions: agents.suggestionsFor(q.path) }));
  route('POST', '/api/note', async ({ body }) => {
    const n = await vault.create({ title: body.title, folder: body.folder, content: body.content });
    return vault.note(n.path);
  });
  route('PUT', '/api/note', async ({ body }) => {
    const n = await vault.write(body.path, String(body.content ?? ''), { baseMtime: body.baseMtime });
    agents.noteChanged(n.path, n.content);
    return { path: n.path, mtime: n.mtimeMs, tags: n.tags };
  });
  // Delete = move to the Trash. The returned token undoes it.
  route('DELETE', '/api/note', async ({ q }) => ({ ok: true, ...(await vault.trash(q.path, 'note')) }));
  route('DELETE', '/api/folder', async ({ q }) => ({ ok: true, ...(await vault.trash(q.path, 'folder')) }));
  route('POST', '/api/trash/undo', async ({ body }) => {
    const r = await vault.undoTrash(body.token);
    return r;
  });
  route('POST', '/api/folder', async ({ body }) => vault.createFolder({ name: body.name, parent: body.parent }));
  route('POST', '/api/folder/rename', async ({ body }) => {
    const r = await vault.renameFolder(body.path, body.name);
    for (const m of r.moved) await agents.renamed(m.from, m.to);
    return r;
  });
  route('POST', '/api/move', async ({ body }) => {
    const r = await vault.move(body.path, body.folder || '', { kind: body.kind });
    for (const m of r.moved) await agents.renamed(m.from, m.to);
    return r;
  });
  route('POST', '/api/note/duplicate', async ({ body }) => vault.note((await vault.duplicate(body.path)).path));
  route('POST', '/api/note/rename', async ({ body }) => {
    const r = await vault.rename(body.path, body.title);
    if (r.path !== body.path) await agents.renamed(body.path, r.path);
    return r;
  });
  // Pinned notes (kept in phyllon-pins.json in the notes folder, so they sync with the notes).
  route('POST', '/api/pin', async ({ body }) => ({ pinned: await vault.setPinned(String(body.path || ''), body.pinned !== false) }));

  // Note history: earlier versions kept in app data. Restoring first keeps the current text as a version, so it can be undone.
  const versionsOf = async (rel) => (await history.list(rel)).map((v) => ({ id: v.id, at: v.at, size: v.size }));
  route('GET', '/api/history', async ({ q }) => {
    vault.abs(q.path);
    const out = [];
    for (const v of await history.list(q.path)) {
      const text = await history.read(q.path, v.id).catch(() => '');
      out.push({ ...v, preview: excerptOf(text), words: (text.match(/\S+/g) || []).length });
    }
    return { path: q.path, versions: out };
  });
  route('GET', '/api/history/version', async ({ q }) => {
    vault.abs(q.path);
    const text = await history.read(q.path, q.id).catch(() => null);
    if (text == null) throw new VaultError('That version is gone', 404);
    const cur = await vault.read(q.path);
    const ops = diffLines(text, cur.content); // what changed since: green was added after this version, red was removed
    return { id: q.id, at: Number(q.id), content: text, current: cur.content, ops, stats: diffStats(ops) };
  });
  route('POST', '/api/history/snapshot', async ({ body }) => {
    const cur = await vault.read(body.path);
    const id = await history.snapshot(body.path, cur.content, { at: Date.now(), force: true });
    return { id, versions: await versionsOf(body.path) };
  });
  route('POST', '/api/history/restore', async ({ body }) => {
    const text = await history.read(body.path, body.id).catch(() => null);
    if (text == null) throw new VaultError('That version is gone', 404);
    const cur = await vault.read(body.path);
    // Keep what is there now first: this is what makes a restore undoable (restore that version in turn).
    const undoId = await history.snapshot(body.path, cur.content, { at: cur.mtimeMs, force: true });
    const n = await vault.write(body.path, text);
    agents.noteChanged(n.path, n.content);
    return { path: n.path, mtime: n.mtimeMs, tags: n.tags, content: n.content, undoId, restoredAt: Number(body.id) };
  });

  // The link graph, and pictures.
  route('GET', '/api/graph', async () => vault.graph());
  route('GET', '/api/attachments/unused', async () => ({ files: await unusedAttachments(vault, localImages) }));

  route('GET', '/api/search', async ({ q }) => ({ results: await vault.search(q.q || '') }));
  route('GET', '/api/resolve', async ({ q }) => {
    await vault.scan();
    return { path: vault.resolve(q.target || '', q.from || '') };
  });

  route('GET', '/api/ai/status', async () => aiStatus());
  route('POST', '/api/ai/check', async () => aiStatus({ recheck: true }));
  route('POST', '/api/ai/consent', async ({ body }) => {
    await settings.update({ aiConsent: body.granted !== false });
    return aiStatus({ recheck: true });
  });
  route('POST', '/api/ai/discover', async () => ({ logins: await claudeProvider.discover() }));
  route('POST', '/api/ai/login-terminal', async ({ body }) => {
    await claudeProvider.check({ maxAge: 30000 });
    const r = await openLoginTerminal({ bin: claudeProvider.info?.path, configDir: body.configDir ?? settings.claudeConfigDir, platform: env.PHYLLON_TERMINAL === 'off' ? 'none' : process.platform });
    return { opened: r.opened, command: r.command };
  });
  route('PUT', '/api/ai/settings', async ({ body }) => {
    await settings.update(body);
    agents.provider = makeProvider();
    return aiStatus({ recheck: true });
  });

  route('GET', '/api/agents/runs', async () => ({ runs: agents.list() }));
  route('POST', '/api/agents/runs', async ({ body }) => agents.start(body));
  route('GET', /^\/api\/agents\/runs\/([\w-]+)$/, async ({ m }) => agents.detail(m[1]));
  route('POST', /^\/api\/agents\/runs\/([\w-]+)\/cancel$/, async ({ m }) => agents.cancel(m[1]));
  route('POST', /^\/api\/agents\/runs\/([\w-]+)\/changes\/(\d+|all)\/(accept|reject)$/, async ({ m, body }) =>
    agents.decide(m[1], m[2], m[3], { force: !!body.force }));

  route('GET', '/api/chat', async ({ q }) => agents.chat(q.path));
  route('POST', '/api/chat', async ({ body }) => agents.send(body.path, body.message));
  route('DELETE', '/api/chat', async ({ q }) => agents.clearChat(q.path));

  route('GET', '/api/suggestions', async ({ q }) => agents.suggestionsFor(q.path));
  route('POST', '/api/suggestions', async ({ body }) => agents.suggest(body.path));
  route('POST', '/api/suggestions/dismiss', async ({ body }) => agents.dismissSuggestion(body.path, body));

  const IMAGES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.avif': 'image/avif' };
  /** Images that live in the vault, so ![](pics/a.png) works in notes. Images only, never hidden folders, never outside the vault. */
  async function serveVaultFile(pathname, res) {
    let rel;
    try { rel = decodeURIComponent(pathname.slice('/vault-file/'.length)); } catch { return false; }
    const type = IMAGES[path.extname(rel).toLowerCase()];
    if (!type || rel.split('/').some((p) => !p || p.startsWith('.') || p === '..')) return false;
    try {
      const file = await fs.realpath(path.join(vault.root, rel));
      const root = await fs.realpath(vault.root);
      if (!file.startsWith(root + path.sep)) return false;
      const data = await fs.readFile(file);
      res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" });
      res.end(data);
      return true;
    } catch {
      return false;
    }
  }

  async function serveStatic(pathname, res) {
    if (pathname.startsWith('/vault-file/')) return serveVaultFile(pathname, res);
    let file = VENDOR[pathname];
    if (!file) {
      const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
      file = path.join(PUBLIC, rel);
      if (!file.startsWith(PUBLIC + path.sep)) return false;
    }
    try {
      const data = await fs.readFile(file);
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
      res.end(data);
      return true;
    } catch {
      return false;
    }
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const send = (status, obj) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (url.pathname === '/api/events' && req.method === 'GET') {
      if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return send(403, { error: 'Cross-origin request blocked' });
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.write('retry: 3000\n\n');
      const release = watcher.acquire();
      const onChange = (e) => res.write(`event: changed\ndata: ${JSON.stringify(e)}\n\n`);
      watcher.on('change', onChange);
      const ping = setInterval(() => res.write(': ping\n\n'), 25000);
      ping.unref();
      req.on('close', () => { clearInterval(ping); watcher.off('change', onChange); release(); });
      return;
    }
    if (url.pathname === '/api/attachment' && req.method === 'POST') {
      // A picture, sent as raw bytes (not JSON): pasted or dropped into a note.
      if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return send(403, { error: 'Cross-origin request blocked' });
      try {
        const chunks = [];
        let size = 0;
        for await (const c of req) {
          size += c.length;
          if (size > MAX_ATTACHMENT) throw new VaultError('That image is larger than 40 MB', 413);
          chunks.push(c);
        }
        const note = url.searchParams.get('note') || '';
        if (note) vault.abs(note);
        return send(200, await saveAttachment(vault, { data: Buffer.concat(chunks), name: url.searchParams.get('name') || '', mime: String(req.headers['content-type'] || ''), notePath: note }));
      } catch (e) {
        if (!(e instanceof VaultError)) console.error(e);
        return send(e instanceof VaultError ? e.status : 500, { error: e.message });
      }
    }
    if (url.pathname === '/export' && req.method === 'GET') {
      // One note as a printable page (the desktop app prints this to PDF; the browser version prints it with ⌘P).
      try {
        const n = await vault.read(url.searchParams.get('path') || '');
        const when = new Date(n.mtimeMs).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
        const html = noteToHtml({ title: n.title, markdown: n.content, folder: n.folder, meta: [n.folder, when].filter(Boolean).join('  ·  '), autoPrint: url.searchParams.get('print') === '1' });
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(html);
      } catch (e) {
        res.writeHead(e.status || 500, { 'content-type': 'text/plain' });
        res.end(e.message);
      }
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      // Only accept requests from our own origin (blocks other websites from poking the local API).
      const origin = req.headers.origin;
      if (origin && origin !== `http://${req.headers.host}`) return send(403, { error: 'Cross-origin request blocked' });
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = typeof r.pattern === 'string' ? (r.pattern === url.pathname ? [] : null) : url.pathname.match(r.pattern);
        if (!m) continue;
        try {
          let body = {};
          if (req.method !== 'GET' && req.method !== 'DELETE') {
            const chunks = [];
            for await (const c of req) chunks.push(c);
            const raw = Buffer.concat(chunks).toString('utf8');
            if (raw) body = JSON.parse(raw);
          }
          const out = await r.fn({ q: Object.fromEntries(url.searchParams), body, m });
          return send(200, out);
        } catch (e) {
          const status = e instanceof VaultError || e instanceof AIError ? e.status : e instanceof SyntaxError ? 400 : 500;
          if (status === 500) console.error(e);
          return send(status, { error: e.message, code: status === 412 ? 'ai_not_configured' : undefined });
        }
      }
      return send(404, { error: 'Not found' });
    }
    if (req.method === 'GET' && (await serveStatic(url.pathname, res))) return;
    if (req.method === 'GET' && !path.extname(url.pathname) && (await serveStatic('/', res))) return;
    res.writeHead(404);
    res.end('Not found');
  }

  const server = http.createServer(handle);
  server.on('close', () => watcher.stop());
  vault.onLate = (rel) => watcher.emit('change', { paths: [rel] }); // a cloud file finished downloading
  return { server, vault, agents, settings, aiStatus, watcher, stateDir, history };
}
