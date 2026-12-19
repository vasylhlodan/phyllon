// The maths of the graph view, with no DOM so it can be tested: which notes to show, and where to put them.

/** The note `id` and every note within `depth` links of it (a link in either direction counts). */
export function neighborhood(graph, id, depth = 1) {
  if (!graph.nodes.some((n) => n.id === id)) return { nodes: [], edges: [] };
  const adj = new Map();
  for (const e of graph.edges) {
    if (!adj.has(e.source)) adj.set(e.source, []);
    if (!adj.has(e.target)) adj.set(e.target, []);
    adj.get(e.source).push(e.target);
    adj.get(e.target).push(e.source);
  }
  const seen = new Set([id]);
  let frontier = [id];
  for (let d = 0; d < depth; d++) {
    const next = [];
    for (const n of frontier) for (const m of adj.get(n) || []) if (!seen.has(m)) { seen.add(m); next.push(m); }
    frontier = next;
  }
  return { nodes: graph.nodes.filter((n) => seen.has(n.id)), edges: graph.edges.filter((e) => seen.has(e.source) && seen.has(e.target)) };
}

/** Narrow a graph to a tag (nested tags count for their parent), a folder (and its subfolders), and optionally drop unlinked notes. */
export function filterGraph(graph, { tag = '', folder = '', hideOrphans = false } = {}) {
  let nodes = graph.nodes;
  if (tag) nodes = nodes.filter((n) => n.tags.some((t) => t === tag || t.startsWith(tag + '/')));
  if (folder) nodes = nodes.filter((n) => n.folder === folder || n.folder.startsWith(folder + '/'));
  const keep = new Set(nodes.map((n) => n.id));
  const edges = graph.edges.filter((e) => keep.has(e.source) && keep.has(e.target));
  if (hideOrphans) {
    const linked = new Set(edges.flatMap((e) => [e.source, e.target]));
    nodes = nodes.filter((n) => linked.has(n.id));
  }
  return { nodes, edges };
}

/** A view { x, y, k } (screen = world * k + (x, y)) that shows every point inside w by h with some padding. */
export function fitView(points, w, h, pad = 48) {
  if (!points.length) return { x: w / 2, y: h / 2, k: 1 };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of points) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  const bw = Math.max(x1 - x0, 1), bh = Math.max(y1 - y0, 1);
  const k = Math.max(0.05, Math.min(3, (w - pad * 2) / bw, (h - pad * 2) / bh));
  return { x: w / 2 - ((x0 + x1) / 2) * k, y: h / 2 - ((y0 + y1) / 2) * k, k };
}

function rng(seed) { // mulberry32
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const CUT = 170;          // notes farther apart than this do not push each other (keeps a tick linear in the number of notes)
const REPEL = 46;
const SPRING = 0.07;
const GRAVITY = 0.012;
const DAMP = 0.78;

/**
 * A small force layout: linked notes pull together, every note pushes its neighbours away, and a weak pull to the middle
 * keeps unlinked notes in view. Repulsion looks only at nearby notes (a grid), so 500 notes cost about as much per tick as 50 do.
 */
export class Simulation {
  constructor(graph, { seed = 1, prev = null } = {}) {
    this.rand = rng(seed);
    this.alpha = 1;
    this.setGraph(graph, prev);
  }

  /** Replace the notes shown; notes that were already placed (in `prev`, a Map id -> {x, y}) stay where they were. */
  setGraph(graph, prev = null) {
    const deg = new Map();
    for (const e of graph.edges) { deg.set(e.source, (deg.get(e.source) || 0) + 1); deg.set(e.target, (deg.get(e.target) || 0) + 1); }
    const n = graph.nodes.length;
    this.nodes = graph.nodes.map((d, i) => {
      const old = prev?.get(d.id);
      const a = i * 2.399963; // golden angle: an even spiral start
      const rad = 14 * Math.sqrt(i + 1) * (0.8 + this.rand() * 0.4);
      const degree = deg.get(d.id) || 0;
      return { id: d.id, data: d, degree, r: Math.max(3.4, Math.min(13, 3.4 + 1.9 * Math.sqrt(degree))), x: old ? old.x : Math.cos(a) * rad, y: old ? old.y : Math.sin(a) * rad, vx: 0, vy: 0, fixed: false };
    });
    this.byId = new Map(this.nodes.map((d) => [d.id, d]));
    this.links = graph.edges.map((e) => ({ a: this.byId.get(e.source), b: this.byId.get(e.target) })).filter((l) => l.a && l.b);
    this.size = n;
    this.alpha = Math.max(this.alpha, prev ? 0.5 : 1);
  }

  reheat(a = 0.5) { this.alpha = Math.max(this.alpha, a); }
  get settled() { return this.alpha < 0.012; }

  tick() {
    const nodes = this.nodes;
    const alpha = this.alpha;
    // repulsion between nearby notes
    const grid = new Map();
    const key = (cx, cy) => cx * 73856093 ^ cy * 19349663;
    for (const n of nodes) {
      const k = key(Math.floor(n.x / CUT), Math.floor(n.y / CUT));
      const cell = grid.get(k);
      if (cell) cell.push(n); else grid.set(k, [n]);
    }
    for (const n of nodes) {
      const cx = Math.floor(n.x / CUT), cy = Math.floor(n.y / CUT);
      for (let gx = cx - 1; gx <= cx + 1; gx++) {
        for (let gy = cy - 1; gy <= cy + 1; gy++) {
          const cell = grid.get(key(gx, gy));
          if (!cell) continue;
          for (const m of cell) {
            if (m === n || m.id <= n.id) continue;
            let dx = n.x - m.x, dy = n.y - m.y;
            let d2 = dx * dx + dy * dy;
            if (d2 > CUT * CUT) continue;
            if (d2 < 0.01) { dx = this.rand() - 0.5; dy = this.rand() - 0.5; d2 = dx * dx + dy * dy + 0.01; }
            const d = Math.sqrt(d2);
            const min = n.r + m.r + 6;
            const f = (REPEL / Math.max(d, 6)) * alpha + (d < min ? (min - d) * 0.35 : 0);
            const fx = (dx / d) * f, fy = (dy / d) * f;
            n.vx += fx; n.vy += fy; m.vx -= fx; m.vy -= fy;
          }
        }
      }
    }
    // springs along links
    for (const l of this.links) {
      const dx = l.b.x - l.a.x, dy = l.b.y - l.a.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 0.01;
      const len = 34 + l.a.r + l.b.r;
      const f = (d - len) * SPRING * Math.max(alpha, 0.15);
      const fx = (dx / d) * f, fy = (dy / d) * f;
      l.a.vx += fx; l.a.vy += fy; l.b.vx -= fx; l.b.vy -= fy;
    }
    // gravity and integration
    for (const n of nodes) {
      const g = GRAVITY * (n.degree ? 1 : 2.2);
      n.vx -= n.x * g * alpha; n.vy -= n.y * g * alpha;
      if (n.fixed) { n.vx = n.vy = 0; continue; }
      n.vx *= DAMP; n.vy *= DAMP;
      const sp = Math.hypot(n.vx, n.vy);
      if (sp > 28) { n.vx *= 28 / sp; n.vy *= 28 / sp; }
      n.x += n.vx; n.y += n.vy;
    }
    this.alpha *= 0.972;
    return !this.settled;
  }

  /** Run the layout ahead of time so the first frame is already tidy. */
  settle(max = 150) {
    for (let i = 0; i < max && !this.settled; i++) this.tick();
  }
}
