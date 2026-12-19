import test from 'node:test';
import assert from 'node:assert/strict';
import { Vault } from '../../server/vault.js';
import { buildGraph } from '../../server/graph.js';
import { neighborhood, filterGraph, Simulation, fitView } from '../../public/graph-core.js';
import { tmpDir } from './helpers.js';

const note = (path, links = [], tags = []) => ({ path, title: path.split('/').pop().replace(/\.md$/, ''), folder: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '', tags, links: links.map((target) => ({ target })) });

test('buildGraph: edges follow [[links]] by title or path, dedupe, skip self and missing notes', () => {
  const g = buildGraph([
    note('A.md', ['B', 'b', 'Work/C', 'Missing', 'A']),
    note('B.md', ['A']),
    note('Work/C.md', []),
    note('Work/D.md', ['C']),
  ]);
  const key = (e) => `${e.source}>${e.target}`;
  assert.deepEqual(g.edges.map(key).sort(), ['A.md>B.md', 'A.md>Work/C.md', 'B.md>A.md', 'Work/D.md>Work/C.md'].sort());
  const a = g.nodes.find((n) => n.id === 'A.md');
  assert.equal(a.links, 2);
  assert.equal(a.backlinks, 1);
  assert.equal(g.nodes.find((n) => n.id === 'Work/C.md').backlinks, 2);
});

test('buildGraph prefers a same-folder note when two share a title', () => {
  const g = buildGraph([note('X/Same.md'), note('Y/Same.md'), note('Y/From.md', ['Same'])]);
  assert.deepEqual(g.edges, [{ source: 'Y/From.md', target: 'Y/Same.md' }]);
});

test('vault.graph() reads the real notes', async () => {
  const v = new Vault(await tmpDir());
  await v.write('A.md', 'see [[B]]');
  await v.write('B.md', 'x');
  const g = await v.graph();
  assert.equal(g.nodes.length, 2);
  assert.deepEqual(g.edges, [{ source: 'A.md', target: 'B.md' }]);
});

const chain = { nodes: ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, title: id, folder: id < 'c' ? 'one' : 'two', tags: id === 'a' ? ['x/y'] : id === 'e' ? ['x'] : [], links: 0, backlinks: 0 })), edges: [['a', 'b'], ['b', 'c'], ['c', 'd']].map(([source, target]) => ({ source, target })) };

test('neighborhood: this note and the notes within N links, in either direction', () => {
  const ids = (g) => g.nodes.map((n) => n.id).sort().join('');
  assert.equal(ids(neighborhood(chain, 'b', 1)), 'abc');
  assert.equal(ids(neighborhood(chain, 'b', 2)), 'abcd');
  assert.equal(ids(neighborhood(chain, 'e', 1)), 'e');
  assert.equal(neighborhood(chain, 'b', 1).edges.length, 2);
  assert.equal(ids(neighborhood(chain, 'nope', 1)), '');
});

test('filterGraph: by tag (nested tags count for their parent), by folder, and hide unlinked notes', () => {
  const ids = (g) => g.nodes.map((n) => n.id).sort().join('');
  assert.equal(ids(filterGraph(chain, { tag: 'x' })), 'ae');
  assert.equal(ids(filterGraph(chain, { tag: 'x/y' })), 'a');
  assert.equal(ids(filterGraph(chain, { folder: 'two' })), 'cde');
  assert.equal(filterGraph(chain, { folder: 'two' }).edges.length, 1, 'only edges between notes that are still shown');
  assert.equal(ids(filterGraph(chain, { hideOrphans: true })), 'abcd');
  assert.equal(ids(filterGraph(chain, {})), 'abcde');
});

test('the layout settles, keeps linked notes closer than unrelated ones, and is fast for a few hundred notes', () => {
  const sim = new Simulation(chain, { seed: 1 });
  sim.settle(300);
  const d = (a, b) => Math.hypot(sim.byId.get(a).x - sim.byId.get(b).x, sim.byId.get(a).y - sim.byId.get(b).y);
  assert.ok(d('a', 'b') < d('a', 'e'), 'linked notes sit closer');
  assert.ok(sim.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y)));

  // 400 notes, ~3 links each
  const N = 400;
  const nodes = Array.from({ length: N }, (_, i) => ({ id: `n${i}`, title: `n${i}`, folder: '', tags: [], links: 0, backlinks: 0 }));
  const edges = [];
  for (let i = 1; i < N; i++) { edges.push({ source: `n${i}`, target: `n${Math.floor(Math.random() * i)}` }); if (i % 3 === 0) edges.push({ source: `n${i}`, target: `n${Math.floor(Math.random() * i)}` }); }
  const big = new Simulation({ nodes, edges }, { seed: 2 });
  const t0 = performance.now();
  for (let i = 0; i < 20; i++) big.tick();
  const perTick = (performance.now() - t0) / 20;
  assert.ok(perTick < 8, `a tick takes ${perTick.toFixed(1)} ms with 400 notes (budget 8 ms)`);
  const t1 = performance.now();
  big.settle(150);
  assert.ok(performance.now() - t1 < 1500, 'the first layout is ready in well under 1.5 s');
});

test('fitView centres everything inside the window', () => {
  const v = fitView([{ x: -100, y: -50 }, { x: 300, y: 150 }], 800, 600, 40);
  assert.ok(v.k > 0);
  assert.ok(Math.abs((v.x - 100 * v.k) - (800 - (v.x + 300 * v.k))) < 1, 'equal space left and right');
  assert.ok(Math.abs((v.y - 50 * v.k) - (600 - (v.y + 150 * v.k))) < 1, 'and above and below');
  assert.deepEqual(fitView([], 800, 600), { x: 400, y: 300, k: 1 });
});
