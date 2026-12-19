// The graph view: notes as dots, [[links]] as lines, drawn on one canvas. Pan by dragging the background, zoom with the
// wheel or a pinch, drag a dot to move it, hover for the title, click to open the note.
import { Simulation, fitView } from '/graph-core.js';

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export function createGraphView(host, { onOpen = () => {} } = {}) {
  const canvas = document.createElement('canvas');
  canvas.className = 'graph-canvas';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'Graph of your notes. Click a dot to open the note.');
  const tip = document.createElement('div');
  tip.className = 'graph-tip';
  tip.hidden = true;
  host.append(canvas, tip);
  const ctx = canvas.getContext('2d');

  let sim = new Simulation({ nodes: [], edges: [] });
  let view = { x: 0, y: 0, k: 1 };
  let target = null;           // view we are easing towards (after "Fit" or a filter change)
  let w = 0, h = 0, dpr = 1;
  let currentId = null;
  let hoverId = null;
  let colors = {};
  let raf = 0;
  let adj = new Map();         // id -> Set of neighbour ids
  let drag = null;             // { node, moved } or { pan, x, y, vx, vy, moved }
  let frames = 0;

  const readColors = () => {
    colors = { text: css('--text'), text2: css('--text-2'), muted: css('--muted'), line: css('--line'), bg: css('--bg'), ink: css('--ink'), raise: css('--bg-raise') };
  };
  readColors();
  const themeWatch = new MutationObserver(() => { readColors(); wake(); });
  themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  function resize() {
    const r = host.getBoundingClientRect();
    if (!r.width || !r.height) return;
    dpr = window.devicePixelRatio || 1;
    w = r.width; h = r.height;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
    wake();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(host);

  const toWorld = (sx, sy) => ({ x: (sx - view.x) / view.k, y: (sy - view.y) / view.k });
  const toScreen = (x, y) => ({ x: x * view.k + view.x, y: y * view.k + view.y });

  function hit(sx, sy) {
    const p = toWorld(sx, sy);
    let best = null, bd = Infinity;
    for (const n of sim.nodes) {
      const d = Math.hypot(n.x - p.x, n.y - p.y);
      const reach = n.r + 5 / view.k;
      if (d <= reach && d < bd) { best = n; bd = d; }
    }
    return best;
  }

  function wake() { if (!raf) raf = requestAnimationFrame(frame); }

  function frame() {
    raf = 0;
    frames++;
    let busy = false;
    if (!sim.settled || drag?.node) { sim.tick(); busy = true; }
    if (target) {
      const e = 0.2;
      view.x += (target.x - view.x) * e; view.y += (target.y - view.y) * e; view.k += (target.k - view.k) * e;
      if (Math.abs(target.x - view.x) + Math.abs(target.y - view.y) + Math.abs(target.k - view.k) * 100 < 0.5) { view = { ...target }; target = null; } else busy = true;
    }
    draw();
    if (busy) wake();
  }

  function draw() {
    if (!w) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.translate(view.x, view.y);
    ctx.scale(view.k, view.k);
    const focus = hoverId || null;
    const near = focus ? adj.get(focus) || new Set() : null;
    const dim = (id) => focus && id !== focus && !near.has(id);
    // links
    ctx.lineWidth = 1 / view.k;
    for (const l of sim.links) {
      const hot = focus && (l.a.id === focus || l.b.id === focus);
      const cur = currentId && (l.a.id === currentId || l.b.id === currentId);
      ctx.globalAlpha = focus ? (hot ? 0.85 : 0.07) : cur ? 0.7 : 0.32;
      ctx.strokeStyle = hot ? colors.text : cur ? colors.ink : colors.text2;
      ctx.lineWidth = (hot || cur ? 1.4 : 1) / view.k;
      ctx.beginPath();
      ctx.moveTo(l.a.x, l.a.y);
      ctx.lineTo(l.b.x, l.b.y);
      ctx.stroke();
    }
    // dots
    for (const n of sim.nodes) {
      const isCur = n.id === currentId;
      const isHover = n.id === hoverId;
      ctx.globalAlpha = dim(n.id) ? 0.18 : 1;
      ctx.beginPath();
      ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
      ctx.fillStyle = isCur ? colors.ink : isHover ? colors.text : colors.text2;
      ctx.fill();
      if (isCur) {
        ctx.globalAlpha = 0.5;
        ctx.lineWidth = 1.5 / view.k;
        ctx.strokeStyle = colors.ink;
        ctx.beginPath();
        ctx.arc(n.x, n.y, n.r + 4 / view.k * 1.2, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.restore();
    // labels (in screen space so the text stays crisp and the same size)
    ctx.font = '12px -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    const many = sim.nodes.length > 60;
    const allLabels = view.k >= (many ? 1.5 : 0.85);
    const labelled = [];
    for (const n of sim.nodes) {
      const isCur = n.id === currentId;
      const isHover = n.id === hoverId;
      const isNear = !!near?.has(n.id);
      if (!(isCur || isHover || isNear || (allLabels && !dim(n.id)) || (!many && sim.nodes.length <= 14))) continue;
      const s = toScreen(n.x, n.y);
      if (s.x < -80 || s.x > w + 80 || s.y < -20 || s.y > h + 20) continue;
      labelled.push({ n, s, strong: isCur || isHover });
    }
    labelled.sort((a, b) => Number(a.strong) - Number(b.strong));
    for (const { n, s, strong } of labelled) {
      const text = n.data.title.length > 34 ? `${n.data.title.slice(0, 33)}…` : n.data.title;
      const x = s.x + (n.r * view.k + 6);
      ctx.globalAlpha = strong ? 1 : dim(n.id) ? 0.2 : 0.82;
      ctx.lineWidth = 4;
      ctx.strokeStyle = colors.bg;
      ctx.lineJoin = 'round';
      ctx.strokeText(text, x, s.y);
      ctx.fillStyle = n.id === currentId ? colors.ink : colors.text;
      ctx.font = `${n.id === currentId || strong ? '600 ' : ''}12px -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`;
      ctx.fillText(text, x, s.y);
    }
    ctx.globalAlpha = 1;
  }

  function showTip(n, sx, sy) {
    if (!n) { tip.hidden = true; return; }
    const d = n.data;
    tip.innerHTML = '';
    const t = document.createElement('div'); t.className = 'gt-title'; t.textContent = d.title;
    const m = document.createElement('div'); m.className = 'gt-meta';
    m.textContent = [d.folder, `${d.links} link${d.links === 1 ? '' : 's'} out`, `${d.backlinks} in`].filter(Boolean).join(' · ');
    tip.append(t, m);
    tip.hidden = false;
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    tip.style.left = `${Math.max(8, Math.min(sx + 14, w - tw - 8))}px`;
    tip.style.top = `${Math.max(8, Math.min(sy + 14, h - th - 8))}px`;
  }

  function local(e) {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  canvas.addEventListener('pointermove', (e) => {
    const p = local(e);
    if (drag?.node) {
      const wp = toWorld(p.x, p.y);
      drag.node.x = wp.x; drag.node.y = wp.y;
      drag.moved = drag.moved || Math.hypot(p.x - drag.sx, p.y - drag.sy) > 4;
      sim.reheat(0.25);
      wake();
      return;
    }
    if (drag?.pan) {
      view.x = drag.vx + (p.x - drag.sx); view.y = drag.vy + (p.y - drag.sy);
      drag.moved = drag.moved || Math.hypot(p.x - drag.sx, p.y - drag.sy) > 4;
      target = null;
      tip.hidden = true;
      wake();
      return;
    }
    const n = hit(p.x, p.y);
    const id = n?.id || null;
    canvas.style.cursor = n ? 'pointer' : 'grab';
    if (id !== hoverId) { hoverId = id; wake(); }
    showTip(n, p.x, p.y);
  });
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const p = local(e);
    const n = hit(p.x, p.y);
    canvas.setPointerCapture(e.pointerId);
    target = null;
    if (n) { drag = { node: n, sx: p.x, sy: p.y, moved: false }; n.fixed = true; }
    else { drag = { pan: true, sx: p.x, sy: p.y, vx: view.x, vy: view.y, moved: false }; canvas.style.cursor = 'grabbing'; }
  });
  const end = (e) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (d.node) { d.node.fixed = false; if (!d.moved) onOpen(d.node.id, d.node.data); }
    canvas.style.cursor = 'grab';
    wake();
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('pointerleave', () => { if (!drag) { hoverId = null; tip.hidden = true; wake(); } });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const p = local(e);
    // A pinch on a trackpad arrives as a ctrl+wheel with small deltas; a mouse wheel as larger steps.
    const speed = e.ctrlKey ? 0.012 : 0.0016;
    const k = Math.max(0.08, Math.min(6, view.k * Math.exp(-e.deltaY * speed)));
    const wp = toWorld(p.x, p.y);
    view.k = k;
    view.x = p.x - wp.x * k; view.y = p.y - wp.y * k;
    target = null;
    wake();
  }, { passive: false });
  canvas.addEventListener('dblclick', (e) => { if (!hit(local(e).x, local(e).y)) fit(); });

  function fit(animate = true) {
    const v = fitView(sim.nodes, w, h, 56);
    if (animate && frames > 2) target = v; else view = v;
    wake();
  }

  function setData(graph, { current = null, keep = true } = {}) {
    const prev = keep ? new Map(sim.nodes.map((n) => [n.id, { x: n.x, y: n.y }])) : null;
    const had = sim.nodes.length;
    currentId = current;
    sim.setGraph(graph, prev);
    adj = new Map(sim.nodes.map((n) => [n.id, new Set()]));
    for (const l of sim.links) { adj.get(l.a.id).add(l.b.id); adj.get(l.b.id).add(l.a.id); }
    hoverId = null;
    tip.hidden = true;
    resize();
    // Lay it out before the first frame so nothing flies around; then ease into view.
    if (!prev || !had) sim.settle(160); else sim.settle(40);
    if (!had || !keep) fit(false); else fit(true);
    wake();
  }

  function setCurrent(id) { currentId = id; wake(); }

  function destroy() {
    cancelAnimationFrame(raf); ro.disconnect(); themeWatch.disconnect(); canvas.remove(); tip.remove();
  }

  return {
    setData, setCurrent, fit, resize, destroy, redraw: wake,
    get nodeCount() { return sim.nodes.length; },
    get edgeCount() { return sim.links.length; },
    /** For tests: where a note's dot is, in pixels inside the graph area. */
    pointOf(id) { const n = sim.byId.get(id); return n ? toScreen(n.x, n.y) : null; },
    stats() { return { nodes: sim.nodes.length, links: sim.links.length, settled: sim.settled, k: view.k, current: currentId, hover: hoverId, frames }; },
  };
}
