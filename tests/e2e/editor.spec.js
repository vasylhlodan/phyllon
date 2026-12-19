import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { uid, makeNote, open, readNote, editorText, cm } from './helpers.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const DATA_PNG = `data:image/png;base64,${PNG.toString('base64')}`;

/** Put text in the editor as an edit (saved like typing) and park the cursor at `at` (default: end). */
async function write(page, text, at) {
  await page.evaluate(({ text, at }) => {
    const e = window.phyllonEditor;
    e.view.dispatch({ changes: { from: 0, to: e.view.state.doc.length, insert: text } });
    e.focus();
    e.setCursor(at ?? text.length);
  }, { text, at });
}
const cursor = (page, pos) => page.evaluate((p) => { window.phyllonEditor.focus(); window.phyllonEditor.setCursor(p); }, pos);
const lineText = (page, sel) => cm(page).locator(sel).first().innerText();

async function fresh(page, content = '') {
  const p = await makeNote(page, uid('Live'), content);
  await open(page, p);
  await cm(page).click();
  return p;
}

test('headings are big and the ## marker only shows on the line being edited', async ({ page }) => {
  const p = await fresh(page);
  const doc = '## Big idea\n\nplain text';
  await write(page, doc, doc.length);
  const h = cm(page).locator('.cm-h2');
  await expect(h).toHaveCount(1);
  expect((await h.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))) > 22).toBeTruthy();
  await expect(h).toHaveText('Big idea'); // marker hidden: cursor is on another line
  await cursor(page, 4);
  await expect(h).toHaveText('## Big idea'); // revealed (dimmed) while editing it
  await expect(h.locator('.cm-mark')).toHaveText('## ');
  // The file is still plain Markdown.
  await expect(page.locator('#saveState')).toHaveText('Saved');
  expect((await readNote(page, p)).content).toBe(doc);
});

test('> quotes get a bar, **bold**, *italic*, ~~strike~~ and `code` are styled in place', async ({ page }) => {
  await fresh(page);
  const doc = '> a wise quote\n\nsome **bold** and *slanted* and ~~gone~~ and `mono` words\n\nend';
  await write(page, doc);
  const quote = cm(page).locator('.cm-quote');
  await expect(quote).toHaveText('a wise quote');
  expect(await quote.evaluate((el) => getComputedStyle(el).borderLeftWidth)).toBe('3px');
  await expect(cm(page).locator('.cm-strong')).toHaveText('bold');
  await expect(cm(page).locator('.cm-em')).toHaveText('slanted');
  await expect(cm(page).locator('.cm-strike')).toHaveText('gone');
  await expect(cm(page).locator('.cm-code')).toHaveText('mono');
  expect(await cm(page).locator('.cm-strong').evaluate((el) => getComputedStyle(el).fontWeight)).toBe('700');
  expect(await cm(page).locator('.cm-em').evaluate((el) => getComputedStyle(el).fontStyle)).toBe('italic');
  await expect(cm(page)).not.toContainText('**');
  // Put the cursor inside the sentence: the stars come back.
  await cursor(page, doc.indexOf('bold'));
  await expect(cm(page)).toContainText('**bold**');
});

test('lists continue on Enter, bullets render, checkboxes toggle the Markdown', async ({ page }) => {
  const p = await fresh(page);
  await page.keyboard.type('- first');
  await page.keyboard.press('Enter');
  await page.keyboard.type('second');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter'); // empty item ends the list
  await page.keyboard.type('- [ ] todo one');
  await page.keyboard.press('Enter');
  await page.keyboard.type('todo two');
  expect(await editorText(page)).toBe('- first\n- second\n- [ ] todo one\n- [ ] todo two');
  await cursor(page, 0);
  await page.evaluate(() => window.phyllonEditor.setCursor(window.phyllonEditor.value.length));
  await page.evaluate(() => document.activeElement.blur());
  await expect(cm(page).locator('.cm-bullet')).toHaveCount(2);
  await expect(cm(page).locator('.cm-checkbox')).toHaveCount(2);
  await cm(page).locator('.cm-checkbox').first().click();
  await expect.poll(() => editorText(page)).toContain('- [x] todo one\n- [ ] todo two');
  await expect(cm(page).locator('.cm-checkbox.checked')).toHaveCount(1);
  await expect(cm(page).locator('.cm-task-done')).toContainText('todo one');
  await expect.poll(async () => (await readNote(page, p)).content).toContain('- [x] todo one');
  await cm(page).locator('.cm-checkbox').first().click();
  await expect.poll(() => editorText(page)).toContain('- [ ] todo one');
});

test('code blocks, rules and tables', async ({ page }) => {
  await fresh(page);
  const doc = 'before\n\n```js\nconst a = 1;\nconst b = 2;\n```\n\n---\n\nafter';
  await write(page, doc);
  await expect(cm(page).locator('.cm-codeblock')).toHaveCount(4);
  expect(await cm(page).locator('.cm-codeblock').nth(1).evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/mono|Menlo|Consolas/i);
  await expect(cm(page).locator('.cm-hr-line')).toHaveCount(1);
  await cursor(page, doc.indexOf('---') + 1);
  await expect(cm(page).locator('.cm-hr-line')).toHaveCount(0); // raw `---` while editing it
  await expect(cm(page).locator('.cm-hr')).toContainText('---');
});

test('images render inline: web/data URLs and files inside the vault', async ({ page }) => {
  await page.request.get('/api/vault'); // make sure the server has started the vault
  const vaultDir = path.resolve('data/e2e-mock/vault');
  fs.mkdirSync(path.join(vaultDir, 'pics'), { recursive: true });
  fs.writeFileSync(path.join(vaultDir, 'pics', 'dot.png'), PNG);
  const p = await fresh(page);
  const doc = `![inline](${DATA_PNG})\n\n![vault](pics/dot.png)\n\n![missing](pics/nope.png)\n\nend`;
  await write(page, doc);
  const imgs = cm(page).locator('.cm-image img');
  await expect(imgs).toHaveCount(3);
  await expect.poll(() => imgs.nth(0).evaluate((i) => i.naturalWidth)).toBe(1);
  await expect.poll(() => imgs.nth(1).evaluate((i) => i.naturalWidth)).toBe(1);
  await expect(cm(page).locator('.cm-image.broken')).toContainText('Image not found');
  await expect(cm(page)).not.toContainText('pics/dot.png'); // syntax hidden
  // Editing the line shows the source and keeps the picture below it.
  await cursor(page, doc.indexOf('pics/dot') + 2);
  await expect(cm(page)).toContainText('![vault](pics/dot.png)');
  await expect(page.locator('#saveState')).toHaveText('Saved');
  expect((await readNote(page, p)).content).toBe(doc);
  // The server only serves images from inside the vault.
  expect((await page.request.get('/vault-file/pics/dot.png')).status()).toBe(200);
  expect((await page.request.get('/vault-file/..%2F..%2Fpackage.json')).status()).toBe(404);
  expect((await page.request.get('/vault-file/pics/../../../package.json')).status()).toBe(404);
});

test('[[wikilinks]], aliases and #tags are highlighted; ⌘-click follows them', async ({ page }) => {
  const target = uid('Linked');
  await makeNote(page, target, 'target body');
  const p = await fresh(page);
  const doc = `see [[${target}]] and [[${target}|the alias]] and [[Nowhere ${Date.now()}]] #garden/beans here\n\nend`;
  await write(page, doc);
  const links = cm(page).locator('.cm-wikilink');
  await expect(links).toHaveCount(3);
  await expect(links.nth(0)).toHaveText(target);
  await expect(links.nth(1)).toHaveText('the alias'); // alias shown, target hidden
  await expect(links.nth(0)).not.toHaveClass(/missing/);
  await expect(links.nth(2)).toHaveClass(/cm-wikilink-missing/);
  await expect(cm(page).locator('.cm-tag')).toHaveText('#garden/beans');
  await expect(cm(page)).not.toContainText('[[');
  await cursor(page, doc.length - 2);
  await cursor(page, 3);
  await expect(cm(page)).toContainText(`[[${target}]]`); // raw on the edited line
  await expect(page.locator('#saveState')).toHaveText('Saved');
  expect((await readNote(page, p)).content).toBe(doc);
  await cursor(page, doc.length);
  await links.nth(0).click({ modifiers: ['ControlOrMeta'] });
  await expect(page.locator('#titleInput')).toHaveValue(target);
});

test('[[ autocomplete still works, and rename keeps links safe', async ({ page }) => {
  const target = uid('Atlas');
  await makeNote(page, target, 'x');
  const p = await fresh(page);
  await page.keyboard.type(`go to [[${target.slice(0, 6)}`);
  await expect(page.locator('#autocomplete')).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await expect(page.locator('#autocomplete')).toBeHidden();
  await page.keyboard.type(' now');
  expect(await editorText(page)).toBe(`go to [[${target}]] now`);
  await expect(page.locator('#saveState')).toHaveText('Saved');
  const renamed = uid('Renamed');
  await page.request.post('/api/note/rename', { data: { path: `${target}.md`, title: renamed } });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => editorText(page)).toBe(`go to [[${renamed}]] now`);
  expect((await readNote(page, p)).content).toBe(`go to [[${renamed}]] now`);
});

test('typing shortcuts: ⌘B / ⌘I wrap the selection, undo stays inside one note', async ({ page }) => {
  await fresh(page);
  await page.keyboard.type('make this loud');
  await page.keyboard.press('Shift+ArrowLeft'); // select one char
  await page.evaluate(() => { const e = window.phyllonEditor; e.view.dispatch({ selection: { anchor: 5, head: 9 } }); });
  await page.keyboard.press('ControlOrMeta+b');
  expect(await editorText(page)).toBe('make **this** loud');
  await page.keyboard.press('ControlOrMeta+b');
  expect(await editorText(page)).toBe('make this loud');
  await page.keyboard.press('ControlOrMeta+i');
  expect(await editorText(page)).toBe('make *this* loud');
  // Opening another note starts a fresh undo history: ⌘Z must not bring the old text back.
  const other = await makeNote(page, uid('Other'), 'other note');
  await expect(page.locator('#saveState')).toHaveText('Saved');
  await open(page, other);
  await cm(page).click();
  await page.keyboard.press('ControlOrMeta+z');
  expect(await editorText(page)).toBe('other note');
});

test('the editor shows the finished page: rendered off the cursor line, images loaded, still plain Markdown', async ({ page }) => {
  const other = uid('Peer');
  await makeNote(page, other, 'p');
  fs.mkdirSync(path.resolve('data/e2e-mock/vault/pics'), { recursive: true });
  fs.writeFileSync(path.resolve('data/e2e-mock/vault/pics/dot.png'), PNG);
  const doc = [
    '# Title', '## Sub', '', '> quoted *words*', '', 'Some **bold**, *italic*, ~~strike~~, `code`, [site](https://example.com) and [[' + other + ']] #read/tag', '',
    '- bullet', '- [x] done', '- [ ] open', '', '1. one', '2. two', '', '```', 'fenced();', '```', '', '---', '', `![pic](pics/dot.png)`, '', `![data](${DATA_PNG})`, '', 'last line',
  ].join('\n');
  const p = await makeNote(page, uid('ReadAll'), doc);
  await open(page, p);
  await cursor(page, doc.length); // editing the last line: everything above is shown as the finished page
  const c = cm(page);
  await expect(c.locator('.cm-strong')).toHaveText('bold');
  await expect(c.locator('.cm-wikilink')).toHaveText(other);
  await expect(c.locator('.cm-tag')).toHaveText('#read/tag');
  await expect(c.locator('.cm-checkbox')).toHaveCount(2);
  await expect(c.locator('.cm-checkbox.checked')).toHaveCount(1);
  await expect(c.locator('.cm-image img')).toHaveCount(2);
  await expect.poll(() => c.locator('.cm-image img').first().evaluate((i) => i.naturalWidth)).toBe(1);
  const shown = await c.innerText();
  expect(shown).not.toContain('**bold**');
  expect(shown).not.toContain('[[');
  expect(shown).not.toMatch(/^## Sub/m);
  expect(await editorText(page)).toBe(doc); // the file is still the same plain Markdown
});

test('note headings get a tick beside the scrollbar; the section in view is brighter; clicking a tick scrolls', async ({ page }) => {
  const filler = Array.from({ length: 30 }, (_, i) => `Paragraph ${i} of filler text that makes the page taller.\n`).join('\n');
  const doc = `# Top\n\n${filler}\n## Middle part\n\n${filler}\n## Last part\n\n${filler}`;
  const p = await makeNote(page, uid('Ticks'), doc);
  await open(page, p);
  const ticks = page.locator('#toc .toc-tick');
  await expect(ticks).toHaveCount(3);
  await expect(ticks.nth(1)).toHaveAttribute('title', 'Middle part');
  await expect(ticks.nth(0)).toHaveClass(/\bon\b/);
  const ys = await ticks.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top));
  expect(ys[0]).toBeLessThan(ys[1]);
  expect(ys[1]).toBeLessThan(ys[2]);
  await ticks.nth(2).click();
  await expect.poll(() => page.locator('#scroller').evaluate((e) => e.scrollTop)).toBeGreaterThan(300);
  await expect(ticks.nth(2)).toHaveClass(/\bon\b/);
  await expect(ticks.nth(0)).not.toHaveClass(/\bon\b/);
  // They follow what you type.
  await cursor(page, doc.length);
  await page.keyboard.type('\n\n### Added');
  await expect(ticks).toHaveCount(4);
});

test('changes made on disk show up by themselves; saving over a newer file asks which version to keep', async ({ page }) => {
  const p = await fresh(page, 'first version');
  await expect.poll(() => editorText(page)).toBe('first version');
  // Written from outside (like a sync from another device): the watcher refreshes the editor, no focus needed.
  fs.writeFileSync(path.resolve('data/e2e-mock/vault', p), 'changed elsewhere');
  await expect.poll(() => editorText(page), { timeout: 8000 }).toBe('changed elsewhere');
  // Edit locally while the file moves on underneath: a conflict banner, nothing is overwritten.
  await cm(page).click();
  await page.keyboard.type('!');
  fs.writeFileSync(path.resolve('data/e2e-mock/vault', p), 'someone else was here');
  await expect(page.locator('#conflict')).toBeVisible({ timeout: 8000 });
  await expect(page.locator('#conflict')).toContainText('changed somewhere else');
  expect((await readNote(page, p)).content).toBe('someone else was here');
  // Keep both: my text becomes its own note, the other version is shown.
  await page.locator('#conflict [data-conflict=both]').click();
  await expect(page.locator('#conflict')).toBeHidden();
  await expect.poll(() => editorText(page)).toBe('someone else was here');
  const copies = await (await page.request.get('/api/vault')).json();
  const mine = copies.notes.find((n) => n.title.includes('(my version)') && n.title.startsWith(p.replace(/\.md$/, '')));
  expect(mine).toBeTruthy();
  expect((await readNote(page, mine.path)).content).toContain('!');
});

test('Keep mine replaces the other version only when asked', async ({ page }) => {
  const p = await fresh(page, 'base');
  await expect.poll(() => editorText(page)).toBe('base');
  await cm(page).click();
  await page.keyboard.type(' mine');
  fs.writeFileSync(path.resolve('data/e2e-mock/vault', p), 'theirs');
  await expect(page.locator('#conflict')).toBeVisible({ timeout: 8000 });
  await page.locator('#conflict [data-conflict=mine]').click();
  await expect.poll(async () => (await readNote(page, p)).content, { timeout: 8000 }).toContain('mine');
  await expect(page.locator('#conflict')).toBeHidden();
});

test('dark theme keeps the live preview readable', async ({ page }) => {
  await fresh(page);
  await write(page, '## Heading\n\n> quote\n\nend');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  const color = await cm(page).locator('.cm-h2').evaluate((el) => getComputedStyle(el).color);
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(color).not.toBe(bg);
});
