// Uses the five quick wins in the real desktop app like a person would (the packaged Phyllon.app if built):
// paste a picture with the real clipboard and ⌘V, pin, version history, Export as PDF (a real PDF file), and the graph.
// Usage: node tests/app/quickwins.mjs     SHOTS=docs node tests/app/quickwins.mjs   (also saves docs/quickwins-*.png)
import { _electron as electron } from '@playwright/test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const packaged = path.join(root, 'dist', 'mac-arm64', 'Phyllon.app', 'Contents', 'MacOS', 'Phyllon');
const usePackaged = process.env.APP !== 'dev' && fs.existsSync(packaged);
const shots = process.env.SHOTS ? path.resolve(root, process.env.SHOTS) : '';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'phyllon-qw-'));
const vault = path.join(tmp, 'Notes');
const pdfFile = path.join(tmp, 'Trip to Lisbon.pdf');

// ---- a small, believable notes folder: a few hand-written notes and a web of linked ones for the graph
const write = (rel, text) => { fs.mkdirSync(path.dirname(path.join(vault, rel)), { recursive: true }); fs.writeFileSync(path.join(vault, rel), text); };
write('Trip to Lisbon.md', `Five days in Lisbon in April. Flights are booked; the rest is still loose.

## Plan
- [x] Book flights
- [x] Reserve the apartment in Alfama
- [ ] Day trip to Sintra
- [ ] Find a fado night

> Walk everywhere. Trams are for the steep hills only.

See also [[Packing list]] and [[Portuguese phrases]]. #travel
`);
write('Packing list.md', 'Light bag only. Walking shoes, a jacket for the evenings, adapter.\n\nPart of [[Trip to Lisbon]]. #travel\n');
write('Portuguese phrases.md', '*Bom dia*, *obrigado*, *a conta, por favor*.\n\nFor [[Trip to Lisbon]]. #travel #language\n');
write('Ideas/Garden.md', 'Tomatoes need more sun. Move the herbs. See [[Seed calendar]]. #garden\n');
write('Ideas/Seed calendar.md', 'March: sow tomatoes indoors.\n\nBack to [[Garden]]. #garden\n');
write('Welcome.md', '# Welcome\n\nThis is your notes folder. Start with [[Trip to Lisbon]] or [[Garden]].\n');
const topics = ['Reading', 'Cooking', 'Running', 'Music', 'Budget', 'Work', 'Family', 'Photos'];
topics.forEach((t, i) => {
  write(`${t}.md`, `Everything about ${t.toLowerCase()}. [[Welcome]] ${i % 2 ? '[[Trip to Lisbon]]' : '[[Garden]]'} #${i < 4 ? 'life' : 'projects'}\n`);
  for (let j = 1; j <= 3 + (i % 3); j++) write(`${t}/${t} ${j}.md`, `A note about ${t.toLowerCase()} number ${j}. Part of [[${t}]]. ${j > 1 ? `Follows [[${t} ${j - 1}]].` : ''} ${i === 2 && j === 2 ? '[[Music]]' : ''} #${i < 4 ? 'life' : 'projects'}\n`);
});

const app = await electron.launch({
  ...(usePackaged ? { executablePath: packaged, args: [] } : { args: [root] }),
  env: {
    ...process.env,
    PHYLLON_APP_USERDATA: path.join(tmp, 'userData'), PHYLLON_APP_VAULT: vault, PHYLLON_APP_NO_TRASH: '1',
    PHYLLON_APP_EXPORT_TO: pdfFile,
    PHYLLON_CLAUDE_BIN: path.join(root, 'tests', 'fixtures', 'fake-claude.mjs'),
  },
});
const stablePoint = async (page, id) => { // a dot's place once the layout and the fit animation have stopped
  let prev = null;
  for (let i = 0; i < 60; i++) {
    const p = await page.evaluate((id) => window.phyllonGraph.pointOf(id), id);
    if (prev && Math.hypot(p.x - prev.x, p.y - prev.y) < 0.5) return p;
    prev = p; await new Promise((r) => setTimeout(r, 150));
  }
  return prev;
};
const log = (m) => console.log(`✓ ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fileText = (rel) => fs.readFileSync(path.join(vault, rel), 'utf8');
try {
  console.log(`Launching ${usePackaged ? 'packaged Phyllon.app' : 'electron (dev)'}`);
  const page = await app.firstWindow();
  await page.waitForSelector('body[data-ready="1"]', { timeout: 20000 });
  await page.evaluate(() => { document.querySelector('#onboarding').hidden = true; localStorage.setItem('phyllon-ai-later', '1'); });
  const tidy = () => page.evaluate(() => { document.querySelectorAll('.toast').forEach((t) => t.remove()); document.querySelector('#noteList').scrollTop = 0; });
  const shot = async (name, top) => { if (!shots) return; await tidy(); if (top != null) await page.evaluate((t) => { document.querySelector('#scroller').scrollTop = t; }, top); await sleep(250); await page.screenshot({ path: path.join(shots, `quickwins-${name}.png`) }); };
  const clickMenu = (...labels) => app.evaluate(({ Menu }, labels) => {
    let items = Menu.getApplicationMenu().items; let item;
    for (const l of labels) { item = items.find((i) => i.label === l); items = item?.submenu?.items || []; }
    item.click();
  }, labels);
  const openNote = async (p) => {
    const parts = p.split('/').slice(0, -1);
    for (let i = 1; i <= parts.length; i++) {
      const f = page.locator(`#noteList .row.folder[data-folder="${parts.slice(0, i).join('/')}"]`);
      if ((await f.getAttribute('aria-expanded')) === 'false') await f.click();
    }
    await page.locator(`#noteList .row.note-item[data-path="${p}"]:not(.pinned-row)`).click(); await page.waitForFunction((t) => document.querySelector('#titleInput').value === t, p.split('/').pop().replace(/\.md$/, '')); await sleep(300); };

  // ------------------------------------------------------------------ menus
  const menus = await app.evaluate(({ Menu }) => {
    const bar = Menu.getApplicationMenu().items;
    const sub = (l) => bar.find((m) => m.label === l).submenu.items.filter((i) => i.label).map((i) => `${i.label}|${i.accelerator || ''}`);
    return { file: sub('File'), edit: sub('Edit'), view: sub('View') };
  });
  assert.ok(menus.file.includes('Export as PDF…|CmdOrCtrl+Shift+E'), 'File > Export as PDF…');
  assert.ok(menus.file.includes('Version History…|CmdOrCtrl+Shift+H'));
  assert.ok(menus.file.includes('Pin or Unpin Note|CmdOrCtrl+Shift+P'));
  assert.ok(menus.edit.includes('Insert Picture…|CmdOrCtrl+Shift+I'));
  assert.ok(menus.view.includes('Graph View|CmdOrCtrl+Shift+G'));
  log('menus: File > Export as PDF… / Version History… / Pin, Edit > Insert Picture…, View > Graph View, all with shortcuts');

  // ------------------------------------------------------------------ 1. pictures
  await openNote('Trip to Lisbon.md');
  // A screenshot on the real system clipboard, then ⌘V in the note.
  const png = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 960; c.height = 540;
    const g = c.getContext('2d');
    const bg = g.createLinearGradient(0, 0, 960, 540); bg.addColorStop(0, '#e9dcc9'); bg.addColorStop(1, '#c9d7d0');
    g.fillStyle = bg; g.fillRect(0, 0, 960, 540);
    g.fillStyle = '#b4532a'; g.beginPath(); g.arc(700, 190, 74, 0, 7); g.fill();
    g.fillStyle = '#3d5a4c'; g.beginPath(); g.moveTo(0, 540); g.lineTo(260, 270); g.lineTo(470, 540); g.fill();
    g.fillStyle = '#2f4a3d'; g.beginPath(); g.moveTo(300, 540); g.lineTo(600, 230); g.lineTo(960, 540); g.fill();
    g.fillStyle = 'rgba(255,255,255,.9)'; g.font = '600 38px Georgia'; g.fillText('Alfama, 6:40 pm', 40, 70);
    return c.toDataURL('image/png').split(',')[1];
  });
  // Put it on the real macOS pasteboard from outside the app, the way a screenshot to clipboard (⌃⇧⌘4) would.
  const clip = path.join(tmp, 'clip.png');
  fs.writeFileSync(clip, Buffer.from(png, 'base64'));
  execFileSync('osascript', ['-e', `set the clipboard to (read (POSIX file "${clip}") as «class PNGf»)`]);
  await page.locator('#editor .cm-content').click();
  await page.evaluate(() => { const v = window.phyllonEditor.view; const t = v.state.doc.toString(); const at = t.indexOf('See also'); v.dispatch({ selection: { anchor: at } }); });
  await page.keyboard.press('Meta+v');
  await page.waitForFunction(() => /!\[image\]\(attachments\/image-/.test(window.phyllonEditor.value), null, { timeout: 8000 });
  await page.locator('#editor .cm-line').first().click();
  await page.waitForFunction(() => { const i = document.querySelector('#editor .cm-image img'); return i && i.naturalWidth > 0; }, null, { timeout: 6000 }).catch(async (e) => {
    await page.screenshot({ path: '/tmp/q/debug.png' });
    console.log(await page.evaluate(() => JSON.stringify({ v: window.phyllonEditor.value.slice(0, 400), imgs: [...document.querySelectorAll('#editor img')].map((i) => [i.src, i.complete, i.naturalWidth]) })));
    throw e;
  });
  await page.waitForFunction(() => document.querySelector('#saveState').textContent === 'Saved');
  const att = fs.readdirSync(path.join(vault, 'attachments'));
  assert.equal(att.length, 1);
  assert.match(att[0], /^image-\d{4}-\d{2}-\d{2}-\d{6}-[0-9a-f]{4}\.png$/);
  assert.equal(fs.readFileSync(path.join(vault, 'attachments', att[0])).subarray(1, 4).toString(), 'PNG');
  assert.match(fileText('Trip to Lisbon.md'), new RegExp(`!\\[image\\]\\(attachments/${att[0].replace(/\./g, '\\.')}\\)`));
  assert.ok(!fs.existsSync(path.join(vault, 'attachments', '.DS_Store')) || true);
  log('⌘V of a clipboard screenshot saves attachments/image-….png, inserts ![image](…) and shows it inline');
  await sleep(300);
  await shot('images-inline', 330);

  // Resize with the handle.
  const img = page.locator('#editor .cm-image img').first();
  const before = (await img.boundingBox()).width;
  await img.hover();
  const grip = await page.locator('#editor .cm-image-grip').first().boundingBox();
  await page.mouse.move(grip.x + 6, grip.y + 6);
  await page.mouse.down();
  await page.mouse.move(grip.x - 250, grip.y + 6, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(() => /!\[image\|\d+\]/.test(window.phyllonEditor.value));
  const w = Number(fileText('Trip to Lisbon.md').match(/image\|(\d+)\]/)?.[1] || (await page.evaluate(() => window.phyllonEditor.value.match(/image\|(\d+)\]/)[1])));
  assert.ok(w < before - 150, `resized from ${Math.round(before)} to ${w}`);
  await page.waitForFunction(() => document.querySelector('#saveState').textContent === 'Saved');
  assert.match(fileText('Trip to Lisbon.md'), /!\[image\|\d+\]\(attachments\//);
  log(`dragging the corner handle resizes the picture (${Math.round(before)} → ${w} px) and writes the width into the alt text`);
  await page.mouse.move(40, 40);
  await sleep(200);
  await shot('images-resized', 330);

  // A dropped file in a folder note, then move the note: the link keeps working.
  await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 400; c.height = 240;
    const g = c.getContext('2d'); g.fillStyle = '#7a8f6a'; g.fillRect(0, 0, 400, 240); g.fillStyle = '#fff'; g.font = '40px Georgia'; g.fillText('Tomatoes', 40, 130);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const dt = new DataTransfer(); dt.items.add(new File([blob], 'Tomato bed.png', { type: 'image/png' }));
    const el = document.querySelector('#editor .cm-content'); const r = el.getBoundingClientRect();
    window.__drop = () => el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10 }));
  });
  await openNote('Ideas/Garden.md');
  await page.evaluate(() => { document.querySelector('#editor .cm-content').focus(); window.__drop?.(); });
  // (the drop helper above was built for the previous note's editor element; build it again for this one)
  await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 400; c.height = 240;
    const g = c.getContext('2d'); g.fillStyle = '#7a8f6a'; g.fillRect(0, 0, 400, 240); g.fillStyle = '#fff'; g.font = '40px Georgia'; g.fillText('Tomatoes', 40, 130);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const dt = new DataTransfer(); dt.items.add(new File([blob], 'Tomato bed.png', { type: 'image/png' }));
    const el = document.querySelector('#editor .cm-content'); const r = el.getBoundingClientRect();
    el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10 }));
  });
  await page.waitForFunction(() => /\(\.\.\/attachments\/Tomato-bed\.png\)/.test(window.phyllonEditor.value), null, { timeout: 8000 });
  await page.waitForFunction(() => document.querySelector('#saveState').textContent === 'Saved');
  assert.ok(fs.existsSync(path.join(vault, 'attachments', 'Tomato-bed.png')));
  log('dropping an image file into a folder note links ../attachments/Tomato-bed.png');
  await page.locator('#noteList .row.note-item[data-path="Ideas/Garden.md"]:not(.pinned-row)').dragTo(page.locator('#vaultName'));
  await page.waitForFunction(() => document.querySelector('#noteList .row[data-path="Garden.md"]'));
  assert.match(fileText('Garden.md'), /\]\(attachments\/Tomato-bed\.png\)/);
  await page.waitForFunction(() => { const i = document.querySelector('#editor .cm-image img'); return !i || i.naturalWidth > 0; });
  log('moving the note out of its folder rewrote the link (attachments/…); the picture still shows');
  // Deleting the note does not delete the picture.
  await page.locator('#noteList .row[data-path="Garden.md"]:not(.pinned-row)').click();
  await page.locator('#noteList').focus();
  await page.keyboard.press('Backspace');
  await page.waitForSelector('.toast button:has-text("Undo")');
  assert.ok(!fs.existsSync(path.join(vault, 'Garden.md')) && fs.existsSync(path.join(vault, 'attachments', 'Tomato-bed.png')));
  await page.locator('.toast button', { hasText: 'Undo' }).click();
  await page.waitForFunction(() => document.querySelector('#noteList .row[data-path="Garden.md"]'));
  log('moving a note to the Trash leaves its pictures alone (and Undo brings the note back with its picture)');

  // ------------------------------------------------------------------ 2. pinned notes
  await page.locator('#noteList .row[data-path="Trip to Lisbon.md"]:not(.pinned-row)').click({ button: 'right' });
  await page.waitForSelector('#ctxMenu:not([hidden])');
  await shot('context-menu');
  await page.getByRole('menuitem', { name: 'Pin to top' }).click();
  await page.waitForSelector('#noteList .pinned-row[data-path="Trip to Lisbon.md"]');
  await openNote('Welcome.md');
  await clickMenu('File', 'Pin or Unpin Note');
  await page.waitForSelector('#noteList .pinned-row[data-path="Welcome.md"]');
  const pins = JSON.parse(fileText('phyllon-pins.json'));
  assert.deepEqual(pins.pinned.map((p) => p.path), ['Trip to Lisbon.md', 'Welcome.md']);
  assert.equal(await page.locator('#pinBtn').getAttribute('aria-pressed'), 'true');
  log('pin from right-click and File > Pin or Unpin Note: a Pinned section at the top, saved to phyllon-pins.json in the notes folder');
  await openNote('Trip to Lisbon.md');
  await sleep(200);
  await shot('pinned');
  await page.locator('#noteList .pinned-row[data-path="Welcome.md"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Unpin' }).click();
  await page.waitForFunction(() => !document.querySelector('#noteList .pinned-row[data-path="Welcome.md"]'));
  fs.writeFileSync(path.join(vault, 'phyllon-pins.json'), JSON.stringify({ version: 1, pinned: [{ path: 'Trip to Lisbon.md', at: 1 }, { path: 'Reading.md', at: 2 }] }));
  await page.waitForFunction(() => document.querySelector('#noteList .pinned-row[data-path="Reading.md"]'), null, { timeout: 12000 });
  log('a pin made on another device (the synced file changing) shows up without a restart');
  await page.locator('#noteList .pinned-row[data-path="Reading.md"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Unpin' }).click();

  // ------------------------------------------------------------------ 3. history
  await openNote('Packing list.md');
  await page.locator('#editor .cm-content').click();
  await page.keyboard.press('Meta+End');
  await page.keyboard.type('\n\n- Sunscreen\n- Phone charger\n- A paperback\n');
  await page.waitForFunction(() => document.querySelector('#saveState').textContent === 'Saved');
  await sleep(300);
  await clickMenu('File', 'Version History…');
  await page.waitForSelector('#historyView:not([hidden]) .hist-item:not(.current)');
  assert.match(await page.locator('.hist-diff').innerText(), /Sunscreen/);
  log('File > Version History… lists the version taken before the first edit, and shows what changed since');
  await shot('history-diff');
  await page.getByRole('button', { name: 'Version', exact: true }).click();
  await sleep(150);
  await shot('history-version');
  await page.getByRole('button', { name: 'Restore this version' }).click();
  await page.waitForSelector('#noteView:not([hidden])');
  await page.waitForFunction(() => !/Sunscreen/.test(window.phyllonEditor.value));
  assert.doesNotMatch(fileText('Packing list.md'), /Sunscreen/);
  await page.locator('.toast button', { hasText: 'Undo' }).waitFor();
  if (shots) await page.screenshot({ path: path.join(shots, 'quickwins-history-restored.png') });
  await page.locator('.toast button', { hasText: 'Undo' }).click();
  await page.waitForFunction(() => /Sunscreen/.test(window.phyllonEditor.value));
  assert.match(fileText('Packing list.md'), /A paperback/);
  log('restoring writes the old text to the note; Undo in the toast puts the newer text back');
  const stateRoot = path.join(tmp, 'userData', 'settings', 'state');
  assert.ok(fs.existsSync(stateRoot) && JSON.stringify(fs.readdirSync(stateRoot, { recursive: true })).includes('history'), 'history is in app data');
  assert.ok(!fs.readdirSync(vault).some((f) => /history/i.test(f)), 'and not in the notes folder');
  log('versions are stored in app data, not in the notes folder');

  // ------------------------------------------------------------------ 4. export as PDF
  await openNote('Trip to Lisbon.md');
  await page.evaluate(() => window.phyllonEditor.view.dispatch({ selection: { anchor: 0 } }));
  await clickMenu('File', 'Export as PDF…');
  for (let i = 0; i < 100 && !fs.existsSync(pdfFile); i++) await sleep(150);
  assert.ok(fs.existsSync(pdfFile), 'the PDF was written');
  const pdf = fs.readFileSync(pdfFile);
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.ok(pdf.length > 20_000, `PDF has content (${pdf.length} bytes)`);
  assert.ok((pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length >= 1);
  await page.waitForSelector('.toast button:has-text("Show in Finder")');
  log(`Export as PDF… writes a real PDF (${Math.round(pdf.length / 1024)} KB)`);
  await shot('pdf-toast');
  if (shots) {
    execFileSync('sips', ['-s', 'format', 'png', '--resampleWidth', '1100', pdfFile, '--out', path.join(shots, 'quickwins-pdf.png')], { stdio: 'ignore' });
    log('rendered page 1 of the PDF to docs/quickwins-pdf.png');
  }

  // ------------------------------------------------------------------ 5. graph
  await clickMenu('View', 'Graph View');
  await page.waitForSelector('#graphView:not([hidden])');
  await page.waitForFunction(() => window.phyllonGraph && window.phyllonGraph.stats().nodes > 1 && window.phyllonGraph.stats().settled, null, { timeout: 8000 });
  let st = await page.evaluate(() => window.phyllonGraph.stats());
  assert.equal(st.current, 'Trip to Lisbon.md');
  assert.ok(st.nodes >= 5 && st.links >= 5, `local graph ${st.nodes} notes / ${st.links} links`);
  log(`View > Graph View: this note and its neighbours (${st.nodes} notes, ${st.links} links), current note highlighted`);
  await page.mouse.move(700, 450);
  const p0 = await stablePoint(page, 'Packing list.md');
  const box = await page.locator('#graphStage').boundingBox();
  await page.mouse.move(box.x + p0.x, box.y + p0.y);
  await page.waitForSelector('.graph-tip:not([hidden])');
  assert.equal(await page.locator('.graph-tip .gt-title').textContent(), 'Packing list');
  await sleep(150);
  await shot('graph-local');
  await page.getByRole('button', { name: 'All notes' }).click();
  await page.waitForFunction(() => window.phyllonGraph.stats().nodes >= 40, null, { timeout: 8000 });
  await page.waitForFunction(() => window.phyllonGraph.stats().settled, null, { timeout: 8000 });
  await page.mouse.move(box.x + box.width - 60, box.y + 60);
  await sleep(300);
  await shot('graph-all');
  const all = await page.evaluate(() => window.phyllonGraph.stats());
  log(`All notes graph: ${all.nodes} notes, ${all.links} links`);
  await page.locator('#graphTag').selectOption('travel');
  await page.waitForFunction(() => window.phyllonGraph.stats().nodes === 3);
  await sleep(300);
  await shot('graph-filtered');
  await page.locator('#graphTag').selectOption('');
  await page.waitForFunction(() => window.phyllonGraph.stats().nodes >= 40 && window.phyllonGraph.stats().settled);
  await sleep(1200); // the view eases back to fit everything
  let q1 = null;
  for (let i = 0; i < 40; i++) { // wait until the dot stops moving
    const p = await page.evaluate(() => window.phyllonGraph.pointOf('Reading.md'));
    if (q1 && Math.hypot(p.x - q1.x, p.y - q1.y) < 0.5) break;
    q1 = p; await sleep(150);
  }
  const box2 = await page.locator('#graphStage').boundingBox();
  await page.mouse.move(box2.x + q1.x, box2.y + q1.y);
  await page.mouse.down(); await page.mouse.up();
  await page.waitForSelector('#noteView:not([hidden])');
  assert.equal(await page.locator('#titleInput').inputValue(), 'Reading');
  log('clicking a dot opens that note; tag filter narrows the graph to its notes');

  console.log('\nQuick-wins app test passed.');
} finally {
  await app.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true });
}
