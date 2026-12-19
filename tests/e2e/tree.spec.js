import { test, expect } from '@playwright/test';
import { uid, makeNote, open, readNote } from './helpers.js';

const row = (page, text) => page.locator('#noteList .row', { has: page.locator('.t', { hasText: new RegExp(`^${text}$`) }) });
const api = (page, method, url, data) => page.request.fetch(url, { method, data });
// HTML5 drag and drop through real DragEvents. (A mouse drag works too, but in a long list the target can be scrolled out of reach.)
async function dnd(page, src, dst) {
  const from = await src.elementHandle();
  const to = await dst.elementHandle();
  await page.evaluate(([a, b]) => {
    const dt = new DataTransfer();
    const fire = (el, type) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
    fire(a, 'dragstart'); fire(b, 'dragenter'); fire(b, 'dragover'); fire(b, 'drop'); fire(a, 'dragend');
  }, [from, to]);
}
const folderRow = (page, name) => page.locator(`#noteList .row.folder[data-folder="${name}"]`);

test('new folder button creates a real folder and renames it inline', async ({ page }) => {
  await open(page);
  const name = uid('Folder').replace(/ /g, '-');
  await page.getByRole('button', { name: 'New folder' }).click();
  const input = page.locator('#noteList .rename-input');
  await expect(input).toBeFocused();
  await input.fill(name);
  await input.press('Enter');
  await expect(folderRow(page, name)).toBeVisible();
  const vault = await (await page.request.get('/api/vault')).json();
  expect(vault.folders).toContain(name);
});

test('nested folders expand and collapse; notes made inside land in the folder; right-click menu has every action', async ({ page }) => {
  const outer = uid('Outer').replace(/ /g, '-');
  await page.request.post('/api/folder', { data: { name: outer } });
  await page.request.post('/api/folder', { data: { name: 'Inner', parent: outer } });
  const n = uid('Deep');
  await page.request.post('/api/note', { data: { title: n, folder: `${outer}/Inner`, content: 'x' } });
  await open(page);
  await expect(folderRow(page, outer)).toBeVisible();
  await expect(row(page, n)).toHaveCount(0); // collapsed
  await folderRow(page, outer).click();
  await folderRow(page, `${outer}/Inner`).click();
  await expect(row(page, n)).toBeVisible();
  await folderRow(page, outer).click(); // collapse hides the nested rows
  await expect(row(page, n)).toHaveCount(0);
  await folderRow(page, outer).click();

  await folderRow(page, outer).click({ button: 'right' });
  const menu = page.locator('#ctxMenu');
  for (const label of ['New note here', 'New folder here', 'Rename', 'Move to…', 'Move to Trash']) await expect(menu.getByRole('menuitem', { name: new RegExp(label) })).toBeVisible();
  await menu.getByRole('menuitem', { name: /New note here/ }).click();
  await expect(page.locator('#titleInput')).toHaveValue(/^Untitled/);
  await expect(page.locator('#crumb')).toContainText(outer);

  await row(page, n).click({ button: 'right' });
  for (const label of ['Open', 'Rename', 'Duplicate', 'Move to…', 'Move to Trash']) await expect(menu.getByRole('menuitem', { name: new RegExp(label) })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
});

test('drag a note into a folder moves the file and keeps [[links]] working; folder drag nests it', async ({ page }) => {
  const folder = uid('Dest').replace(/ /g, '-');
  const other = uid('Other').replace(/ /g, '-');
  await page.request.post('/api/folder', { data: { name: folder } });
  await page.request.post('/api/folder', { data: { name: other } });
  const target = uid('Mover');
  await makeNote(page, target, 'moving');
  const linker = await makeNote(page, uid('Linker'), `see [[${target}]]`);
  await open(page);
  await dnd(page, row(page, target), folderRow(page, folder));
  await expect(page.locator('.toast', { hasText: `Moved “${target}”` })).toBeVisible();
  expect((await readNote(page, `${folder}/${target}.md`)).content).toBe('moving');
  expect((await page.request.get(`/api/note?path=${encodeURIComponent(`${target}.md`)}`)).status()).toBe(404);
  const l = await readNote(page, linker);
  expect(l.outgoing[0].path).toBe(`${folder}/${target}.md`);
  await expect(row(page, target)).toBeVisible(); // the folder opened when the note landed in it

  await dnd(page, folderRow(page, other), folderRow(page, folder));
  await expect(folderRow(page, `${folder}/${other}`)).toBeAttached();
  const vault = await (await page.request.get('/api/vault')).json();
  expect(vault.folders).toContain(`${folder}/${other}`);
  expect(vault.folders).not.toContain(other);

  // Dropping on the vault name at the top goes back to the top level.
  await dnd(page, row(page, target), page.locator('#vaultName'));
  await expect.poll(async () => (await page.request.get(`/api/note?path=${encodeURIComponent(`${target}.md`)}`)).status()).toBe(200);
});

test('move picker and inline rename update links and the open note', async ({ page }) => {
  const folder = uid('Picker').replace(/ /g, '-');
  await page.request.post('/api/folder', { data: { name: folder } });
  const title = uid('Renamable');
  const p = await makeNote(page, title, 'body');
  const linker = await makeNote(page, uid('Ref'), `[[${title}]]`);
  await open(page, p);
  await row(page, title).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Move to…/ }).click();
  await page.locator(`#moveList [data-dest="${folder}"]`).click();
  await expect(page.locator('#crumb')).toContainText(folder);
  await expect(page.locator('#titleInput')).toHaveValue(title);

  await row(page, title).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Rename/ }).click();
  const input = page.locator('#noteList .rename-input');
  const renamed = uid('Renamed');
  await input.fill(renamed);
  await input.press('Enter');
  await expect(row(page, renamed)).toBeVisible();
  await expect(page.locator('#titleInput')).toHaveValue(renamed);
  expect((await readNote(page, linker)).content).toBe(`[[${renamed}]]`);
  expect((await readNote(page, `${folder}/${renamed}.md`)).title).toBe(renamed);
});

test('delete goes to the trash with an Undo toast; Backspace on a selected note; folders ask first', async ({ page }) => {
  const title = uid('Trashable');
  const p = await makeNote(page, title, 'precious words');
  await open(page, p);
  await row(page, title).click();
  await expect(page.locator('#noteList')).toBeFocused();
  await page.keyboard.press('Backspace');
  const toast = page.locator('.toast', { hasText: 'moved to the Trash' });
  await expect(toast).toBeVisible();
  await expect(row(page, title)).toHaveCount(0);
  expect((await page.request.get(`/api/note?path=${encodeURIComponent(p)}`)).status()).toBe(404);
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(row(page, title)).toBeVisible();
  expect((await readNote(page, p)).content).toBe('precious words');

  // Non-empty folder: a clear confirm, and Cancel leaves everything alone.
  const folder = uid('Bin').replace(/ /g, '-');
  await page.request.post('/api/folder', { data: { name: folder } });
  const inner = uid('Inside');
  await page.request.post('/api/note', { data: { title: inner, folder, content: 'in' } });
  await page.reload();
  await expect(page.locator('body')).toHaveAttribute('data-ready', '1');
  await folderRow(page, folder).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Move to Trash/ }).click();
  const dlg = page.locator('#confirm');
  await expect(dlg).toContainText('1 note');
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await expect(folderRow(page, folder)).toBeVisible();
  await folderRow(page, folder).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Move to Trash/ }).click();
  await page.locator('#confirmYes').click();
  await expect(folderRow(page, folder)).toHaveCount(0);
  await page.locator('.toast', { hasText: folder }).getByRole('button', { name: 'Undo' }).click();
  await expect(folderRow(page, folder)).toBeVisible();
  expect((await readNote(page, `${folder}/${inner}.md`)).content).toBe('in');

  // An empty folder needs no confirm, just the Undo toast.
  const empty = uid('Hollow').replace(/ /g, '-');
  await page.request.post('/api/folder', { data: { name: empty } });
  await page.reload();
  await folderRow(page, empty).click();
  await page.keyboard.press('Backspace');
  await expect(page.locator('#confirm')).toBeHidden();
  await expect(folderRow(page, empty)).toHaveCount(0);
});

test('shortcuts are discoverable: ⌘K lists them and ⌘/ opens the sheet', async ({ page }) => {
  await open(page);
  await page.keyboard.press('ControlOrMeta+k');
  await page.locator('#paletteInput').fill('trash');
  await expect(page.locator('.pal-item', { hasText: 'Trash' }).first()).toBeVisible();
  await page.locator('#paletteInput').fill('new folder');
  await expect(page.locator('.pal-item', { has: page.locator('.t', { hasText: /^New folder$/ }) })).toContainText(/N/);
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+/');
  await expect(page.locator('#shortcuts')).toContainText('Move to Trash');
  await expect(page.locator('#shortcuts')).toContainText('New folder');
});

test('first-run tip can be dismissed and stays dismissed', async ({ page }) => {
  await open(page);
  await page.evaluate(() => localStorage.removeItem('phyllon-tip'));
  await page.reload();
  await expect(page.locator('#tip')).toBeVisible();
  await page.locator('#tipClose').click();
  await expect(page.locator('#tip')).toBeHidden();
  await page.reload();
  await expect(page.locator('#tip')).toBeHidden();
});
