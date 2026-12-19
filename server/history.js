// Note history: earlier versions of each note, kept automatically in app data (never in the notes folder, so a cloud
// folder is not cluttered and devices do not fight over them).
//
//   <state>/history/<id of the note's path>/meta.json   { "path": "Projects/Plan.md" }
//   <state>/history/<id>/<time in ms>.md                one file per version
//
// A version is the text a note had just before a save replaced it, so "Current" (the live note) is never in the list.
// Saves are frequent, so versions are throttled: one is taken when a note is first changed, then at most one every few
// minutes while you keep writing. Older versions are thinned out (see `retain`).
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const MIN = 60_000;
const DAY = 86_400_000;
export const DEFAULTS = { throttleMs: 5 * MIN, recentMs: DAY, recentMax: 60, dailyMs: 30 * DAY, weeklyMs: 180 * DAY, keepNewest: 5, maxVersions: 100, maxBytes: 20 * 1024 * 1024 };

/**
 * Which versions to keep. `versions` are { id, at, size }. Returns the ids to delete.
 * - last day: all of them (newest 60)
 * - last 30 days: the newest of each day
 * - last 6 months: the newest of each week
 * - older: gone; but the newest 5 are always kept, and never more than 100 in all.
 */
export function retain(versions, now = Date.now(), opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const sorted = [...versions].sort((a, b) => b.at - a.at);
  const keep = new Set();
  const days = new Set();
  const weeks = new Set();
  let recent = 0;
  for (const v of sorted) {
    const age = now - v.at;
    if (age <= o.recentMs) { if (recent++ < o.recentMax) keep.add(v.id); continue; }
    if (age <= o.dailyMs) {
      const day = new Date(v.at).toDateString();
      if (!days.has(day)) { days.add(day); keep.add(v.id); }
      continue;
    }
    if (age <= o.weeklyMs) {
      const wk = Math.floor(v.at / (7 * DAY));
      if (!weeks.has(wk)) { weeks.add(wk); keep.add(v.id); }
    }
  }
  sorted.slice(0, o.keepNewest).forEach((v) => keep.add(v.id));
  const kept = sorted.filter((v) => keep.has(v.id));
  let bytes = 0;
  const final = new Set();
  for (const v of kept) {
    if (final.size >= o.maxVersions || (bytes + v.size > o.maxBytes && final.size >= o.keepNewest)) break;
    bytes += v.size;
    final.add(v.id);
  }
  return sorted.filter((v) => !final.has(v.id)).map((v) => v.id);
}

export class History {
  constructor(dir, opts = {}) {
    this.dir = dir;
    this.opts = { ...DEFAULTS, ...opts };
    this.now = opts.now || Date.now;
    this.tail = Promise.resolve(); // writes run one after another, so two quick saves cannot race
  }

  idFor(rel) { return crypto.createHash('sha1').update(rel).digest('hex').slice(0, 16); }
  dirFor(rel) { return path.join(this.dir, this.idFor(rel)); }
  #queue(fn) { const r = this.tail.then(fn, fn); this.tail = r.catch(() => {}); return r; }

  /** Versions of a note, newest first: [{ id, at, size }]. The id is the time in ms. */
  async list(rel) {
    let names = [];
    try { names = await fs.readdir(this.dirFor(rel)); } catch { return []; }
    const out = [];
    for (const n of names) {
      const m = /^(\d+)\.md$/.exec(n);
      if (!m) continue;
      try { out.push({ id: m[1], at: Number(m[1]), size: (await fs.stat(path.join(this.dirFor(rel), n))).size }); } catch {}
    }
    return out.sort((a, b) => b.at - a.at);
  }

  async read(rel, id) {
    if (!/^\d+$/.test(String(id))) throw new Error('Unknown version');
    return fs.readFile(path.join(this.dirFor(rel), `${id}.md`), 'utf8');
  }

  /** Keep `content` as a version (unless it is empty or identical to the newest one). Returns the version id, or null. */
  snapshot(rel, content, { at, force = false } = {}) {
    return this.#queue(async () => {
      if (!content || !content.trim()) return null;
      const list = await this.list(rel);
      const newest = list[0];
      if (newest && (await this.read(rel, newest.id).catch(() => null)) === content) return newest.id;
      let t = Math.round(at ?? this.now());
      if (newest && t <= newest.at) t = newest.at + 1;
      const dir = this.dirFor(rel);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'meta.json'), JSON.stringify({ path: rel }));
      await fs.writeFile(path.join(dir, `${t}.md`), content, 'utf8');
      const all = [{ id: String(t), at: t, size: Buffer.byteLength(content) }, ...list];
      for (const id of retain(all, this.now(), this.opts)) await fs.rm(path.join(dir, `${id}.md`), { force: true });
      return String(t);
    });
  }

  /**
   * A save is about to replace `oldContent` (last written at `oldMtime`) with `newContent`.
   * Keep the old text when this is the first change to the note, or when the newest version is older than the throttle.
   */
  async beforeWrite(rel, oldContent, oldMtime, newContent) {
    if (!oldContent || oldContent === newContent) return null;
    const newest = (await this.list(rel))[0];
    if (newest && this.now() - newest.at < this.opts.throttleMs) return null;
    return this.snapshot(rel, oldContent, { at: oldMtime || this.now() });
  }

  /** Notes moved or renamed: their history goes with them. pairs are { from, to } note paths. */
  moved(pairs) {
    return this.#queue(async () => {
      for (const { from, to } of pairs) {
        if (from === to) continue;
        const src = this.dirFor(from);
        const dst = this.dirFor(to);
        try {
          await fs.stat(src);
          await fs.rm(dst, { recursive: true, force: true });
          await fs.rename(src, dst);
          await fs.writeFile(path.join(dst, 'meta.json'), JSON.stringify({ path: to }));
        } catch { /* no history for that note */ }
      }
    });
  }

  /** Forget history of notes that were deleted a long time ago (the folder keeps it for a month in case of undo or restore). */
  async cleanup(exists, { olderThanMs = 30 * DAY } = {}) {
    let dirs = [];
    try { dirs = await fs.readdir(this.dir); } catch { return 0; }
    let removed = 0;
    for (const d of dirs) {
      const full = path.join(this.dir, d);
      try {
        const meta = JSON.parse(await fs.readFile(path.join(full, 'meta.json'), 'utf8'));
        if (await exists(meta.path)) continue;
        const files = (await fs.readdir(full)).filter((f) => /^\d+\.md$/.test(f));
        const newest = Math.max(0, ...files.map((f) => Number(f.slice(0, -3))));
        if (this.now() - newest > olderThanMs) { await fs.rm(full, { recursive: true, force: true }); removed++; }
      } catch { /* leave anything we do not understand alone */ }
    }
    return removed;
  }
}
