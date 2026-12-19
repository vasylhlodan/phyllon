// Markdown helpers: wikilinks, tags, tasks, link rewriting.
// Everything here is pure and synchronous so it is easy to test.

const WIKILINK_RE = /\[\[([^\[\]\n|#]+?)(#[^\[\]\n|]*)?(\|[^\[\]\n]*)?\]\]/g;
// A tag starts after whitespace or "(" and must contain at least one letter.
const TAG_RE = /(^|[\s(])#([\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*)/gu;

/** Replace fenced code blocks and inline code with spaces (keeps offsets stable). */
export function maskCode(text) {
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  return text
    .replace(/^(```|~~~)[^\n]*\n[\s\S]*?(^\1[^\n]*$|(?![\s\S]))/gm, blank)
    .replace(/`[^`\n]+`/g, blank);
}

export function titleFromPath(p) {
  const base = p.split('/').pop();
  return base.replace(/\.md$/i, '');
}

export function normalizeTitle(t) {
  return t.trim().toLowerCase();
}

/** All [[wikilinks]] in a note: { target, heading, alias, index } */
export function parseLinks(text) {
  const masked = maskCode(text);
  const out = [];
  for (const m of masked.matchAll(WIKILINK_RE)) {
    out.push({
      target: m[1].trim(),
      heading: m[2] ? m[2].slice(1).trim() : null,
      alias: m[3] ? m[3].slice(1).trim() : null,
      index: m.index,
      raw: m[0],
    });
  }
  return out;
}

/** All #tags in a note, lowercased, unique. Nested tags also count their parents. */
export function parseTags(text) {
  const masked = maskCode(text).replace(WIKILINK_RE, (s) => ' '.repeat(s.length));
  const tags = new Set();
  for (const m of masked.matchAll(TAG_RE)) {
    const tag = m[2].replace(/[-_/]+$/, '');
    if (!/\p{L}/u.test(tag)) continue; // "#1" is not a tag
    tags.add(tag.toLowerCase());
  }
  return [...tags].sort();
}

/** Expand nested tags into their parents: "a/b/c" -> a, a/b, a/b/c */
export function expandTag(tag) {
  const parts = tag.split('/');
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}

export function parseTasks(text) {
  const tasks = [];
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    const m = line.match(/^\s*[-*+] \[([ xX])\] (.*)$/);
    if (m) tasks.push({ line: i, done: m[1] !== ' ', text: m[2] });
  });
  return tasks;
}

/** First non-empty, non-heading line, for list excerpts. */
export function excerpt(text, max = 140) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const body = lines.find((l) => !l.startsWith('#') || /^#[^\s#]/.test(l)) || '';
  const clean = body.replace(WIKILINK_RE, (_, t, h, a) => (a ? a.slice(1) : t)).replace(/[*_`>]/g, '');
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean;
}

/** Rewrite [[Old]], [[Old#h]], [[Old|alias]] to point at newTitle. Returns { text, count }. */
export function rewriteLinks(text, oldTitle, newTitle) {
  let count = 0;
  const want = normalizeTitle(oldTitle);
  const out = text.replace(WIKILINK_RE, (raw, target, heading, alias) => {
    const t = target.trim();
    const bare = t.includes('/') ? t.split('/').pop() : t;
    if (normalizeTitle(t) !== want && normalizeTitle(bare) !== want) return raw;
    count++;
    const prefix = t.includes('/') ? t.slice(0, t.lastIndexOf('/') + 1) : '';
    return `[[${prefix}${newTitle}${heading || ''}${alias || ''}]]`;
  });
  return { text: out, count };
}

/**
 * Rewrite path-style links ([[Folder/Note]]) after notes moved. `pairs` are { from, to } vault paths
 * (with .md). Links by title only ([[Note]]) are untouched: they keep resolving after a move.
 */
export function rewritePathLinks(text, pairs) {
  const map = new Map(pairs.map((p) => [normalizeTitle(p.from.replace(/\.md$/i, '')), p.to.replace(/\.md$/i, '')]));
  let count = 0;
  const out = text.replace(WIKILINK_RE, (raw, target, heading, alias) => {
    const t = target.trim();
    if (!t.includes('/')) return raw;
    const to = map.get(normalizeTitle(t.replace(/\.md$/i, '')));
    if (to == null) return raw;
    count++;
    return `[[${to}${heading || ''}${alias || ''}]]`;
  });
  return { text: out, count };
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Find plain-text mentions of `title` that are not already inside a [[link]] or code.
 * Returns [{ index, length, context }].
 */
export function findMentions(text, title) {
  if (title.trim().length < 3) return [];
  const masked = maskCode(text).replace(WIKILINK_RE, (s) => ' '.repeat(s.length));
  const re = new RegExp(`(?<![\\p{L}\\p{N}_#\\[])${escapeRe(title)}(?![\\p{L}\\p{N}_])`, 'giu');
  const out = [];
  for (const m of masked.matchAll(re)) {
    out.push({ index: m.index, length: m[0].length, context: contextAround(text, m.index, m[0].length) });
  }
  return out;
}

export function contextAround(text, index, length = 0, radius = 60) {
  const start = Math.max(0, text.lastIndexOf('\n', index) + 1, index - radius);
  let end = text.indexOf('\n', index + length);
  if (end === -1) end = text.length;
  end = Math.min(end, index + length + radius);
  let s = text.slice(start, end).trim();
  if (start > 0 && text[start - 1] !== '\n') s = '…' + s;
  if (end < text.length && text[end] !== '\n') s = s + '…';
  return s;
}

/** Wrap the first unlinked mention of title in [[ ]]. Returns null if none. */
export function linkFirstMention(text, title) {
  const [m] = findMentions(text, title);
  if (!m) return null;
  const found = text.slice(m.index, m.index + m.length);
  const link = found === title ? `[[${title}]]` : `[[${title}|${found}]]`;
  return text.slice(0, m.index) + link + text.slice(m.index + m.length);
}

// ---------------------------------------------------------------- images

// ![alt](url) or ![alt](url "title"). Group 3 is the URL (angle brackets and whitespace excluded).
const IMAGE_RE = /(!\[[^\]\n]*\]\(\s*<?)([^)\s>]+)([^)\n]*\))/g;

/** An image URL that points at a file next to the vault (not http(s), data:, //host or vault-absolute "/x"). */
export function isRelativeUrl(u) {
  return !!u && !/^[a-z][a-z0-9+.-]*:/i.test(u) && !u.startsWith('//') && !u.startsWith('/') && !u.startsWith('#');
}

/** All local image paths a note shows, as vault-relative paths (resolved against the note's folder). */
export function localImages(text, folder = '') {
  const out = [];
  for (const m of maskCode(text).matchAll(IMAGE_RE)) {
    const url = m[2];
    if (!isRelativeUrl(url) && !(url.startsWith('/') && !url.startsWith('//'))) continue;
    const p = resolveAgainst(url.startsWith('/') ? '' : folder, url);
    if (p) out.push(p);
  }
  return out;
}

function decode(s) { try { return decodeURIComponent(s); } catch { return s; } }

/** Resolve a (possibly ../) relative URL against a vault folder. Returns a vault path, or null when it climbs out of the vault. */
export function resolveAgainst(folder, url) {
  const parts = String(folder || '').split('/').filter(Boolean);
  const rel = decode(String(url).split(/[?#]/)[0]);
  for (const seg of rel.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') { if (!parts.length) return null; parts.pop(); } else parts.push(seg);
  }
  return parts.length ? parts.join('/') : null;
}

/** The URL that reaches `target` (a vault path) from a note in `folder`: "attachments/a.png" or "../attachments/a.png". */
export function relativeUrl(folder, target) {
  const from = String(folder || '').split('/').filter(Boolean);
  const to = String(target).split('/').filter(Boolean);
  let i = 0;
  while (i < from.length && i < to.length - 1 && from[i] === to[i]) i++;
  return [...Array(from.length - i).fill('..'), ...to.slice(i)].map((s) => (s === '..' ? s : encodeURIComponent(s))).join('/');
}

/**
 * A note moved from `fromFolder` to `toFolder` (alone, or inside a moved/renamed folder). Relative image links keep pointing
 * at the same files: `moves` are the { from, to } vault paths of whatever moved with it (the note itself, or the folder),
 * so a picture that moved along keeps its place while one that stayed behind gets a new "../" path.
 * Returns { text, count }.
 */
export function rewriteImageLinks(text, { fromFolder = '', toFolder = '', moves = [] } = {}) {
  let count = 0;
  const masked = maskCode(text);
  const edits = [];
  for (const m of masked.matchAll(IMAGE_RE)) {
    const url = m[2];
    if (!isRelativeUrl(url)) continue;
    const abs = resolveAgainst(fromFolder, url);
    if (!abs) continue;
    let target = abs;
    for (const mv of moves) {
      if (abs === mv.from || abs.startsWith(mv.from + '/')) { target = mv.to + abs.slice(mv.from.length); break; }
    }
    const next = relativeUrl(toFolder, target);
    const suffix = (url.match(/[?#].*$/) || [''])[0];
    if (next + suffix === url) continue;
    const at = m.index + m[1].length;
    edits.push({ at, len: url.length, text: next + suffix });
    count++;
  }
  let out = text;
  for (const e of edits.reverse()) out = out.slice(0, e.at) + e.text + out.slice(e.at + e.len);
  return { text: out, count };
}
