import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { noteToHtml, dropDuplicateTitle } from '../../server/export.js';
import { createApp } from '../../server/app.js';
import { tmpDir } from './helpers.js';

const md = `# Plan

Intro with **bold**, *italic*, \`code\`, a [site](https://example.com), a [[Other note|link]] and #tag.

## Tasks
- [x] Done thing
- [ ] Open thing

> A quote

\`\`\`js
const a = 1 < 2;
\`\`\`

![Diagram|320](../attachments/a%20b.png)

| a | b |
|---|---|
| 1 | 2 |

<script>alert(1)</script>
`;

test('a note becomes a light, typeset page: title, headings, quote, code, checkboxes, table, sized image', () => {
  const html = noteToHtml({ title: 'Plan', markdown: md, folder: 'Work', meta: 'Work · December 18, 2026' });
  assert.match(html, /<h1 class="doc-title">Plan<\/h1>/);
  assert.equal((html.match(/<h1[ >]/g) || []).length, 1, 'the note\'s own first heading that repeats the title is not printed twice');
  assert.match(html, /<h2>Tasks<\/h2>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<blockquote>/);
  assert.match(html, /<pre><code class="language-js">const a = 1 &lt; 2;/);
  assert.match(html, /<span class="cb on"[^>]*><\/span> Done thing/);
  assert.match(html, /<span class="cb"[^>]*><\/span> Open thing/);
  assert.match(html, /<table>/);
  assert.match(html, /<img src="\/vault-file\/attachments\/a%20b\.png" alt="Diagram" style="width:320px">/, 'image resolved against the note\'s folder, width from alt|320');
  assert.match(html, /<span class="wikilink">link<\/span>/);
  assert.match(html, /<span class="tag">#tag<\/span>/);
  assert.match(html, /<a href="https:\/\/example\.com">site<\/a>/);
  assert.ok(!/<script>alert/.test(html), 'raw HTML in a note is shown as text');
  assert.match(html, /&lt;script&gt;alert\(1\)/);
  assert.match(html, /background: #fff/);
  assert.match(html, /Work · December 18, 2026/);
});

test('dropDuplicateTitle only removes a first heading that equals the title', () => {
  assert.equal(dropDuplicateTitle('# Plan\n\nbody', 'plan'), '\nbody');
  assert.equal(dropDuplicateTitle('# Other\n\nbody', 'Plan'), '# Other\n\nbody');
});

test('GET /export?path= serves the printable page; unknown notes are a 404', async () => {
  const dir = await tmpDir();
  const { server, vault } = await createApp({ vaultDir: path.join(dir, 'v'), configDir: path.join(dir, 'c'), ai: 'off', seed: false });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await vault.write('Trip.md', '## Packing\n- [ ] Passport\n');
    const ok = await fetch(`${base}/export?path=Trip.md`);
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('content-type'), /text\/html/);
    const html = await ok.text();
    assert.match(html, /<title>Trip<\/title>/);
    assert.match(html, /Passport/);
    assert.equal((await fetch(`${base}/export?path=Nope.md`)).status, 404);
  } finally { server.close(); }
});
