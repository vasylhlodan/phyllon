// A note as a finished, printable page: what "Export as PDF…" prints. Light theme, serif text, page-friendly breaks.
import { Marked } from 'marked';
import { vaultImageUrl, splitAlt } from '../public/vault-url.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function makeMarked(folder) {
  const marked = new Marked({ gfm: true, breaks: false });
  marked.use({
    renderer: {
      html(token) { return esc(token.text); }, // raw HTML in a note is shown as text, never run
      link(token) {
        const href = String(token.href || '');
        const inner = this.parser.parseInline(token.tokens);
        return /^(https?:|mailto:)/i.test(href) ? `<a href="${esc(href)}">${inner}</a>` : inner;
      },
      image(token) {
        const src = vaultImageUrl(String(token.href || ''), folder);
        const { alt, width } = splitAlt(token.text || '');
        if (!src) return esc(alt);
        return `<img src="${esc(src)}" alt="${esc(alt)}"${width ? ` style="width:${width}px"` : ''}>`;
      },
      checkbox(token) { return `<span class="cb${token.checked ? ' on' : ''}" role="img" aria-label="${token.checked ? 'done' : 'to do'}"></span> `; },
    },
    extensions: [
      {
        name: 'wikilink', level: 'inline',
        start(src) { const i = src.indexOf('[['); return i < 0 ? undefined : i; },
        tokenizer(src) {
          const m = /^\[\[([^\[\]\n|#]+?)(#[^\[\]\n|]*)?(\|[^\[\]\n]*)?\]\]/.exec(src);
          if (m) return { type: 'wikilink', raw: m[0], target: m[1].trim(), alias: m[3] ? m[3].slice(1).trim() : null };
        },
        renderer(t) { return `<span class="wikilink">${esc(t.alias || t.target)}</span>`; },
      },
      {
        name: 'tag', level: 'inline',
        start(src) { const m = /(^|[\s(])#[\p{L}\p{N}_-]/u.exec(src); return m ? m.index + m[1].length : undefined; },
        tokenizer(src) {
          const m = /^#([\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*)/u.exec(src);
          if (m && /\p{L}/u.test(m[1])) return { type: 'tag', raw: m[0], tag: m[1].toLowerCase() };
        },
        renderer(t) { return `<span class="tag">#${esc(t.tag)}</span>`; },
      },
    ],
  });
  return marked;
}

const CSS = `
@page { margin: 18mm 16mm; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; background: #fff; color: #1f1d1a; font: 11.5pt/1.62 "Iowan Old Style", "Charter", "Palatino Linotype", Palatino, Georgia, serif; }
article { max-width: 100%; }
h1.doc-title { font: 600 26pt/1.2 "Iowan Old Style", "Charter", Georgia, serif; letter-spacing: -.01em; margin: 0 0 4pt; }
.doc-meta { color: #8a8478; font: 9pt -apple-system, "Helvetica Neue", Arial, sans-serif; margin: 0 0 18pt; padding-bottom: 12pt; border-bottom: .6pt solid #d9d4c8; }
h1, h2, h3, h4, h5, h6 { font-family: "Iowan Old Style", "Charter", Georgia, serif; line-height: 1.25; margin: 1.5em 0 .45em; break-after: avoid; page-break-after: avoid; }
h1 { font-size: 20pt; } h2 { font-size: 16pt; } h3 { font-size: 13.5pt; } h4 { font-size: 12pt; } h5, h6 { font-size: 11pt; text-transform: uppercase; letter-spacing: .04em; color: #5d5950; }
p { margin: 0 0 .8em; orphans: 3; widows: 3; }
a { color: #1f1d1a; text-decoration: underline; text-decoration-color: #b4a994; text-underline-offset: 2px; }
.wikilink { border-bottom: .6pt solid #b4a994; }
.tag { color: #8a8478; font-family: -apple-system, "Helvetica Neue", Arial, sans-serif; font-size: .88em; }
ul, ol { margin: 0 0 .8em; padding-left: 1.5em; }
li { margin: .15em 0; }
li > p { margin: 0 0 .3em; }
li:has(> .cb) { list-style: none; margin-left: -1.35em; }
.cb { display: inline-block; width: .82em; height: .82em; border: .9pt solid #8a8478; border-radius: 2.5pt; vertical-align: -.08em; margin-right: .2em; position: relative; }
.cb.on { background: #1f1d1a; border-color: #1f1d1a; }
.cb.on::after { content: ""; position: absolute; left: .26em; top: .08em; width: .2em; height: .4em; border: solid #fff; border-width: 0 1.2pt 1.2pt 0; transform: rotate(45deg); }
li:has(> .cb.on) { color: #8a8478; text-decoration: line-through; text-decoration-color: #c9c3b6; }
blockquote { margin: 0 0 .9em; padding: .1em 0 .1em 1em; border-left: 2.4pt solid #c9c3b6; color: #5d5950; font-style: italic; break-inside: avoid; }
blockquote p:last-child { margin-bottom: 0; }
code { font: 9.6pt ui-monospace, "SF Mono", Menlo, Consolas, monospace; background: #f1eee7; padding: .08em .3em; border-radius: 3pt; }
pre { margin: 0 0 1em; padding: 9pt 11pt; background: #f4f1ea; border: .6pt solid #e3dfd5; border-radius: 5pt; overflow: hidden; white-space: pre-wrap; word-break: break-word; break-inside: avoid; }
pre code { background: none; padding: 0; font-size: 9pt; line-height: 1.5; }
hr { border: 0; border-top: .6pt solid #d9d4c8; margin: 1.4em 0; }
img { display: block; max-width: 100%; height: auto; margin: .6em 0 1em; border-radius: 3pt; break-inside: avoid; page-break-inside: avoid; }
table { border-collapse: collapse; margin: 0 0 1em; width: 100%; font-size: 10.5pt; break-inside: avoid; }
th, td { border: .6pt solid #d9d4c8; padding: 4pt 8pt; text-align: left; vertical-align: top; }
th { background: #f4f1ea; font-family: -apple-system, "Helvetica Neue", Arial, sans-serif; font-size: 9.5pt; }
del { color: #8a8478; }
`;

/** A note's first heading when it just repeats the title (we print the title ourselves). */
export function dropDuplicateTitle(markdown, title) {
  const m = /^\s*#[ \t]+([^\n]*?)[ \t]*#*[ \t]*(?:\n|$)/.exec(markdown);
  if (m && m[1].trim().toLowerCase() === String(title).trim().toLowerCase()) return markdown.slice(m[0].length);
  return markdown;
}

/**
 * The whole page for one note. `window.__ready` resolves once every picture has loaded, so the caller can print.
 * `meta` is the small grey line under the title (a date, the folder).
 */
export function noteToHtml({ title, markdown, folder = '', meta = '', autoPrint = false }) {
  const body = makeMarked(folder).parse(dropDuplicateTitle(markdown || '', title));
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' data: https: http:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>${esc(title)}</title>
<style>${CSS}</style></head>
<body><article>
<h1 class="doc-title">${esc(title)}</h1>
${meta ? `<div class="doc-meta">${esc(meta)}</div>` : '<div class="doc-meta" style="border:0;padding:0;margin-bottom:8pt"></div>'}
${body}
</article>
<script>
window.__ready = Promise.all([...document.images].map((i) => (i.complete ? Promise.resolve() : new Promise((r) => { i.onload = i.onerror = r; }))))
  .then(() => (document.fonts ? document.fonts.ready : null)).then(() => true);
${autoPrint ? 'window.__ready.then(() => setTimeout(() => window.print(), 150));' : ''}
</script>
</body></html>`;
}
