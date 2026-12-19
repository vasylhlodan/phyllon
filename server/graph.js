// The link graph: notes are nodes, [[links]] are edges. Pure functions over the vault's note index.
import { normalizeTitle } from './markdown.js';

/**
 * notes: [{ path, title, folder, tags, links: [{ target }] }]
 * Returns { nodes: [{ id, title, folder, tags, links, backlinks }], edges: [{ source, target }] }.
 * Link targets resolve like the editor does: "Folder/Note" by path, otherwise by title, preferring a note in the same folder.
 * Edges are directed, unique and never point at the note itself; links to notes that do not exist are left out.
 */
export function buildGraph(notes) {
  const byPath = new Map();
  const byTitle = new Map();
  for (const n of notes) {
    byPath.set(normalizeTitle(n.path.replace(/\.md$/i, '')), n.path);
    const t = normalizeTitle(n.title);
    if (!byTitle.has(t)) byTitle.set(t, []);
    byTitle.get(t).push(n);
  }
  const resolve = (target, from) => {
    const want = normalizeTitle(target.replace(/\.md$/i, ''));
    if (want.includes('/') && byPath.has(want)) return byPath.get(want);
    const matches = byTitle.get(want.split('/').pop());
    if (!matches) return null;
    const folder = from.folder;
    return (matches.find((m) => m.folder === folder) || [...matches].sort((a, b) => a.path.length - b.path.length)[0]).path;
  };
  const edges = [];
  const seen = new Set();
  const out = new Map(notes.map((n) => [n.path, 0]));
  const inn = new Map(notes.map((n) => [n.path, 0]));
  for (const n of notes) {
    for (const l of n.links || []) {
      const to = resolve(l.target, n);
      if (!to || to === n.path) continue;
      const key = `${n.path}\u0000${to}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ source: n.path, target: to });
      out.set(n.path, out.get(n.path) + 1);
      inn.set(to, inn.get(to) + 1);
    }
  }
  const nodes = notes.map((n) => ({ id: n.path, title: n.title, folder: n.folder || '', tags: n.tags || [], links: out.get(n.path), backlinks: inn.get(n.path) }));
  return { nodes, edges };
}
