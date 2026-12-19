// Watches the notes folder for changes made by someone else (another device syncing, another app).
// fs.watch is fast but unreliable on cloud-synced folders, so a slow signature check backs it up.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { isIgnorable } from './location.js';

export class VaultWatcher extends EventEmitter {
  constructor(root, { debounceMs = 350, pollMs = 15000 } = {}) {
    super();
    this.root = root;
    this.debounceMs = debounceMs;
    this.pollMs = pollMs;
    this.watcher = null;
    this.timer = null;
    this.poll = null;
    this.pending = new Set();
    this.signature = null;
    this.users = 0;
  }

  /** Reference-counted: starts on the first subscriber, stops after the last. */
  acquire() {
    if (this.users++ === 0) this.#start();
    return () => { if (--this.users === 0) this.stop(); };
  }

  #start() {
    try {
      this.watcher = fs.watch(this.root, { recursive: true, persistent: false }, (_ev, name) => {
        const rel = String(name || '').split(path.sep).join('/');
        if (rel && rel.split('/').some(isIgnorable)) return;
        // FSEvents sometimes reports the watched folder itself (by its own name) when watching starts: not a change.
        if (rel === path.basename(this.root) && !fs.existsSync(path.join(this.root, rel))) return;
        this.pending.add(rel);
        this.#schedule();
      });
      this.watcher.on('error', () => {});
    } catch {}
    this.#sign().then((s) => { this.signature = s; });
    this.poll = setInterval(async () => {
      const s = await this.#sign();
      if (this.signature !== null && s !== this.signature) { this.pending.add(''); this.#schedule(); }
      this.signature = s;
    }, this.pollMs);
    this.poll.unref();
  }

  #schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(async () => {
      const paths = [...this.pending].filter(Boolean);
      this.pending.clear();
      this.signature = await this.#sign();
      this.emit('change', { paths });
    }, this.debounceMs);
    this.timer.unref();
  }

  async #sign() {
    const parts = [];
    const walk = async (d, rel) => {
      let entries;
      try { entries = await fsp.readdir(d, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (isIgnorable(e.name)) continue;
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) { parts.push(`d:${r}`); await walk(path.join(d, e.name), r); }
        else if (e.isFile() && (e.name.toLowerCase().endsWith('.md') || (!rel && e.name === 'phyllon-pins.json'))) {
          try { const st = await fsp.stat(path.join(d, e.name)); parts.push(`${r}:${st.mtimeMs}:${st.size}`); } catch {}
        }
      }
    };
    await walk(this.root, '');
    return parts.sort().join('|');
  }

  stop() {
    this.watcher?.close();
    this.watcher = null;
    clearTimeout(this.timer);
    clearInterval(this.poll);
    this.users = 0;
  }
}
