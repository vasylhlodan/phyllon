// Pinned notes. Stored as one small, visible file in the notes folder ("phyllon-pins.json"), so pins follow the notes to
// every device that syncs the folder. It is not a dot-file on purpose: iCloud Drive does not sync those reliably.
// Every change re-reads the file first, so two devices pinning different notes both survive; a note that was renamed or
// deleted somewhere else simply stops being listed (the entry is ignored, never an error).
import fs from 'node:fs/promises';
import path from 'node:path';
import { migratePinsFile } from './legacy.js';

export const PINS_FILE = 'phyllon-pins.json';

export class Pins {
  constructor(root) {
    this.file = path.join(root, PINS_FILE);
    migratePinsFile(root, PINS_FILE); // pins saved under the app's earlier name
    this.cache = null; // { mtimeMs, entries }
  }

  async #read() {
    let st;
    try { st = await fs.stat(this.file); } catch { return []; }
    if (this.cache && this.cache.mtimeMs === st.mtimeMs && this.cache.size === st.size) return this.cache.entries;
    let entries = [];
    try {
      const j = JSON.parse(await fs.readFile(this.file, 'utf8'));
      const list = Array.isArray(j) ? j : Array.isArray(j?.pinned) ? j.pinned : [];
      entries = list.map((e) => (typeof e === 'string' ? { path: e, at: 0 } : { path: String(e?.path || ''), at: Number(e?.at) || 0 }))
        .filter((e) => e.path.toLowerCase().endsWith('.md'));
    } catch { /* a half-synced or hand-edited file: treat as empty and rewrite it on the next change */ }
    this.cache = { mtimeMs: st.mtimeMs, size: st.size, entries };
    return entries;
  }

  async #write(entries) {
    const seen = new Set();
    const clean = entries.filter((e) => (seen.has(e.path) ? false : seen.add(e.path)));
    const tmp = `${this.file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify({ version: 1, pinned: clean }, null, 2) + '\n', 'utf8');
    await fs.rename(tmp, this.file);
    this.cache = null;
  }

  /** Pinned paths in the order they were pinned (oldest first). */
  async list() {
    return (await this.#read()).slice().sort((a, b) => a.at - b.at).map((e) => e.path);
  }

  async set(rel, on) {
    const entries = (await this.#read()).filter((e) => e.path !== rel);
    if (on) entries.push({ path: rel, at: Date.now() });
    else if (entries.length === (await this.#read()).length) return this.list(); // was not pinned: do not touch the file
    await this.#write(entries);
    return this.list();
  }

  /** Notes or a folder moved: pins follow them. pairs are { from, to } note paths. */
  async moved(pairs) {
    if (!pairs.length) return;
    const entries = await this.#read();
    const map = new Map(pairs.map((p) => [p.from, p.to]));
    let changed = false;
    const next = entries.map((e) => {
      const to = map.get(e.path);
      if (to && to !== e.path) { changed = true; return { ...e, path: to }; }
      return e;
    });
    if (changed) await this.#write(next);
  }
}
