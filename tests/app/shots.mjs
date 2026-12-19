// Drives the packaged app like a new user (empty vault -> folders, nested notes, move, rename, delete, undo)
// and writes screenshots into docs/. Usage: node tests/app/shots.mjs
import { _electron as electron } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const docs = path.join(root, 'docs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'phyllon-shots-'));
const vault = path.join(tmp, 'Notes');
const app = await electron.launch({
  executablePath: path.join(root, 'dist', 'mac-arm64', 'Phyllon.app', 'Contents', 'MacOS', 'Phyllon'),
  env: { ...process.env, PHYLLON_APP_USERDATA: path.join(tmp, 'ud'), PHYLLON_APP_VAULT: vault, PHYLLON_APP_NO_TRASH: '1', PHYLLON_CLAUDE_BIN: path.join(root, 'tests', 'fixtures', 'fake-claude.mjs') },
});
const shot = (page, name) => page.screenshot({ path: path.join(docs, name) });
try {
  const page = await app.firstWindow();
  await page.setViewportSize?.({ width: 1360, height: 860 }).catch(() => {});
  await page.waitForSelector('body[data-ready="1"]');
  await page.waitForSelector('#onboarding:not([hidden])');
  await page.getByRole('button', { name: 'Allow & use Claude Code' }).click();
  await page.waitForFunction(() => document.querySelector('#onboarding').hidden || true);
  await page.evaluate(() => { document.querySelector('#onboarding').hidden = true; });
  await page.waitForTimeout(400);
  await shot(page, 'after-first-run.png');

  // New folder (inline rename), then a subfolder inside it.
  const folderName = async (name) => { await page.locator('#noteList .rename-input').fill(name); await page.keyboard.press('Enter'); await page.waitForTimeout(250); };
  await page.getByRole('button', { name: 'New folder' }).click();
  await folderName('Projects');
  await page.locator('#noteList .row.folder[data-folder="Projects"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'New folder here' }).click();
  await folderName('Website');
  await page.locator('#noteList .row.folder[data-folder="Projects/Website"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'New note here' }).click();
  await page.waitForFunction(() => document.querySelector('#titleInput').value === 'Untitled');
  await page.locator('#titleInput').fill('Launch plan');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Ship the site. Related: [[Roadmap]]\n\n#work');
  await page.waitForTimeout(900);
  // A second note in Projects, and a top-level note dragged into it.
  await page.locator('#noteList .row.folder[data-folder="Projects"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'New note here' }).click();
  await page.waitForFunction(() => document.querySelector('#titleInput').value === 'Untitled');
  await page.locator('#titleInput').fill('Roadmap');
  await page.keyboard.press('Enter');
  await page.keyboard.type('What comes after [[Launch plan]].');
  await page.waitForTimeout(900);
  await page.evaluate(async () => { await fetch('/api/note', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Reading list', content: 'Books to read.' }) }); });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForSelector('#noteList .row[data-path="Reading list.md"]');
  await page.locator('#noteList .row[data-path="Reading list.md"]').dragTo(page.locator('#noteList .row.folder[data-folder="Projects"]'));
  await page.waitForSelector('#noteList .row[data-path="Projects/Reading list.md"]');
  await page.locator('#noteList .row[data-path="Projects/Reading list.md"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await page.locator('#noteList .rename-input').fill('Books');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#noteList .row[data-path="Projects/Books.md"]');
  await page.locator('#noteList .row[data-path="Projects/Website/Launch plan.md"]').click();
  await page.waitForTimeout(500);
  await shot(page, 'after-tree.png');

  await page.locator('#noteList .row[data-path="Projects/Books.md"]').click({ button: 'right' });
  await page.waitForTimeout(200);
  await shot(page, 'after-context-menu.png');
  await page.getByRole('menuitem', { name: 'Move to Trash' }).click();
  await page.waitForSelector('.toast button:has-text("Undo")');
  await page.waitForTimeout(500);
  await shot(page, 'after-trash-undo.png');
  await page.locator('.toast button', { hasText: 'Undo' }).click();
  await page.waitForSelector('#noteList .row[data-path="Projects/Books.md"]');

  await page.keyboard.press('Meta+/');
  await page.waitForTimeout(200);
  await shot(page, 'after-shortcuts.png');
  await page.keyboard.press('Escape');
  await page.getByRole('tab', { name: /Activity/ }).click();
  await page.waitForTimeout(5000);
  await shot(page, 'after-activity.png');
  console.log('Screenshots written to docs/');
} catch (e) {
  console.log(await (await app.firstWindow()).evaluate(() => [...document.querySelectorAll('#noteList .row')].map((r) => r.dataset.path || r.dataset.folder || r.textContent)));
  throw e;
} finally {
  await app.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true });
}
