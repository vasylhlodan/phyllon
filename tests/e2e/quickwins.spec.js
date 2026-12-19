import { test, expect } from '@playwright/test';
import { uid, makeNote, open, readNote, editorText, cm } from './helpers.js';

/** Paste (or drop) a picture the way the browser delivers one: a File inside a DataTransfer. */
async function sendPicture(page, how, { w = 400, h = 200, type = 'image/png', name = 'image.png' } = {}) {
  await cm(page).click();
  await page.evaluate(async ({ how, w, h, type, name }) => {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    g.fillStyle = '#c4604a'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#fff'; g.fillRect(20, 20, w / 2, h / 3);
    const blob = await new Promise((r) => c.toBlob(r, type));
    const dt = new DataTransfer();
    dt.items.add(new File([blob], name, { type }));
    const el = document.querySelector('#editor .cm-content');
    if (how === 'paste') el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    else {
      const r = el.getBoundingClientRect();
      el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.top + 10 }));
    }
  }, { how, w, h, type, name });
}
const picture = (page) => page.locator('#editor .cm-image img');
const loaded = async (page) => { await expect(picture(page).first()).toBeVisible(); await expect.poll(() => picture(page).first().evaluate((i) => i.naturalWidth)).toBeGreaterThan(0); };

test.describe('pictures', () => {
  test('pasting a screenshot saves it in attachments/, links it and shows it inline', async ({ page }) => {
    const path = await makeNote(page, uid('Pic'), 'Before\n\nAfter');
    await open(page, path);
    await sendPicture(page, 'paste');
    await expect.poll(() => editorText(page)).toMatch(/!\[image\]\(attachments\/image-\d{4}-\d{2}-\d{2}-\d{6}-[0-9a-f]{4}\.png\)/);
    await loaded(page);
    const file = (await editorText(page)).match(/\((attachments\/[^)]+)\)/)[1];
    const res = await page.request.get(`/vault-file/${file}`);
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toBe('image/png');
    // The note on disk is plain Markdown with an ordinary link.
    await expect.poll(async () => (await readNote(page, path)).content).toContain(`](${file})`);
    // The attachments folder is not shown as a folder of notes.
    const vault = await (await page.request.get('/api/vault')).json();
    expect(vault.folders).not.toContain('attachments');
  });

  test('dropping an image file keeps its name; a second pasted picture never overwrites the first', async ({ page }) => {
    const path = await makeNote(page, uid('Drop'), '');
    await open(page, path);
    await sendPicture(page, 'drop', { name: 'Floor plan.png' });
    await expect.poll(() => editorText(page)).toContain('![Floor plan](attachments/Floor-plan.png)');
    await sendPicture(page, 'paste', { w: 300 });
    await sendPicture(page, 'paste', { w: 310 });
    const text = await editorText(page);
    const links = [...text.matchAll(/\]\((attachments\/[^)]+)\)/g)].map((m) => m[1]);
    expect(new Set(links).size).toBe(3);
  });

  test('a picture in a folder note uses ../attachments and survives moving and renaming the note', async ({ page }) => {
    const folder = uid('Pics').replace(/ /g, '-');
    await page.request.post('/api/folder', { data: { name: folder } });
    const title = uid('InFolder');
    const created = await (await page.request.post('/api/note', { data: { title, folder, content: 'x' } })).json();
    await open(page, created.path);
    await sendPicture(page, 'paste');
    await expect.poll(() => editorText(page)).toMatch(/\]\(\.\.\/attachments\/image-/);
    await loaded(page);
    await page.waitForTimeout(900); // saved
    const move = await page.request.post('/api/move', { data: { path: created.path, folder: '' } });
    expect(move.ok()).toBeTruthy();
    const moved = (await move.json()).path;
    const moved2 = await (await page.request.post('/api/note/rename', { data: { path: moved, title: `${title} renamed` } })).json();
    expect((await readNote(page, moved2.path)).content).toMatch(/\]\(attachments\/image-/); // the link was rewritten for the new folder
    await open(page, moved2.path);
    await loaded(page);
  });

  test('deleting a note leaves its pictures in place', async ({ page }) => {
    const path = await makeNote(page, uid('Del'), 'x');
    await open(page, path);
    await sendPicture(page, 'paste');
    await loaded(page);
    await page.waitForTimeout(900);
    const file = (await editorText(page)).match(/\((attachments\/[^)]+)\)/)[1];
    expect((await page.request.delete(`/api/note?path=${encodeURIComponent(path)}`)).ok()).toBeTruthy();
    expect((await page.request.get(`/vault-file/${file}`)).status()).toBe(200);
    const unused = await (await page.request.get('/api/attachments/unused')).json();
    expect(unused.files).toContain(file.split('/').pop());
  });

  test('drag the corner handle to resize; the width is saved in the alt text; double-click resets', async ({ page }) => {
    const path = await makeNote(page, uid('Size'), 'Text');
    await open(page, path);
    await sendPicture(page, 'paste', { w: 600, h: 300 });
    await loaded(page);
    await page.locator('#editor .cm-line').first().click(); // leave the image line so it renders as a picture
    const img = picture(page).first();
    const before = (await img.boundingBox()).width;
    await img.hover();
    const grip = page.locator('#editor .cm-image-grip').first();
    const g = await grip.boundingBox();
    await page.mouse.move(g.x + 6, g.y + 6);
    await page.mouse.down();
    await page.mouse.move(g.x - 144, g.y + 6, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => editorText(page)).toMatch(/!\[image\|\d{3}\]\(attachments\//);
    const w = Number((await editorText(page)).match(/image\|(\d+)\]/)[1]);
    expect(w).toBeLessThan(before - 100);
    await expect.poll(async () => Math.round((await picture(page).first().boundingBox()).width)).toBe(w);
    await expect.poll(async () => (await readNote(page, path)).content, { timeout: 4000 }).toMatch(/image\|\d+\]/);
    await picture(page).first().hover();
    await grip.dblclick();
    await expect.poll(() => editorText(page)).not.toMatch(/image\|\d+\]/);
  });

  test('Insert picture… is in Cmd+K, and a file that is not a picture says so', async ({ page }) => {
    const path = await makeNote(page, uid('Cmd'), 'x');
    await open(page, path);
    await page.keyboard.press('ControlOrMeta+k');
    await page.locator('#paletteInput').fill('picture');
    await expect(page.locator('#paletteList')).toContainText('Insert picture…');
    await page.keyboard.press('Escape');
    const r = await page.request.post('/api/attachment?name=notes.pdf', { data: '%PDF-1.4 not a picture' });
    expect(r.status()).toBe(415);
    expect((await r.json()).error).toMatch(/PNG, JPEG/);
  });
});

test.describe('pinned notes', () => {
  const pinnedRows = (page) => page.locator('#noteList .row.pinned-row .t');
  test('pin from the right-click menu, the toolbar pin and Cmd+K; they list under Pinned and survive a reload', async ({ page }) => {
    const a = uid('PinA'), b = uid('PinB'), c = uid('PinC');
    const pa = await makeNote(page, a, 'a'), pb = await makeNote(page, b, 'b'), pc = await makeNote(page, c, 'c');
    await open(page, pa);
    // 1. right-click
    await page.locator(`#noteList .row.note-item[data-path="${pb}"]:not(.pinned-row)`).click({ button: 'right' });
    await page.locator('#ctxMenu').getByRole('menuitem', { name: /Pin to top/ }).click();
    await expect(pinnedRows(page)).toHaveText([b]);
    await expect(page.locator('#noteList .section-label').first()).toHaveText('Pinned');
    // 2. the pin button in the toolbar (open note)
    await expect(page.locator('#pinBtn')).toHaveAttribute('aria-pressed', 'false');
    await page.locator('#pinBtn').click();
    await expect(page.locator('#pinBtn')).toHaveAttribute('aria-pressed', 'true');
    await expect(pinnedRows(page)).toHaveText([b, a]);
    // 3. Cmd+K on another note
    await page.locator(`#noteList .row.note-item[data-path="${pc}"]:not(.pinned-row)`).click();
    await page.keyboard.press('ControlOrMeta+k');
    await page.locator('#paletteInput').fill('pin this');
    await page.locator('#paletteList .pal-item', { hasText: 'Pin this note to the top' }).click();
    await expect(pinnedRows(page)).toHaveText([b, a, c]);
    // stored in the notes folder, in a small visible file
    const vault = await (await page.request.get('/api/vault')).json();
    expect(vault.pinned.slice(-3)).toEqual([pb, pa, pc]);
    await page.reload();
    await expect(page.locator('body')).toHaveAttribute('data-ready', '1');
    await expect(pinnedRows(page)).toContainText([b, a, c]);
    // unpin from the pinned row's own menu
    await page.locator(`#noteList .pinned-row[data-path="${pb}"]`).click({ button: 'right' });
    await page.locator('#ctxMenu').getByRole('menuitem', { name: /^Unpin/ }).click();
    await expect(pinnedRows(page)).toHaveText([a, c]);
  });

  test('a pinned note keeps its pin when it is renamed', async ({ page }) => {
    const t = uid('PinRen');
    const p = await makeNote(page, t, 'x');
    await page.request.post('/api/pin', { data: { path: p, pinned: true } });
    await open(page, p);
    await expect(pinnedRows(page).filter({ hasText: t })).toHaveCount(1);
    await page.request.post('/api/note/rename', { data: { path: p, title: `${t} new` } });
    await page.reload();
    await expect(pinnedRows(page).filter({ hasText: `${t} new` })).toHaveCount(1);
  });
});

test.describe('version history', () => {
  const put = (page, path, content) => page.request.put('/api/note', { data: { path, content } });

  test('browse versions, see what changed, read one, restore it, and undo the restore', async ({ page }) => {
    const path = await makeNote(page, uid('Hist'), 'Line one\nLine two\n');
    await put(page, path, 'Line one\nLine two\nLine three, added later\n');
    await open(page, path);
    await page.locator('#historyBtn').click();
    await expect(page.locator('#historyView')).toBeVisible();
    const items = page.locator('.hist-item:not(.current)');
    await expect(items).toHaveCount(1);
    await expect(items.first()).toContainText('Line one');
    // Changes: the later line shows as added
    await expect(page.locator('.hist-diff .l.add')).toContainText('Line three, added later');
    await expect(page.locator('.hist-stat')).toContainText('+1');
    // Version: the old text rendered
    await page.getByRole('button', { name: 'Version', exact: true }).click();
    await expect(page.locator('.hist-preview')).toContainText('Line two');
    await expect(page.locator('.hist-preview')).not.toContainText('Line three');
    // Restore
    await page.getByRole('button', { name: 'Restore this version' }).click();
    await expect(page.locator('#noteView')).toBeVisible();
    await expect.poll(() => editorText(page)).toBe('Line one\nLine two\n');
    expect((await readNote(page, path)).content).toBe('Line one\nLine two\n');
    // Undo from the toast
    await page.locator('.toast button', { hasText: 'Undo' }).click();
    await expect.poll(() => editorText(page)).toBe('Line one\nLine two\nLine three, added later\n');
    expect((await readNote(page, path)).content).toBe('Line one\nLine two\nLine three, added later\n');
  });

  test('Cmd+K, the right-click menu and Escape all work; a note with no history explains itself', async ({ page }) => {
    const path = await makeNote(page, uid('Fresh'), 'just made');
    await open(page, path);
    await page.keyboard.press('ControlOrMeta+k');
    await page.locator('#paletteInput').fill('version history');
    await page.locator('#paletteList .pal-item', { hasText: 'Version history of this note' }).click();
    await expect(page.locator('#historyView')).toBeVisible();
    await expect(page.locator('.hist-empty')).toContainText('No earlier versions yet');
    await expect(page.locator('.hist-note')).toContainText('as it is now');
    await page.keyboard.press('Escape');
    await expect(page.locator('#noteView')).toBeVisible();
    await page.locator(`#noteList .row.note-item[data-path="${path}"]`).click({ button: 'right' });
    await expect(page.locator('#ctxMenu').getByRole('menuitem', { name: /Version history/ })).toBeVisible();
  });

  test('typing in the editor makes a version the first time, then waits (throttled)', async ({ page }) => {
    const path = await makeNote(page, uid('Typed'), 'start');
    await open(page, path);
    await cm(page).click();
    await page.keyboard.press('End');
    for (const word of [' one', ' two', ' three']) { await page.keyboard.type(word); await page.waitForTimeout(800); } // three saves
    const h = await (await page.request.get(`/api/history?path=${encodeURIComponent(path)}`)).json();
    expect(h.versions.length).toBe(1);
    expect(h.versions[0].preview).toBe('start');
  });
});

test.describe('export as PDF', () => {
  test('the note opens as a printable page (the browser version prints it), and the menu entry is discoverable', async ({ page }) => {
    const t = uid('Export');
    const path = await makeNote(page, t, `# ${t}\n\nSome **bold** text.\n\n- [x] done\n- [ ] todo\n\n> quoted\n`);
    await open(page, path);
    await page.keyboard.press('ControlOrMeta+k');
    await page.locator('#paletteInput').fill('pdf');
    await expect(page.locator('#paletteList')).toContainText('Export this note as PDF…');
    await page.keyboard.press('Escape');
    const popup = page.waitForEvent('popup');
    await page.locator('#moreBtn').click();
    await page.locator('#ctxMenu').getByRole('menuitem', { name: /Export as PDF/ }).click();
    const tab = await popup;
    await tab.waitForLoadState();
    expect(tab.url()).toContain('/export?path=');
    await expect(tab.locator('h1.doc-title')).toHaveText(t);
    await expect(tab.locator('.cb.on')).toHaveCount(1);
    await expect(tab.locator('blockquote')).toContainText('quoted');
    const bg = await tab.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(bg).toBe('rgb(255, 255, 255)'); // always the light theme
    await tab.close();
  });
});

test.describe('graph', () => {
  const graphStats = (page) => page.evaluate(() => window.phyllonGraph.stats());
  async function nodePoint(page, id) {
    const p = await page.evaluate((id) => window.phyllonGraph.pointOf(id), id);
    const box = await page.locator('#graphStage').boundingBox();
    return { x: box.x + p.x, y: box.y + p.y };
  }

  test('local and whole-folder graphs: hover shows the title, click opens the note, filters narrow it', async ({ page }) => {
    const tag = `g${Date.now().toString(36)}`;
    const hub = uid('Hub'), leafA = uid('LeafA'), leafB = uid('LeafB'), far = uid('Far'), lone = uid('Lone');
    const pLeafA = await makeNote(page, leafA, `leaf a #${tag}`);
    const pLeafB = await makeNote(page, leafB, 'leaf b');
    const pFar = await makeNote(page, far, `far away #${tag}`);
    const pHub = await makeNote(page, hub, `[[${leafA}]] [[${leafB}]]`);
    await makeNote(page, lone, 'nothing links here');
    await page.request.put('/api/note', { data: { path: pLeafB, content: `leaf b -> [[${far}]]` } });
    await open(page, pHub);
    await page.locator('#graphBtn').click();
    await expect(page.locator('#graphView')).toBeVisible();
    await expect.poll(async () => (await graphStats(page)).settled).toBe(true);
    // local graph, 1 link: the hub and its two leaves
    let st = await graphStats(page);
    expect(st.nodes).toBe(3);
    expect(st.links).toBe(2);
    expect(st.current).toBe(pHub);
    await expect(page.locator('#graphCount')).toHaveText('3 notes · 2 links');
    // two links away: also "Far"
    await page.getByRole('button', { name: '2 links' }).click();
    expect((await graphStats(page)).nodes).toBe(4);
    // hover shows the title
    const pt = await nodePoint(page, pLeafA);
    await page.mouse.move(pt.x, pt.y);
    await expect(page.locator('.graph-tip')).toBeVisible();
    await expect(page.locator('.graph-tip .gt-title')).toHaveText(leafA);
    // whole folder, then filter by tag
    await page.getByRole('button', { name: 'All notes' }).click();
    st = await graphStats(page);
    expect(st.nodes).toBeGreaterThanOrEqual(5);
    await page.locator('#graphTag').selectOption(tag);
    await expect.poll(async () => (await graphStats(page)).nodes).toBe(2);
    await page.locator('#graphTag').selectOption('');
    await page.locator('#graphOrphans').check();
    await expect.poll(async () => (await graphStats(page)).nodes).toBeLessThan(st.nodes);
    await page.locator('#graphOrphans').uncheck();
    // zoom with the wheel (pan/zoom), then click a note: it opens
    const k0 = (await graphStats(page)).k;
    const box = await page.locator('#graphStage').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -300);
    await expect.poll(async () => (await graphStats(page)).k).toBeGreaterThan(k0);
    await page.locator('#graphTag').selectOption(tag);
    await expect.poll(async () => (await graphStats(page)).nodes).toBe(2);
    await page.getByRole('button', { name: 'Fit' }).click();
    await page.waitForTimeout(500);
    const target = await nodePoint(page, pFar);
    await page.mouse.move(target.x, target.y);
    await page.mouse.down();
    await page.mouse.up();
    await expect(page.locator('#noteView')).toBeVisible();
    await expect(page.locator('#titleInput')).toHaveValue(far);
  });

  test('a note with no links says so; Escape closes the graph; the sidebar button toggles it', async ({ page }) => {
    const p = await makeNote(page, uid('Solo'), 'no links');
    await open(page, p);
    await page.locator('#graphBtn').click();
    await expect(page.locator('.graph-empty')).toContainText('no links yet');
    await page.keyboard.press('Escape');
    await expect(page.locator('#noteView')).toBeVisible();
    await page.locator('#graphBtn').click();
    await expect(page.locator('#graphView')).toBeVisible();
    await page.locator('#graphBtn').click();
    await expect(page.locator('#graphView')).toBeHidden();
  });

  test('stays smooth with 400 notes: laid out fast, and pan and zoom frames are cheap', async ({ page }) => {
    test.setTimeout(120_000);
    const stamp = Date.now().toString(36);
    const first = await makeNote(page, `Big ${stamp} 0`, 'root');
    const ids = [`Big ${stamp} 0`];
    // 400 notes in a loose web of links (each links to 1 or 2 earlier ones), created through the API in parallel batches
    for (let b = 1; b < 400; b += 40) {
      await Promise.all(Array.from({ length: Math.min(40, 400 - b) }, (_, j) => {
        const i = b + j;
        const links = [`[[Big ${stamp} ${Math.floor(Math.random() * i)}]]`, i % 3 === 0 ? `[[Big ${stamp} ${Math.floor(Math.random() * i)}]]` : ''].join(' ');
        return page.request.post('/api/note', { data: { title: `Big ${stamp} ${i}`, content: `note ${i} ${links}` } });
      }));
    }
    ids.length = 0;
    await open(page, first);
    const t0 = Date.now();
    await page.locator('#graphBtn').click();
    await page.getByRole('button', { name: 'All notes' }).click();
    await expect.poll(async () => (await graphStats(page)).nodes, { timeout: 15000 }).toBeGreaterThanOrEqual(400);
    const opened = Date.now() - t0;
    // frame cost while zooming and panning
    const perFrame = await page.evaluate(async () => {
      const stage = document.querySelector('#graphStage canvas');
      const r = stage.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const times = [];
      for (let i = 0; i < 60; i++) {
        const t = performance.now();
        stage.dispatchEvent(new WheelEvent('wheel', { deltaY: i < 30 ? -40 : 40, clientX: cx, clientY: cy, bubbles: true, cancelable: true }));
        await new Promise((res) => requestAnimationFrame(res));
        times.push(performance.now() - t);
      }
      times.sort((a, b) => a - b);
      return { median: times[30], p90: times[54] };
    });
    console.log(`graph, 400 notes: open+layout ${opened} ms; frame median ${perFrame.median.toFixed(1)} ms, p90 ${perFrame.p90.toFixed(1)} ms`);
    expect(opened).toBeLessThan(6000);
    expect(perFrame.p90).toBeLessThan(34); // no worse than ~30 fps at the 90th percentile, even on a slow machine
  });
});
