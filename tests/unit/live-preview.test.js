import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree } from '@codemirror/language';
import { buildDecorations } from '../../editor-src/live-preview.js';
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// render.js is a browser module that imports marked by URL: bundle it so the test can load it.
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const bundled = await build({
  entryPoints: [path.join(root, 'public', 'render.js')], bundle: true, format: 'esm', write: false,
  plugins: [{ name: 'marked', setup: (b) => {
    b.onResolve({ filter: /^\/vendor\/marked/ }, () => ({ path: path.join(root, 'node_modules', 'marked', 'lib', 'marked.esm.js') }));
    b.onResolve({ filter: /^\/vault-url\.js$/ }, () => ({ path: path.join(root, 'public', 'vault-url.js') }));
  } }],
});
const { vaultImageUrl, createRenderer, taskLines } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);

/** Decorations for `doc`, with the cursor on `activeLine` (1-based) or nowhere. Returns plain descriptors. */
function deco(doc, { active = null, exists = () => true, resolveImage = (u) => u } = {}) {
  const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
  ensureSyntaxTree(state, state.doc.length, 5000);
  const { deco: set, atomic } = buildDecorations(state, { ranges: [{ from: 0, to: doc.length }], active: active ? new Set([].concat(active)) : null, exists, resolveImage });
  const items = [];
  const it = set.iter();
  while (it.value) {
    const spec = it.value.spec;
    items.push({ from: it.from, to: it.to, cls: spec.class || '', hidden: !!spec.widget || (!spec.class && !spec.attributes), widget: spec.widget?.constructor.name, text: doc.slice(it.from, it.to), attrs: spec.attributes });
    it.next();
  }
  let atomicCount = 0;
  for (const c = atomic.iter(); c.value; c.next()) atomicCount++;
  return { items, atomicCount, lines: (cls) => items.filter((i) => i.from === i.to && i.cls.split(' ').includes(cls)) };
}
const has = (d, cls, text) => d.items.some((i) => i.cls.split(' ').includes(cls) && (text === undefined || i.text === text));
const hiddenText = (d) => d.items.filter((i) => !i.cls && i.to > i.from && !i.widget).map((i) => i.text);

test('headings: line style, marker hidden unless the line is active', () => {
  const doc = '## Title\n\nbody';
  const off = deco(doc);
  assert.equal(off.lines('cm-h2').length, 1);
  assert.deepEqual(hiddenText(off), ['## ']);
  const on = deco(doc, { active: 1 });
  assert.deepEqual(hiddenText(on), []);
  assert.ok(has(on, 'cm-mark', '## '));
  assert.equal(deco('###### six').lines('cm-h6').length, 1);
});

test('quotes, nested quotes and their markers', () => {
  const d = deco('> one\n> > two\n\nplain');
  assert.equal(d.lines('cm-quote-1').length, 1);
  assert.equal(d.lines('cm-quote-2').length, 1);
  assert.ok(hiddenText(d).includes('> '));
  assert.deepEqual(hiddenText(deco('> one', { active: 1 })), []);
});

test('emphasis, strong, strike, inline code: styled, markers hidden off-line', () => {
  const doc = 'a **b** *c* ~~d~~ `e`\n\nz';
  const d = deco(doc);
  assert.ok(has(d, 'cm-strong', '**b**') && has(d, 'cm-em', '*c*') && has(d, 'cm-strike', '~~d~~') && has(d, 'cm-code', '`e`'));
  assert.deepEqual(hiddenText(d).sort(), ['*', '*', '**', '**', '`', '`', '~~', '~~'].sort());
  assert.deepEqual(hiddenText(deco(doc, { active: 1 })), []);
});

test('lists, tasks and rules', () => {
  const d = deco('- item\n- [ ] open\n- [x] done\n\n---\n\nend');
  assert.equal(d.items.filter((i) => i.widget === 'BulletWidget').length, 1);
  assert.equal(d.items.filter((i) => i.widget === 'CheckboxWidget').length, 2);
  assert.equal(d.items.filter((i) => i.widget === 'HrWidget').length, 1);
  assert.ok(has(d, 'cm-task-done'));
  assert.ok(d.atomicCount >= 4, 'widgets are atomic so the cursor skips them');
  const editing = deco('---\n\nend', { active: 1 });
  assert.equal(editing.items.filter((i) => i.widget === 'HrWidget').length, 0);
});

test('code blocks and fences', () => {
  const d = deco('```js\nlet a;\n```\n\ntext');
  assert.equal(d.lines('cm-codeblock').length, 3);
  assert.equal(d.lines('cm-fence').length, 2);
  // wikilinks and tags inside code are left alone
  const c = deco('`[[Not a link]] #nottag`\n\n```\n[[also not]] #nope\n```');
  assert.equal(c.items.filter((i) => i.cls.includes('cm-wikilink') || i.cls.includes('cm-tag')).length, 0);
});

test('wikilinks: brackets and target hidden when aliased, missing links flagged, tags found', () => {
  const doc = 'see [[Alpha]] [[Beta|shown]] [[Gone]] #a/b and x#notatag';
  const d = deco(doc, { exists: (t) => t !== 'Gone' });
  assert.deepEqual(d.items.filter((i) => i.cls.includes('cm-wikilink')).map((i) => [i.text, i.cls.includes('missing')]), [['Alpha', false], ['shown', false], ['Gone', true]]);
  assert.deepEqual(hiddenText(d), ['[[', ']]', '[[Beta|', ']]', '[[', ']]']);
  assert.deepEqual(d.items.filter((i) => i.cls.includes('cm-tag')).map((i) => [i.text, i.attrs['data-tag']]), [['#a/b', 'a/b']]);
  const on = deco(doc, { active: 1 });
  assert.deepEqual(hiddenText(on), []);
  assert.ok(has(on, 'cm-wikilink', 'Alpha'));
});

test('links hide their URL; images become widgets and keep the source when edited', () => {
  const d = deco('a [site](https://x.dev/p) b\n\n![pic](pics/a.png)\n\nend');
  assert.ok(has(d, 'cm-link', 'site'));
  assert.ok(hiddenText(d).includes('](https://x.dev/p)'));
  const img = d.items.filter((i) => i.widget === 'ImageWidget');
  assert.equal(img.length, 1);
  assert.equal(img[0].text, '![pic](pics/a.png)');
  const editing = deco('![pic](pics/a.png)', { active: 1 });
  assert.equal(editing.items.filter((i) => i.widget === 'ImageWidget').length, 1);
  assert.ok(has(editing, 'cm-mark', '![pic](pics/a.png)'));
  assert.equal(deco('![x](nope.png)', { resolveImage: () => null }).items.filter((i) => i.widget === 'ImageWidget').length, 0);
});

test('vaultImageUrl: web and data URLs pass, vault paths are rooted and cannot escape', () => {
  assert.equal(vaultImageUrl('https://a.b/c.png'), 'https://a.b/c.png');
  assert.equal(vaultImageUrl('data:image/png;base64,AAAA'), 'data:image/png;base64,AAAA');
  assert.equal(vaultImageUrl('pics/a b.png'), '/vault-file/pics/a%20b.png');
  assert.equal(vaultImageUrl('../img/x.png', 'notes/sub'), '/vault-file/notes/img/x.png');
  assert.equal(vaultImageUrl('/root.png', 'notes'), '/vault-file/root.png');
  assert.equal(vaultImageUrl('../../x.png', 'a'), null);
  assert.equal(vaultImageUrl('javascript:alert(1)'), null);
  assert.equal(vaultImageUrl('file:///etc/passwd'), null);
  assert.equal(vaultImageUrl('//evil.com/x.png'), null);
});

test('Read mode renderer: everything the editor shows, with images from the vault', () => {
  const render = createRenderer({ exists: (t) => t === 'Real', imageUrl: (h) => vaultImageUrl(h, 'sub') });
  const html = render('# H\n\n> q\n\n**b** *i* ~~s~~ `c` [[Real]] [[Fake|al]] #tag\n\n- [x] done\n- [ ] todo\n\n---\n\n![a](pic.png)\n\n```\ncode\n```\n\n<script>x</script>');
  for (const re of [/<h1>H<\/h1>/, /<blockquote>/, /<strong>b<\/strong>/, /<em>i<\/em>/, /<del>s<\/del>/, /<code>c<\/code>/, /class="wikilink" data-target="Real"/, /wikilink missing" data-target="Fake">al</, /data-tag="tag"/, /type="checkbox"/, /<hr>/, /src="\/vault-file\/sub\/pic.png"/, /<pre><code>code/, /&lt;script&gt;/]) assert.match(html, re);
  assert.doesNotMatch(html, /<script>/);
  assert.deepEqual(taskLines('- [x] a\n```\n- [ ] no\n```\n- [ ] b'), [0, 4]);
});
