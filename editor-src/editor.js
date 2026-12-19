// The Phyllon writing surface: CodeMirror 6 with a live-preview layer over plain Markdown.
// `createEditor(parent, options)` returns a small textarea-like wrapper so the rest of the app stays simple.
import { Annotation, EditorSelection, EditorState, Prec, StateEffect } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, keymap, placeholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownLanguage, insertNewlineContinueMarkup, deleteMarkupBackward } from '@codemirror/lang-markdown';
import { buildDecorations } from './live-preview.js';

const external = Annotation.define(); // programmatic changes: not user edits, not undoable
const refreshEffect = StateEffect.define();

/** Toggle `**` / `*` / `` ` `` around the selection (or the word under the cursor). */
export function toggleWrap(view, open, close = open) {
  const { state } = view;
  const tr = state.changeByRange((r) => {
    let { from, to } = r;
    if (from === to) {
      const w = state.wordAt(from);
      if (w) ({ from, to } = w);
    }
    const before = state.sliceDoc(Math.max(0, from - open.length), from);
    const after = state.sliceDoc(to, to + close.length);
    if (before === open && after === close) {
      return { changes: [{ from: from - open.length, to: from }, { from: to, to: to + close.length }], range: EditorSelection.range(from - open.length, to - open.length) };
    }
    return { changes: [{ from, insert: open }, { from: to, insert: close }], range: from === to && r.from === r.to ? EditorSelection.cursor(from + open.length) : EditorSelection.range(from + open.length, to + open.length) };
  });
  view.dispatch(state.update(tr, { scrollIntoView: true, userEvent: 'input.format' }));
  return true;
}

function livePreview(opts) {
  const plugin = ViewPlugin.fromClass(class {
    constructor(view) { this.build(view); }
    update(u) {
      if (u.docChanged || u.selectionSet || u.viewportChanged || u.focusChanged || u.transactions.some((t) => t.effects.some((e) => e.is(refreshEffect)))) this.build(u.view);
    }
    build(view) {
      let active = null;
      if (view.hasFocus) {
        active = new Set();
        for (const r of view.state.selection.ranges) {
          const a = view.state.doc.lineAt(r.from).number;
          const b = view.state.doc.lineAt(r.to).number;
          for (let n = a; n <= b; n++) active.add(n);
        }
      }
      const { deco, atomic } = buildDecorations(view.state, {
        ranges: view.visibleRanges.length ? view.visibleRanges : [{ from: 0, to: view.state.doc.length }],
        active,
        exists: opts.exists,
        resolveImage: opts.resolveImage,
      });
      this.decorations = deco;
      this.atomic = atomic;
    }
  }, {
    decorations: (v) => v.decorations,
    provide: (p) => EditorView.atomicRanges.of((view) => view.plugin(p)?.atomic ?? Decoration.none),
  });
  return plugin;
}

export function createEditor(parent, options = {}) {
  const opts = {
    exists: () => true,
    resolveImage: (u) => u,
    onChange: () => {},
    onUpdate: () => {},
    onKeydown: () => false,
    onWikilink: () => {},
    onTag: () => {},
    onUrl: () => {},
    onImages: () => {},
    placeholder: '',
    ...options,
  };

  const mouse = EditorView.domEventHandlers({
    mousedown(e, view) {
      const t = e.target instanceof Element ? e.target : null;
      if (!t) return false;
      const box = t.closest('.cm-checkbox');
      if (box && box.dataset.from !== undefined) {
        e.preventDefault();
        const from = Number(box.dataset.from);
        const cur = view.state.sliceDoc(from, from + 3);
        if (/^\[[ xX]\]$/.test(cur)) view.dispatch({ changes: { from, to: from + 3, insert: /x/i.test(cur) ? '[ ]' : '[x]' }, userEvent: 'input.check' });
        return true;
      }
      // Links, tags and URLs follow with ⌘/Ctrl+click anywhere, and with a plain click when the line is shown
      // as rendered text (the cursor is not on it). On the line being edited a click just places the cursor.
      let el = t.closest('.cm-wikilink, .cm-tag, .cm-link');
      if (!el) return false;
      if (!(e.metaKey || e.ctrlKey)) {
        if (e.button !== 0 || e.shiftKey || e.altKey || e.detail > 1) return false;
        const doc = view.state.doc;
        let at;
        try { at = doc.lineAt(view.posAtDOM(el)).number; } catch { return false; }
        const sel = view.state.selection.main;
        if (view.hasFocus && at === doc.lineAt(sel.head).number) return false;
        if (!sel.empty && view.hasFocus) return false;
      }
      if ((el = t.closest('.cm-wikilink'))) { e.preventDefault(); opts.onWikilink(el.dataset.target); return true; }
      if ((el = t.closest('.cm-tag'))) { e.preventDefault(); opts.onTag(el.dataset.tag); return true; }
      if ((el = t.closest('.cm-link'))) { e.preventDefault(); opts.onUrl(el.dataset.url); return true; }
      return false;
    },
  });

  /** Pictures on the clipboard or being dragged in (but not when text came with them: copying cells from a spreadsheet also puts a picture of them there). */
  const pictures = (dt, { needsNoText }) => {
    if (!dt) return [];
    const files = [...(dt.files || [])].filter((f) => /^image\//.test(f.type));
    if (!files.length) return [];
    if (needsNoText && [...(dt.types || [])].includes('text/plain') && dt.getData('text/plain').trim()) return [];
    return files;
  };
  const media = EditorView.domEventHandlers({
    paste(e, view) {
      const files = pictures(e.clipboardData, { needsNoText: true });
      if (!files.length) return false;
      e.preventDefault();
      opts.onImages(files, view.state.selection.main.head, 'paste');
      return true;
    },
    dragover(e) {
      if (![...(e.dataTransfer?.types || [])].includes('Files')) return false;
      e.preventDefault();
      return true;
    },
    drop(e, view) {
      const files = pictures(e.dataTransfer, { needsNoText: false });
      if (!files.length) return false;
      e.preventDefault();
      const at = view.posAtCoords({ x: e.clientX, y: e.clientY }) ?? view.state.selection.main.head;
      opts.onImages(files, at, 'drop');
      return true;
    },
  });

  const extensions = [
        history(),
        markdown({ base: markdownLanguage }),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ spellcheck: 'true', 'aria-label': 'Note', autocapitalize: 'sentences' }),
        placeholder(opts.placeholder),
        livePreview(opts),
        mouse,
        media,
        Prec.highest(EditorView.domEventHandlers({ keydown: (e) => !!opts.onKeydown(e) })),
        Prec.high(keymap.of([
          { key: 'Enter', run: insertNewlineContinueMarkup },
          { key: 'Backspace', run: deleteMarkupBackward },
          { key: 'Mod-b', run: (v) => toggleWrap(v, '**') },
          { key: 'Mod-i', run: (v) => toggleWrap(v, '*') },
          { key: 'Mod-Shift-x', run: (v) => toggleWrap(v, '~~') },
          { key: 'Mod-Shift-c', run: (v) => toggleWrap(v, '`') },
        ])),
        keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged && !u.transactions.every((t) => t.annotation(external))) opts.onChange(u);
          if (u.docChanged || u.selectionSet) opts.onUpdate(u);
        }),
  ];
  const view = new EditorView({ parent, state: EditorState.create({ doc: '', extensions }) });

  const api = {
    view,
    get value() { return view.state.doc.toString(); },
    set value(text) {
      if (text === view.state.doc.toString()) return;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: EditorSelection.cursor(Math.min(view.state.selection.main.head, text.length)), annotations: [external.of(true)] });
    },
    /** Load a different note: new text, fresh undo history, cursor at the start. */
    load(text) {
      view.setState(EditorState.create({ doc: text, extensions }));
    },
    focus() { view.focus(); },
    get hasFocus() { return view.hasFocus; },
    get selectionStart() { return view.state.selection.main.from; },
    get selectionEnd() { return view.state.selection.main.to; },
    get head() { return view.state.selection.main.head; },
    textBefore(n = 200) { const h = view.state.selection.main.head; return view.state.sliceDoc(Math.max(0, h - n), h); },
    textAfter(n = 200) { const h = view.state.selection.main.head; return view.state.sliceDoc(h, h + n); },
    replace(from, to, insert, cursor) {
      view.dispatch({ changes: { from, to, insert }, selection: EditorSelection.cursor(cursor ?? from + insert.length), userEvent: 'input.complete' });
    },
    /** Put `text` as its own paragraph at `pos` (a picture goes between paragraphs, never in the middle of a sentence). */
    insertBlock(pos, text) {
      const doc = view.state.doc;
      pos = Math.max(0, Math.min(pos, doc.length));
      const line = doc.lineAt(pos);
      const before = doc.sliceString(line.from, pos).trim() ? '\n\n' : '';
      const after = doc.sliceString(pos, line.to).trim() ? '\n\n' : (pos === doc.length || line.to === doc.length ? '\n' : '');
      const insert = `${before}${text}${after}`;
      view.dispatch({ changes: { from: pos, insert }, selection: EditorSelection.cursor(pos + insert.length), scrollIntoView: true, userEvent: 'input.paste' });
    },
    setCursor(pos) { view.dispatch({ selection: EditorSelection.cursor(pos) }); },
    coordsAt(pos) { return view.coordsAtPos(pos); },
    refresh() { view.dispatch({ effects: refreshEffect.of(null) }); },
    wikilinkAt(pos = view.state.selection.main.head) {
      const l = view.state.doc.lineAt(pos);
      for (const m of l.text.matchAll(/\[\[([^\[\]\n|#]+?)(#[^\[\]\n|]*)?(\|[^\[\]\n]*)?\]\]/g)) {
        if (pos >= l.from + m.index && pos <= l.from + m.index + m[0].length) return m[1].trim();
      }
      return null;
    },
  };
  return api;
}
