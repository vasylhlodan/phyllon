// Markdown -> HTML for reading mode and chat, with [[wikilinks]] and #tags.
// Raw HTML in notes is shown as text, not executed.
import { Marked } from '/vendor/marked.esm.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export { esc };

import { vaultImageUrl, splitAlt } from '/vault-url.js';
export { vaultImageUrl };

export function createRenderer({ exists = () => true, imageUrl = (h) => vaultImageUrl(h) } = {}) {
  const marked = new Marked({ gfm: true, breaks: false });
  marked.use({
    renderer: {
      html(token) {
        return esc(token.text);
      },
      link(token) {
        const href = String(token.href || '');
        const safe = /^(https?:|mailto:|#|\/)/i.test(href) ? href : '#';
        return `<a href="${esc(safe)}" target="_blank" rel="noopener noreferrer">${this.parser.parseInline(token.tokens)}</a>`;
      },
      image(token) {
        const href = String(token.href || '');
        const src = imageUrl(href);
        const { alt, width } = splitAlt(token.text || '');
        if (!src) return esc(alt);
        return `<img src="${esc(src)}" alt="${esc(alt)}" loading="lazy"${width ? ` style="width:${width}px"` : ''}>`;
      },
    },
    extensions: [
      {
        name: 'wikilink',
        level: 'inline',
        start(src) {
          const i = src.indexOf('[[');
          return i < 0 ? undefined : i;
        },
        tokenizer(src) {
          const m = /^\[\[([^\[\]\n|#]+?)(#[^\[\]\n|]*)?(\|[^\[\]\n]*)?\]\]/.exec(src);
          if (m) return { type: 'wikilink', raw: m[0], target: m[1].trim(), alias: m[3] ? m[3].slice(1).trim() : null };
        },
        renderer(t) {
          const cls = exists(t.target) ? 'wikilink' : 'wikilink missing';
          return `<a class="${cls}" data-target="${esc(t.target)}">${esc(t.alias || t.target)}</a>`;
        },
      },
      {
        name: 'tag',
        level: 'inline',
        start(src) {
          const m = /(^|[\s(])#[\p{L}\p{N}_-]/u.exec(src);
          return m ? m.index + m[1].length : undefined;
        },
        tokenizer(src) {
          const m = /^#([\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*)/u.exec(src);
          if (m && /\p{L}/u.test(m[1])) return { type: 'tag', raw: m[0], tag: m[1].toLowerCase() };
        },
        renderer(t) {
          return `<a class="tag" data-tag="${esc(t.tag)}">#${esc(t.tag)}</a>`;
        },
      },
    ],
  });
  return (text) => marked.parse(text || '');
}

/** Line numbers of "- [ ] task" lines outside code fences, in document order. */
export function taskLines(text) {
  const out = [];
  let fence = false;
  text.split('\n').forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    else if (!fence && /^\s*(?:[-*+]|\d+[.)]) \[[ xX]\] /.test(line)) out.push(i);
  });
  return out;
}
