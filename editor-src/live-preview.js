// Live-preview decorations for a Markdown document in CodeMirror 6.
//
// The document stays plain Markdown. We only decorate it: headings get big, quotes get a bar, **bold** turns
// bold, images show up, and the syntax characters (`##`, `>`, `**`, `[[`, `](url)`, ...) are hidden, except on
// the lines the cursor is on, where they are shown dimmed so you can edit them (Bear / Obsidian style).
import { syntaxTree } from '@codemirror/language';
import { Decoration, WidgetType } from '@codemirror/view';

const WIKILINK = /\[\[([^\[\]\n|#]+?)(#[^\[\]\n|]*)?(\|[^\[\]\n]*)?\]\]/g;
const TAG = /(^|[\s(])#([\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*)/gu;

class Widget extends WidgetType {
  constructor(key) { super(); this.key = key; }
  eq(o) { return o.constructor === this.constructor && o.key === this.key; }
  ignoreEvent() { return false; }
}

class BulletWidget extends Widget {
  constructor(key) { super(key); }
  toDOM() { const s = document.createElement('span'); s.className = 'cm-bullet'; s.textContent = '•'; return s; }
}

export class CheckboxWidget extends Widget {
  constructor(checked, from) { super(`${checked}`); this.checked = checked; this.from = from; }
  toDOM() {
    const s = document.createElement('span');
    s.className = 'cm-checkbox' + (this.checked ? ' checked' : '');
    s.setAttribute('role', 'checkbox');
    s.setAttribute('aria-checked', String(this.checked));
    s.dataset.from = String(this.from);
    return s;
  }
}

class HrWidget extends Widget {
  constructor() { super('hr'); }
  toDOM() { const s = document.createElement('span'); s.className = 'cm-hr-line'; return s; }
}

/** "![alt|300](x.png)": the alt text may end in |width, the size the picture is shown at (other note apps read it the same way). */
export function splitAlt(alt) {
  const m = /^(.*?)\s*\|\s*(\d{2,4})$/.exec(String(alt || ''));
  return m ? { alt: m[1], width: Number(m[2]) } : { alt: String(alt || ''), width: null };
}

/** The Markdown for an image with a new width (or none): "![alt|300](url)". Returns null if `text` is not an image. */
export function withImageWidth(text, width) {
  const m = /^!\[([^\]]*)\]/.exec(text);
  if (!m) return null;
  const { alt } = splitAlt(m[1]);
  return `![${alt}${width ? `|${width}` : ''}]${text.slice(m[0].length)}`;
}

class ImageWidget extends Widget {
  constructor(src, rawAlt, inline, from, to) {
    super(`${src}\n${rawAlt}\n${inline}\n${from}`);
    this.src = src; this.rawAlt = rawAlt; this.inline = inline; this.from = from; this.to = to;
  }
  toDOM(view) {
    const { alt, width } = splitAlt(this.rawAlt);
    const wrap = document.createElement('span');
    wrap.className = 'cm-image' + (this.inline ? ' cm-image-below' : '');
    const img = document.createElement('img');
    img.alt = alt;
    img.src = this.src;
    img.draggable = false;
    if (width) { img.style.width = `${width}px`; wrap.classList.add('sized'); }
    img.addEventListener('error', () => { wrap.classList.add('broken'); wrap.textContent = `Image not found${alt ? `: ${alt}` : ''}`; });
    // A small handle in the corner resizes the picture; the width is written into the alt text. Double-click puts it back to fit.
    const grip = document.createElement('span');
    grip.className = 'cm-image-grip';
    grip.title = 'Drag to resize. Double-click to reset.';
    const write = (w) => {
      if (!view || !view.dom.isConnected) return;
      const cur = view.state.sliceDoc(this.from, this.to);
      const next = withImageWidth(cur, w);
      if (next && next !== cur) view.dispatch({ changes: { from: this.from, to: this.to, insert: next }, userEvent: 'input.resize' });
    };
    grip.addEventListener('mousedown', (e) => {
      e.preventDefault(); e.stopPropagation();
      const startX = e.clientX;
      const start = img.getBoundingClientRect().width;
      const max = Math.floor(wrap.parentElement?.getBoundingClientRect().width || 800);
      let w = Math.round(start);
      const move = (ev) => { w = Math.max(48, Math.min(max, Math.round(start + ev.clientX - startX))); img.style.width = `${w}px`; wrap.classList.add('sized'); };
      const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); write(w >= max - 2 ? null : w); };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
    grip.addEventListener('dblclick', (e) => { e.preventDefault(); e.stopPropagation(); write(null); });
    wrap.append(img, grip);
    return wrap;
  }
  ignoreEvent(e) { return !!e.target?.closest?.('.cm-image-grip'); }
}

const mark = (cls, attrs) => Decoration.mark({ class: cls, attributes: attrs });
const line = (cls, attrs) => Decoration.line({ class: cls, attributes: attrs });
const HIDE = Decoration.replace({});

/**
 * Build the decorations for the given visible ranges.
 * @param state EditorState (with the markdown language)
 * @param opts.active  Set of line numbers being edited (syntax shown), or null when nothing is.
 * @param opts.exists  (title) => bool: does a note with this title exist (for broken-link styling)
 * @param opts.resolveImage (url) => string|null
 * @returns {{ deco: DecorationSet, atomic: DecorationSet }}
 */
export function buildDecorations(state, { ranges, active = null, exists = () => true, resolveImage = (u) => u } = {}) {
  const doc = state.doc;
  const out = []; // { from, to, d }
  const atomic = [];
  const skip = []; // [from, to] where wikilinks and tags are not recognised (code, urls)
  const quoteDepth = new Map();
  const isActive = (pos) => !!active && active.has(doc.lineAt(pos).number);
  const add = (from, to, d) => { out.push({ from, to, d }); };
  const hide = (from, to) => {
    if (to <= from) return;
    out.push({ from, to, d: HIDE });
    atomic.push({ from, to, d: HIDE });
  };
  /** A syntax marker: hidden on inactive lines, dimmed on the line being edited. */
  const marker = (from, to) => {
    if (to <= from) return;
    if (isActive(from)) add(from, to, mark('cm-mark'));
    else hide(from, to);
  };
  const lineDeco = (from, cls, attrs) => add(doc.lineAt(from).from, doc.lineAt(from).from, line(cls, attrs));
  const eachLine = (from, to, fn) => {
    for (let l = doc.lineAt(from); ; l = doc.line(l.number + 1)) {
      fn(l);
      if (l.to >= to || l.number >= doc.lines) break;
    }
  };

  const tree = syntaxTree(state);
  for (const r of ranges) {
    tree.iterate({
      from: r.from,
      to: r.to,
      enter: (node) => {
        const { name, from, to } = node;
        let m;
        if ((m = /^ATXHeading(\d)$/.exec(name))) {
          lineDeco(from, `cm-h cm-h${m[1]}`);
        } else if ((m = /^SetextHeading(\d)$/.exec(name))) {
          eachLine(from, to, (l) => add(l.from, l.from, line(`cm-h cm-h${m[1]}`)));
        } else if (name === 'HeaderMark') {
          const p = node.node.parent?.name || '';
          if (p.startsWith('ATX')) {
            const end = doc.sliceString(to, to + 1) === ' ' ? to + 1 : to;
            marker(from, end);
          } else add(from, to, mark('cm-mark'));
        } else if (name === 'QuoteMark') {
          const l = doc.lineAt(from);
          quoteDepth.set(l.number, (quoteDepth.get(l.number) || 0) + 1);
          const end = doc.sliceString(to, to + 1) === ' ' ? to + 1 : to;
          marker(from, end);
        } else if (name === 'FencedCode') {
          const first = doc.lineAt(from);
          const last = doc.lineAt(to);
          eachLine(from, to, (l) => {
            const fence = l.number === first.number || (l.number === last.number && /^\s*(```|~~~)/.test(l.text));
            add(l.from, l.from, line(`cm-codeblock${fence ? ' cm-fence' : ''}${l.number === first.number ? ' cm-codeblock-first' : ''}${l.number === last.number ? ' cm-codeblock-last' : ''}`));
          });
          skip.push([from, to]);
        } else if (name === 'CodeBlock') {
          eachLine(from, to, (l) => add(l.from, l.from, line('cm-codeblock')));
          skip.push([from, to]);
        } else if (name === 'CodeMark' || name === 'CodeInfo') {
          const p = node.node.parent?.name;
          if (p === 'FencedCode') add(from, to, mark('cm-mark'));
          else marker(from, to);
        } else if (name === 'InlineCode') {
          add(from, to, mark('cm-code'));
          skip.push([from, to]);
        } else if (name === 'StrongEmphasis') add(from, to, mark('cm-strong'));
        else if (name === 'Emphasis') add(from, to, mark('cm-em'));
        else if (name === 'Strikethrough') add(from, to, mark('cm-strike'));
        else if (name === 'EmphasisMark' || name === 'StrikethroughMark') marker(from, to);
        else if (name === 'HorizontalRule') {
          if (isActive(from)) add(from, to, mark('cm-mark'));
          else add(from, to, Decoration.replace({ widget: new HrWidget() }));
          lineDeco(from, 'cm-hr');
        } else if (name === 'Link') {
          const marks = [];
          let url = null;
          for (let c = node.node.firstChild; c; c = c.nextSibling) {
            if (c.name === 'LinkMark') marks.push(c);
            else if (c.name === 'URL') url = doc.sliceString(c.from, c.to);
          }
          if (marks.length >= 2 && url !== null) {
            const [open, close] = marks;
            add(open.to, close.from, mark('cm-link', { 'data-url': url, title: url }));
            marker(open.from, open.to);
            if (isActive(from)) add(close.from, to, mark('cm-mark'));
            else hide(close.from, to);
            skip.push([close.from, to]);
          }
        } else if (name === 'Image') {
          const text = doc.sliceString(from, to);
          const mm = /^!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^)]*["'])?\s*\)$/.exec(text);
          const src = mm ? resolveImage(mm[2]) : null;
          skip.push([from, to]);
          if (mm && src) {
            if (isActive(from)) {
              add(from, to, mark('cm-mark'));
              add(to, to, Decoration.widget({ widget: new ImageWidget(src, mm[1], true, from, to), side: 1 }));
            } else {
              const d = Decoration.replace({ widget: new ImageWidget(src, mm[1], false, from, to) });
              out.push({ from, to, d });
              atomic.push({ from, to, d });
            }
          } else add(from, to, mark('cm-mark'));
          return false;
        } else if (name === 'URL' || name === 'Autolink') {
          if (node.node.parent?.name !== 'Link' && node.node.parent?.name !== 'Image') add(from, to, mark('cm-link', { 'data-url': doc.sliceString(from, to).replace(/^<|>$/g, '') }));
          skip.push([from, to]);
        } else if (name === 'ListMark') {
          const par = node.node.parent?.parent?.name;
          const task = node.node.parent?.getChild('Task');
          const txt = doc.sliceString(from, to);
          if (par === 'BulletList') {
            if (task) {
              // `- [ ] ` shows only the checkbox when the line is not being edited.
              marker(from, doc.sliceString(to, to + 1) === ' ' ? to + 1 : to);
            } else if (isActive(from)) add(from, to, mark('cm-mark cm-listmark'));
            else {
              const d = Decoration.replace({ widget: new BulletWidget(txt) });
              out.push({ from, to, d });
              atomic.push({ from, to, d });
            }
          } else add(from, to, mark('cm-listmark'));
        } else if (name === 'TaskMarker') {
          const checked = /x/i.test(doc.sliceString(from, to));
          const d = Decoration.replace({ widget: new CheckboxWidget(checked, from) });
          out.push({ from, to, d });
          atomic.push({ from, to, d });
          if (checked) {
            const l = doc.lineAt(from);
            add(to, l.to, mark('cm-task-done'));
          }
        } else if (name === 'Table') {
          eachLine(from, to, (l) => add(l.from, l.from, line('cm-table')));
        } else if (name === 'TableDelimiter') add(from, to, mark('cm-mark'));
        else if (name === 'HTMLBlock' || name === 'HTMLTag' || name === 'Comment' || name === 'CommentBlock') add(from, to, mark('cm-html'));
        return undefined;
      },
    });
  }

  // Quote bars (nested quotes get a deeper bar).
  for (const [n, depth] of quoteDepth) {
    const l = doc.line(n);
    add(l.from, l.from, line(`cm-quote cm-quote-${Math.min(depth, 3)}`));
  }

  // [[wikilinks]] and #tags: not part of Markdown, found by pattern on the visible lines (not in code or URLs).
  const inSkip = (a, b) => skip.some(([f, t]) => a < t && b > f);
  const seen = new Set();
  for (const r of ranges) {
    for (let l = doc.lineAt(r.from); l.from <= r.to; l = doc.line(l.number + 1)) {
      if (!seen.has(l.number)) {
        seen.add(l.number);
        decorateInline(l);
      }
      if (l.number >= doc.lines) break;
    }
  }

  function decorateInline(l) {
    const text = l.text;
    const hl = l.number;
    const act = !!active && active.has(hl);
    if (text.includes('[[')) {
      for (const m of text.matchAll(WIKILINK)) {
        const a = l.from + m.index;
        const b = a + m[0].length;
        if (inSkip(a, b)) continue;
        const target = m[1].trim();
        const alias = m[3] ? m[3].slice(1).trim() : '';
        const cls = `cm-wikilink${exists(target) ? '' : ' cm-wikilink-missing'}`;
        const attrs = { 'data-target': target };
        const innerFrom = a + 2;
        const innerTo = b - 2;
        if (act) {
          add(a, innerFrom, mark('cm-mark'));
          add(innerFrom, innerTo, mark(cls, attrs));
          add(innerTo, b, mark('cm-mark'));
        } else if (alias) {
          const barAt = a + m[0].indexOf('|', 2 + m[1].length + (m[2] || '').length);
          hide(a, barAt + 1);
          add(barAt + 1, innerTo, mark(cls, attrs));
          hide(innerTo, b);
        } else {
          hide(a, innerFrom);
          add(innerFrom, innerTo, mark(cls, attrs));
          hide(innerTo, b);
        }
      }
    }
    if (text.includes('#')) {
      for (const m of text.matchAll(TAG)) {
        if (!/\p{L}/u.test(m[2])) continue;
        const a = l.from + m.index + m[1].length;
        const b = a + 1 + m[2].length;
        if (inSkip(a, b)) continue;
        add(a, b, mark('cm-tag', { 'data-tag': m[2].toLowerCase() }));
      }
    }
  }

  // Marks and replacements need a non-empty range; lines and widgets are points.
  const toSet = (arr) => Decoration.set(arr.filter(({ from, to, d }) => to > from || d.point !== false || d.spec.widget).filter(({ from, to, d }) => !(d.point === false && to <= from)).map(({ from, to, d }) => d.range(from, to)), true);
  return { deco: toSet(out), atomic: toSet(atomic) };
}
