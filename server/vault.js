// The vault: a folder of Markdown files on disk plus an in-memory index.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { isIgnorable } from './location.js';
import {
  parseLinks, parseTags, titleFromPath, normalizeTitle, excerpt, rewriteLinks,
  findMentions, contextAround, expandTag, parseTasks, rewritePathLinks, rewriteImageLinks,
} from './markdown.js';
import { Pins } from './pins.js';
import { buildGraph } from './graph.js';

export class VaultError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const SKIP_DIRS = new Set(['node_modules']);
const ATTACH_DIR = 'attachments'; // pictures live here; it is not a folder of notes, so the tree does not list it
const BAD_NAME = /[\\:*?"<>|\x00-\x1f]/g;

const READ_TIMEOUT_MS = Number(process.env.PHYLLON_READ_TIMEOUT_MS) || 8000;

export class Vault {
  /**
   * `trash(fullPath)` moves an item to the system Trash (Electron: shell.trashItem). It may return the new location.
   * `stateDir` is where app state lives (default: .phyllon inside the folder).
   * `readTimeoutMs`: a file that takes longer than this to read (a cloud file that is not downloaded yet) is listed as
   * "downloading" and finishes in the background instead of freezing the app.
   */
  constructor(root, { trash, stateDir, readTimeoutMs = READ_TIMEOUT_MS, readFile, history } = {}) {
    this.readFile = readFile || ((p) => fs.readFile(p, 'utf8'));
    this.root = path.resolve(root);
    this.history = history || null; // earlier versions of notes (app data); see history.js
    this.pins = new Pins(this.root);
    this.stateDir = stateDir || path.join(this.root, '.phyllon');
    this.readTimeoutMs = readTimeoutMs;
    this.downloading = new Set(); // rel paths still being read from the cloud
    this.cache = new Map(); // relPath -> { mtimeMs, content, links, tags, title }
    this.trashFn = trash || null;
    this.trashed = new Map(); // undo token -> { rel, kind, name, snapshot, location }
  }

  /** Resolve a vault-relative folder path safely ('' is the vault root). */
  absDir(rel = '') {
    const clean = String(rel || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (clean.split('/').some((seg) => seg === '..' || (seg.startsWith('.') && clean !== '') || (clean !== '' && seg === ''))) {
      throw new VaultError('Invalid folder path');
    }
    const full = path.resolve(this.root, clean);
    if (full !== this.root && !full.startsWith(this.root + path.sep)) throw new VaultError('Path is outside the vault');
    return full;
  }

  /** Resolve a vault-relative path safely. Throws on traversal or non-.md files. */
  abs(rel) {
    if (typeof rel !== 'string' || !rel) throw new VaultError('Missing note path');
    const clean = rel.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean.toLowerCase().endsWith('.md')) throw new VaultError('Notes must be .md files');
    if (clean.split('/').some((seg) => seg === '..' || seg.startsWith('.') || seg === '')) {
      throw new VaultError('Invalid note path');
    }
    const full = path.resolve(this.root, clean);
    if (!full.startsWith(this.root + path.sep)) throw new VaultError('Path is outside the vault');
    return full;
  }

  rel(full) {
    return path.relative(this.root, full).split(path.sep).join('/');
  }

  async ensure() {
    await fs.mkdir(this.root, { recursive: true });
  }

  async #walk(dir, out) {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (isIgnorable(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) await this.#walk(full, out);
      } else if (e.isFile() && e.name.toLowerCase().endsWith('.md')) {
        out.push(full);
      }
    }
  }

  #index(rel, content, mtimeMs) {
    const entry = this.#entry(rel, content, mtimeMs);
    this.cache.set(rel, entry);
    return entry;
  }

  #entry(rel, content, mtimeMs) {
    return {
      path: rel,
      title: titleFromPath(rel),
      folder: rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '',
      content,
      mtimeMs,
      links: parseLinks(content),
      tags: parseTags(content),
    };
  }

  /**
   * Read a note. If the file is slow to arrive (a Google Drive / iCloud file that is "online only"), give up waiting after
   * a few seconds: the note is listed as downloading, and the read keeps going and fills it in when it lands.
   */
  async #load(rel, full, st) {
    const reading = this.readFile(full);
    let timer;
    const late = new Promise((r) => { timer = setTimeout(() => r(null), this.readTimeoutMs); });
    let content;
    try {
      content = await Promise.race([reading, late]);
    } catch (e) {
      clearTimeout(timer);
      if (e.code === 'ENOENT') { this.cache.delete(rel); return null; }
      return this.#placeholder(rel, st); // unreadable for now (offline, permission, provider busy)
    }
    clearTimeout(timer);
    if (content === null) {
      this.downloading.add(rel);
      reading.then((c) => { this.downloading.delete(rel); this.#index(rel, c, st.mtimeMs); this.onLate?.(rel); }, () => { this.downloading.delete(rel); });
      return this.#placeholder(rel, st);
    }
    return this.#index(rel, content, st.mtimeMs);
  }

  #placeholder(rel, st) {
    const entry = { ...this.#entry(rel, '', st.mtimeMs), downloading: true };
    this.cache.set(rel, entry);
    return entry;
  }

  /** Re-scan the folder (cheap: only re-reads files whose mtime changed). */
  async scan() {
    const files = [];
    await this.#walk(this.root, files);
    const seen = new Set();
    await Promise.all(files.map(async (full) => {
      const rel = this.rel(full);
      seen.add(rel);
      let st;
      try { st = await fs.stat(full); } catch { seen.delete(rel); return; }
      const cached = this.cache.get(rel);
      if (cached && cached.mtimeMs === st.mtimeMs && !cached.downloading) return;
      await this.#load(rel, full, st);
    }));
    for (const rel of this.cache.keys()) if (!seen.has(rel)) this.cache.delete(rel);
    return [...this.cache.values()];
  }

  async list() {
    const notes = await this.scan();
    notes.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return notes.map((n) => ({
      path: n.path, title: n.title, folder: n.folder, mtime: n.mtimeMs, tags: n.tags, excerpt: excerpt(n.content),
      ...(n.downloading ? { downloading: true } : {}),
    }));
  }

  async tags() {
    const notes = await this.scan();
    const counts = new Map();
    for (const n of notes) {
      const all = new Set(n.tags.flatMap(expandTag));
      for (const t of all) counts.set(t, (counts.get(t) || 0) + 1);
    }
    return [...counts.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => a.tag.localeCompare(b.tag));
  }

  /** Resolve a [[link target]] to a note path, or null. */
  resolve(target, fromPath = '') {
    const want = normalizeTitle(target.replace(/\.md$/i, ''));
    const all = [...this.cache.values()];
    if (want.includes('/')) {
      const hit = all.find((n) => normalizeTitle(n.path.replace(/\.md$/i, '')) === want);
      if (hit) return hit.path;
    }
    const bare = want.split('/').pop();
    const matches = all.filter((n) => normalizeTitle(n.title) === bare);
    if (!matches.length) return null;
    const fromFolder = fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/')) : '';
    return (matches.find((n) => n.folder === fromFolder) || matches.sort((a, b) => a.path.length - b.path.length)[0]).path;
  }

  async exists(rel) {
    try {
      await fs.access(this.abs(rel));
      return true;
    } catch {
      return false;
    }
  }

  async read(rel) {
    const full = this.abs(rel);
    let st;
    try {
      st = await fs.stat(full);
    } catch {
      throw new VaultError(`Note not found: ${rel}`, 404);
    }
    const cached = this.cache.get(rel);
    if (cached && cached.mtimeMs === st.mtimeMs && !cached.downloading) return cached;
    const n = await this.#load(rel, full, st);
    if (!n) throw new VaultError(`Note not found: ${rel}`, 404);
    return n;
  }

  /** Full note view including backlinks, outgoing links and unlinked mentions. */
  async note(rel) {
    await this.scan();
    const n = await this.read(rel);
    if (n.downloading) throw new VaultError('This note is still downloading from your cloud folder. Try again in a moment.', 503);
    const backlinks = [];
    const unlinked = [];
    for (const other of this.cache.values()) {
      if (other.path === rel) continue;
      const hits = other.links.filter((l) => this.resolve(l.target, other.path) === rel);
      if (hits.length) {
        backlinks.push({
          path: other.path, title: other.title,
          contexts: hits.slice(0, 3).map((h) => contextAround(other.content, h.index, h.raw.length)),
        });
        continue;
      }
      const mentions = findMentions(other.content, n.title);
      if (mentions.length) {
        unlinked.push({ path: other.path, title: other.title, contexts: mentions.slice(0, 2).map((m) => m.context) });
      }
    }
    const seen = new Set();
    const outgoing = [];
    for (const l of n.links) {
      const key = normalizeTitle(l.target);
      if (seen.has(key)) continue;
      seen.add(key);
      outgoing.push({ target: l.target, path: this.resolve(l.target, rel) });
    }
    return {
      path: n.path, title: n.title, folder: n.folder, content: n.content, mtime: n.mtimeMs, tags: n.tags,
      tasks: parseTasks(n.content), backlinks, unlinked, outgoing,
    };
  }

  async write(rel, content, { baseMtime } = {}) {
    const full = this.abs(rel);
    if (baseMtime != null) {
      try {
        const st = await fs.stat(full);
        if (Math.abs(st.mtimeMs - baseMtime) > 1) {
          throw new VaultError('The note changed on disk since you opened it', 409);
        }
      } catch (e) {
        if (e instanceof VaultError) throw e;
      }
    }
    await fs.mkdir(path.dirname(full), { recursive: true });
    await this.#keepVersion(rel, full, content);
    // Write beside it and rename into place, so a sync client never uploads a half-written note.
    const tmp = path.join(path.dirname(full), `.${path.basename(full)}.${process.pid}.phyllon-tmp`);
    try {
      await fs.writeFile(tmp, content, 'utf8');
      await fs.rename(tmp, full);
    } catch (e) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw e;
    }
    const st = await fs.stat(full);
    return this.#index(rel, content, st.mtimeMs);
  }

  /** Before a save replaces a note, let the history keep the text it had. Never gets in the way of saving. */
  async #keepVersion(rel, full, next) {
    if (!this.history) return;
    try {
      const st = await fs.stat(full);
      const cached = this.cache.get(rel);
      if (cached?.downloading) return;
      const content = cached && cached.mtimeMs === st.mtimeMs ? cached.content : await fs.readFile(full, 'utf8');
      await this.history.beforeWrite(rel, content, st.mtimeMs, next);
    } catch { /* a new note, or history is unavailable */ }
  }

  /** Pinned notes that still exist, in the order they were pinned. */
  async pinned() {
    await this.scan();
    return (await this.pins.list()).filter((p) => this.cache.has(p));
  }

  async setPinned(rel, on) {
    this.abs(rel);
    if (on && !(await this.exists(rel))) throw new VaultError(`Note not found: ${rel}`, 404);
    await this.pins.set(rel, !!on);
    return this.pinned();
  }

  /** The link graph of every note (see graph.js). */
  async graph() {
    return buildGraph(await this.scan());
  }

  /** Pick a free path for a new note with this title in this folder. */
  async freePath(title, folder = '') {
    const base = sanitizeTitle(title) || 'Untitled';
    const dir = folder ? folder.replace(/^\/+|\/+$/g, '') + '/' : '';
    for (let i = 1; ; i++) {
      const rel = `${dir}${i === 1 ? base : `${base} ${i}`}.md`;
      if (!(await this.exists(rel))) return rel;
    }
  }

  async create({ title = 'Untitled', folder = '', content } = {}) {
    const rel = await this.freePath(title, folder);
    const body = content ?? '';
    return this.write(rel, body);
  }

  // ------------------------------------------------------------ folders, moves, trash

  /** Every folder in the vault (including empty ones), as vault-relative paths. */
  async folders() {
    const out = [];
    const walk = async (dir) => {
      let entries;
      try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (!e.isDirectory() || e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
        if (dir === this.root && e.name === ATTACH_DIR) continue;
        const full = path.join(dir, e.name);
        out.push(this.rel(full));
        await walk(full);
      }
    };
    await walk(this.root);
    return out.sort((a, b) => a.localeCompare(b));
  }

  async #freeFolder(name, parent) {
    const base = sanitizeTitle(name) || 'New folder';
    const dir = parent ? parent.replace(/^\/+|\/+$/g, '') + '/' : '';
    for (let i = 1; ; i++) {
      const rel = `${dir}${i === 1 ? base : `${base} ${i}`}`;
      if (!(await this.#pathExists(this.absDir(rel)))) return rel;
    }
  }

  async #pathExists(full) {
    try { await fs.access(full); return true; } catch { return false; }
  }

  /** Create a folder. With no explicit name it picks "New folder", "New folder 2"… */
  async createFolder({ name = 'New folder', parent = '' } = {}) {
    const clean = sanitizeTitle(name);
    if (!clean) throw new VaultError('Folder name cannot be empty');
    this.absDir(parent);
    const rel = await this.#freeFolder(clean, parent);
    await fs.mkdir(this.absDir(rel), { recursive: true });
    return { path: rel };
  }

  /**
   * Move a note or folder into `destFolder` ('' = top level), optionally under a new name.
   * Path-style [[Folder/Note]] links are rewritten; title links keep working as they are.
   * Returns { path, moved: [{from, to}], updated: [paths of notes whose links changed] }.
   */
  async move(rel, destFolder = '', { kind, newName } = {}) {
    await this.scan();
    const isFolder = kind ? kind === 'folder' : !rel.toLowerCase().endsWith('.md');
    const fromFull = isFolder ? this.absDir(rel) : this.abs(rel);
    if (isFolder && fromFull === this.root) throw new VaultError('The vault itself cannot be moved');
    if (!(await this.#pathExists(fromFull))) throw new VaultError(`${isFolder ? 'Folder' : 'Note'} not found: ${rel}`, 404);
    const dest = String(destFolder || '').replace(/^\/+|\/+$/g, '');
    this.absDir(dest);
    if (!(await this.#pathExists(this.absDir(dest)))) throw new VaultError(`Folder not found: ${dest}`, 404);
    if (isFolder && (dest === rel || dest.startsWith(rel + '/'))) throw new VaultError('A folder cannot be moved into itself');
    const oldName = rel.split('/').pop();
    let name = oldName;
    if (newName != null) {
      name = sanitizeTitle(isFolder ? newName : String(newName).replace(/\.md$/i, ''));
      if (!name) throw new VaultError('Name cannot be empty');
      if (!isFolder) name += '.md';
    }
    const to = dest ? `${dest}/${name}` : name;
    if (to === rel) return { path: rel, moved: [], updated: [] };
    const sameInsensitive = to.toLowerCase() === rel.toLowerCase();
    const toFull = isFolder ? this.absDir(to) : this.abs(to);
    if (!sameInsensitive && (await this.#pathExists(toFull))) {
      throw new VaultError(`"${name.replace(/\.md$/i, '')}" already exists in ${dest || 'the top level'}`, 409);
    }
    const pairs = isFolder
      ? [...this.cache.keys()].filter((p) => p.startsWith(rel + '/')).map((p) => ({ from: p, to: to + p.slice(rel.length) }))
      : [{ from: rel, to }];
    await fs.rename(fromFull, toFull);
    for (const p of pairs) this.cache.delete(p.from);
    await this.scan();
    await this.pins.moved(pairs).catch(() => {});
    await this.history?.moved(pairs).catch(() => {});
    const updated = [];
    // Pictures: relative ![](../attachments/x.png) links keep pointing at the same files from the new folder.
    for (const p of pairs) {
      const n = this.cache.get(p.to);
      if (!n) continue;
      const { text, count } = rewriteImageLinks(n.content, { fromFolder: parentDir(p.from), toFolder: parentDir(p.to), moves: [{ from: rel, to }] });
      if (count) { await this.write(p.to, text); updated.push(p.to); }
    }
    if (pairs.length) {
      for (const n of [...this.cache.values()]) {
        const { text, count } = rewritePathLinks(n.content, pairs);
        if (count) { await this.write(n.path, text); updated.push(n.path); }
      }
    }
    return { path: to, moved: pairs, updated };
  }

  /** Rename a folder in place. */
  async renameFolder(rel, name) {
    const parent = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
    return this.move(rel, parent, { kind: 'folder', newName: name });
  }

  async duplicate(rel) {
    const n = await this.read(rel);
    const copy = await this.freePath(`${n.title} copy`, n.folder);
    return this.write(copy, n.content);
  }

  /** Move a note or folder to the Trash. Returns { token, name, undo }: pass the token to undoTrash(). */
  async trash(rel, kind = 'note') {
    const isFolder = kind === 'folder';
    const full = isFolder ? this.absDir(rel) : this.abs(rel);
    if (isFolder && full === this.root) throw new VaultError('The vault itself cannot be deleted');
    if (!(await this.#pathExists(full))) throw new VaultError(`${isFolder ? 'Folder' : 'Note'} not found: ${rel}`, 404);
    const snapshot = await snapshotOf(full);
    let location = null;
    if (this.trashFn) location = (await this.trashFn(full)) || null;
    else {
      const stash = path.join(this.stateDir, 'trash', `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`);
      await fs.mkdir(stash, { recursive: true });
      location = path.join(stash, path.basename(full));
      await fs.rename(full, location).catch(async (e) => {
        if (e.code !== 'EXDEV') throw e;
        await fs.cp(full, location, { recursive: true });
        await fs.rm(full, { recursive: true, force: true });
      });
    }
    for (const k of [...this.cache.keys()]) if (k === rel || k.startsWith(rel + '/')) this.cache.delete(k);
    const token = crypto.randomBytes(8).toString('hex');
    const name = rel.split('/').pop().replace(/\.md$/i, '');
    this.trashed.set(token, { rel, kind: isFolder ? 'folder' : 'note', name, snapshot, location });
    while (this.trashed.size > 20) this.trashed.delete(this.trashed.keys().next().value);
    return { token, name, kind: isFolder ? 'folder' : 'note', undo: !!(location || snapshot) };
  }

  /** Put something back where it was. */
  async undoTrash(token) {
    const t = this.trashed.get(token);
    if (!t) throw new VaultError('Nothing to undo', 404);
    const full = t.kind === 'folder' ? this.absDir(t.rel) : this.abs(t.rel);
    if (await this.#pathExists(full)) throw new VaultError(`Cannot restore: "${t.name}" already exists there`, 409);
    await fs.mkdir(path.dirname(full), { recursive: true });
    if (t.location && (await this.#pathExists(t.location))) {
      await fs.rename(t.location, full).catch(async (e) => {
        if (e.code !== 'EXDEV') throw e;
        await fs.cp(t.location, full, { recursive: true });
        await fs.rm(t.location, { recursive: true, force: true });
      });
    } else if (t.snapshot) {
      await restoreSnapshot(full, t.snapshot);
    } else {
      throw new VaultError('This item can no longer be restored from here. Look in the Trash.', 410);
    }
    this.trashed.delete(token);
    await this.scan();
    return { path: t.rel, kind: t.kind };
  }

  /** Move a single note to the Trash (kept for callers that only know notes). */
  async remove(rel) {
    return this.trash(rel, 'note');
  }

  /** Rename a note and update [[links]] to it across the vault. */
  async rename(rel, newTitle) {
    const clean = sanitizeTitle(newTitle);
    if (!clean) throw new VaultError('Title cannot be empty');
    const note = await this.read(rel);
    const folder = note.folder ? note.folder + '/' : '';
    const target = `${folder}${clean}.md`;
    if (target === rel) return { path: rel, updated: [] };
    if (target.toLowerCase() !== rel.toLowerCase() && (await this.exists(target))) {
      throw new VaultError(`A note called "${clean}" already exists`, 409);
    }
    await this.scan();
    // Find linkers before the move so resolution still works.
    const linkers = [...this.cache.values()].filter(
      (n) => n.path !== rel && n.links.some((l) => this.resolve(l.target, n.path) === rel),
    );
    await fs.rename(this.abs(rel), this.abs(target));
    this.cache.delete(rel);
    await this.pins.moved([{ from: rel, to: target }]).catch(() => {});
    await this.history?.moved([{ from: rel, to: target }]).catch(() => {});
    const updated = [];
    for (const n of linkers) {
      const { text, count } = rewriteLinks(n.content, note.title, clean);
      if (count) {
        await this.write(n.path, text);
        updated.push(n.path);
      }
    }
    // Self-links inside the renamed note.
    const self = rewriteLinks(note.content, note.title, clean);
    if (self.count) await this.write(target, self.text);
    await this.read(target);
    return { path: target, updated };
  }

  /** Simple ranked full-text search. Supports "#tag" terms as filters. */
  async search(query, limit = 30) {
    const notes = await this.scan();
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    const tagTerms = terms.filter((t) => t.startsWith('#') && t.length > 1).map((t) => t.slice(1));
    const words = terms.filter((t) => !t.startsWith('#'));
    const results = [];
    for (const n of notes) {
      if (tagTerms.length && !tagTerms.every((t) => n.tags.some((nt) => nt === t || nt.startsWith(t + '/')))) continue;
      const title = n.title.toLowerCase();
      const body = n.content.toLowerCase();
      let score = 0;
      let firstHit = -1;
      let ok = true;
      for (const w of words) {
        const inTitle = title.includes(w);
        const idx = body.indexOf(w);
        if (!inTitle && idx === -1) { ok = false; break; }
        if (inTitle) score += title === w ? 20 : title.startsWith(w) ? 12 : 8;
        if (idx !== -1) {
          score += 1 + Math.min(5, body.split(w).length - 2);
          if (firstHit === -1 || idx < firstHit) firstHit = idx;
        }
      }
      if (!ok) continue;
      if (!words.length) score = 1;
      score += Math.max(0, 2 - (Date.now() - n.mtimeMs) / 86_400_000 / 30); // slight recency boost
      results.push({
        path: n.path, title: n.title, folder: n.folder, score,
        snippet: firstHit >= 0 ? contextAround(n.content, firstHit, words[0]?.length || 0, 50) : excerpt(n.content),
      });
    }
    results.sort((a, b) => b.score - a.score);
    return results.slice(0, limit);
  }
}

const parentDir = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

export function sanitizeTitle(t) {
  return String(t || '')
    .replace(BAD_NAME, '')
    .replace(/[\/]/g, '-')
    .replace(/^\.+/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

const SNAPSHOT_LIMIT = 50 * 1024 * 1024;

/** Copy a file or folder into memory so a trashed item can be restored even when the system Trash cannot be read back. */
async function snapshotOf(full) {
  const files = [];
  const dirs = [];
  let bytes = 0;
  const walk = async (p, rel) => {
    const st = await fs.stat(p);
    if (st.isDirectory()) {
      dirs.push(rel);
      for (const e of await fs.readdir(p)) await walk(path.join(p, e), rel ? `${rel}/${e}` : e);
    } else if (st.isFile()) {
      bytes += st.size;
      if (bytes > SNAPSHOT_LIMIT) throw new Error('too big');
      files.push({ rel, data: await fs.readFile(p), mtime: st.mtime });
    }
  };
  try {
    await walk(full, '');
  } catch {
    return null;
  }
  return { files, dirs };
}

async function restoreSnapshot(full, snap) {
  for (const d of snap.dirs) await fs.mkdir(path.join(full, d), { recursive: true });
  for (const f of snap.files) {
    const p = f.rel ? path.join(full, f.rel) : full;
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, f.data);
    await fs.utimes(p, f.mtime, f.mtime).catch(() => {});
  }
}
