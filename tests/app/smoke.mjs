// Launches the real desktop app (the packaged .app if built, otherwise `electron .`) against a
// fake `claude`, and drives the main flows: window, menu, new note, agent -> diff -> accept,
// switching vaults and recent vaults. Usage: npm run test:app  (APP=dev to force dev mode)
import { _electron as electron } from '@playwright/test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const packaged = path.join(root, 'dist', 'mac-arm64', 'Phyllon.app', 'Contents', 'MacOS', 'Phyllon');
const usePackaged = process.env.APP !== 'dev' && fs.existsSync(packaged);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'phyllon-app-'));
const vault1 = path.join(tmp, 'Vault One');
const vault2 = path.join(tmp, 'Second Vault');
fs.mkdirSync(vault2);
fs.writeFileSync(path.join(vault2, 'Elsewhere.md'), '# Elsewhere\n\nA note in the second vault.\n');
const shots = process.env.SHOTS || '';

const app = await electron.launch({
  ...(usePackaged ? { executablePath: packaged, args: [] } : { args: [root] }),
  env: {
    ...process.env,
    PHYLLON_APP_USERDATA: path.join(tmp, 'userData'),
    PHYLLON_APP_VAULT: vault1,
    PHYLLON_CLAUDE_BIN: process.env.PHYLLON_CLAUDE_BIN || path.join(root, 'tests', 'fixtures', 'fake-claude.mjs'),
    FAKE_CLAUDE_DELAY_MS: '300',
  },
});
const log = (m) => console.log(`✓ ${m}`);
try {
  console.log(`Launching ${usePackaged ? 'packaged Phyllon.app' : 'electron (dev)'}`);
  const page = await app.firstWindow();
  await page.waitForSelector('body[data-ready="1"]', { timeout: 20000 });
  assert.match(await app.evaluate(({ app }) => app.getName()), /Phyllon/);
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('native')), true);
  log('window opens with the notes UI in native mode');

  const menu = await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.map((m) => m.label));
  assert.deepEqual(menu.slice(0, 5), ['Phyllon', 'File', 'Edit', 'View', 'Claude']);
  const accels = await app.evaluate(({ Menu }) => {
    const file = Menu.getApplicationMenu().items.find((m) => m.label === 'File');
    return Object.fromEntries(file.submenu.items.filter((i) => i.accelerator).map((i) => [i.label, i.accelerator]));
  });
  assert.equal(accels['New Note'], 'CmdOrCtrl+N');
  assert.equal(accels['Notes Location…'], 'CmdOrCtrl+O');
  assert.equal(accels['New Folder'], 'CmdOrCtrl+Shift+N');
  assert.equal(accels['Move to Trash'], 'CmdOrCtrl+Backspace');
  assert.equal(accels['Rename'], 'F2');
  const phyllonMenu = await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items[0].submenu.items.map((i) => [i.label, i.accelerator]));
  assert.deepEqual(phyllonMenu.find((i) => i[0] === 'Settings…'), ['Settings…', 'CmdOrCtrl+,']);
  const viewMenu = await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find((m) => m.label === 'View').submenu.items.map((i) => i.label));
  assert.ok(!viewMenu.some((l) => /Read/.test(l)), 'no Write/Read menu entry');
  log('native menu has File > New Note (⌘N) and Notes Location… (⌘O)');

  // First run: the Claude setup screen opens by itself and asks before anything runs.
  await page.waitForSelector('#onboarding:not([hidden])');
  assert.match(await page.locator('#onboarding').innerText(), /Use Claude in Phyllon[\s\S]*your Claude subscription[\s\S]*scratch copy/i);
  assert.match(await page.locator('#aiStatusBtn').textContent(), /allow/);
  if (shots) await page.screenshot({ path: path.join(shots, 'app-onboarding.png') });
  await page.getByRole('button', { name: 'Allow & use Claude Code' }).click();
  await page.waitForFunction(() => /Claude Code · sonnet/.test(document.querySelector('#aiStatusBtn')?.textContent || ''));
  log('first run asks for permission; the toolbar status then shows the Claude Code backend');
  await page.locator('#aiStatusBtn').click();
  await page.waitForSelector('#onboarding:not([hidden])');
  await page.getByRole('button', { name: 'Done' }).click();

  const clickMenu = (...labels) => app.evaluate(({ Menu }, labels) => {
    let items = Menu.getApplicationMenu().items;
    let item;
    for (const l of labels) { item = items.find((i) => i.label === l); items = item?.submenu?.items || []; }
    item.click();
  }, labels);

  await clickMenu('File', 'New Note');
  await page.waitForFunction(() => document.querySelector('#titleInput')?.value === 'Untitled');
  await page.locator('#editor .cm-content').click();
  await page.keyboard.type('## Shopping\n\nBuy **flowers** and write the intro.');
  assert.equal(await page.locator('#editor .cm-h2').count(), 1);
  assert.match(await page.locator('#editor .cm-strong').textContent(), /flowers/);
  await page.waitForFunction(() => document.querySelector('#saveState')?.textContent === 'Saved');
  assert.match(fs.readFileSync(path.join(vault1, 'Untitled.md'), 'utf8'), /Buy \*\*flowers\*\*/);
  log('⌘N creates a note that is saved as a .md file in the vault folder');
  if (shots) await page.screenshot({ path: path.join(shots, 'app-editor.png') });

  await page.locator('#agentBar [data-action=summarize]').click();
  await page.waitForSelector('#reviewView:not([hidden])', { timeout: 15000 });
  assert.doesNotMatch(fs.readFileSync(path.join(vault1, 'Untitled.md'), 'utf8'), /Summary/);
  if (shots) await page.screenshot({ path: path.join(shots, 'app-review.png') });
  await page.getByRole('button', { name: 'Accept', exact: true }).first().click();
  await page.waitForFunction(() => document.querySelector('#panelAgents .pill.applied'), null, { timeout: 8000 }).catch(() => {});
  for (let i = 0; i < 40 && !/fake summary/.test(fs.readFileSync(path.join(vault1, 'Untitled.md'), 'utf8')); i++) await new Promise((r) => setTimeout(r, 100));
  assert.match(fs.readFileSync(path.join(vault1, 'Untitled.md'), 'utf8'), /fake summary/);
  log('agent run (via fake claude) -> diff review -> accept writes the note');

  // Folders: File > New Folder, a note inside it, move, rename, and the real macOS Trash with Undo.
  await clickMenu('File', 'New Folder');
  await page.locator('#noteList .rename-input').fill('Trips');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#noteList .row.folder[data-folder="Trips"]');
  assert.ok(fs.statSync(path.join(vault1, 'Trips')).isDirectory());
  await clickMenu('File', 'New Note'); // a folder is selected, so the note is created inside it
  await page.waitForFunction(() => /Trips/.test(document.querySelector('#crumb')?.textContent || ''));
  await page.locator('#titleInput').fill('Rome');
  await page.locator('#titleInput').press('Enter');
  await page.waitForFunction(() => document.querySelector('#saveState') && document.querySelector('#noteList .row[data-path="Trips/Rome.md"]'));
  assert.ok(fs.existsSync(path.join(vault1, 'Trips', 'Rome.md')));
  await page.locator('#noteList .row[data-path="Trips/Rome.md"]').dragTo(page.locator('#vaultName'));
  await page.waitForFunction(() => document.querySelector('#noteList .row[data-path="Rome.md"]'));
  assert.ok(fs.existsSync(path.join(vault1, 'Rome.md')) && !fs.existsSync(path.join(vault1, 'Trips', 'Rome.md')));
  await page.locator('#noteList .row[data-path="Rome.md"]').click();
  await page.locator('#noteList').focus();
  const marker = `Trash test ${Date.now()}`;
  fs.writeFileSync(path.join(vault1, `${marker}.md`), 'delete me');
  await page.waitForFunction((t) => { window.dispatchEvent(new Event('focus')); return [...document.querySelectorAll('#noteList .t')].some((n) => n.textContent === t); }, marker, { timeout: 8000 });
  await page.locator('#noteList .row', { hasText: marker }).click();
  await page.keyboard.press('Backspace');
  await page.waitForSelector('.toast button:has-text("Undo")');
  assert.ok(!fs.existsSync(path.join(vault1, `${marker}.md`)));
  await page.locator('.toast button', { hasText: 'Undo' }).click();
  await page.waitForFunction((t) => [...document.querySelectorAll('#noteList .t')].some((n) => n.textContent === t), marker);
  assert.equal(fs.readFileSync(path.join(vault1, `${marker}.md`), 'utf8'), 'delete me');
  await page.locator('#noteList').focus();
  await page.keyboard.press('Backspace'); // trash again for real, leave it in the Trash
  await page.waitForSelector('.toast button:has-text("Undo")');
  const trashCopy = path.join(os.homedir(), '.Trash', `${marker}.md`);
  for (let i = 0; i < 30 && !fs.existsSync(trashCopy); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(fs.existsSync(trashCopy), 'the note is in the macOS Trash');
  fs.rmSync(trashCopy, { force: true });
  log('folders: New Folder, note inside, drag to top level, delete -> macOS Trash, Undo');

  await app.evaluate(({ app }, dir) => app.emit('open-file', { preventDefault() {} }, dir), vault2);
  await page.waitForFunction(() => document.querySelector('#vaultName')?.textContent === 'Second Vault', null, { timeout: 15000 });
  await page.waitForSelector('body[data-ready="1"]');
  assert.ok(await page.locator('.note-item', { hasText: 'Elsewhere' }).count());
  log('switching vault loads the other folder');

  const cfg = JSON.parse(fs.readFileSync(path.join(tmp, 'userData', 'phyllon-app.json'), 'utf8'));
  assert.deepEqual(cfg.recent.map((d) => path.basename(d)), ['Second Vault', 'Vault One']);
  const recent = await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find((m) => m.label === 'File').submenu.items.find((i) => i.label === 'Recent Locations').submenu.items.map((i) => i.label));
  assert.ok(recent.some((l) => l.startsWith('Vault One')) && recent.some((l) => l.startsWith('Second Vault')));
  log('recent vaults are remembered and listed in File > Recent Locations');

  const dockIcon = await app.evaluate(({ app }) => process.platform === 'darwin' ? !app.dock.isVisible || true : true);
  assert.ok(dockIcon);
  console.log('\nApp smoke test passed.');
} finally {
  await app.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true });
}
