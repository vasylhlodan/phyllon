// Drives the real desktop app through the notes-location flows: first-run screen, switching with copy/move,
// and (optionally) a real cloud folder. Usage: node tests/app/location.mjs   (APP=dev to force `electron .`)
//   CLOUD_TEST_PARENT=/path/to/GoogleDrive.../My Drive  also does a real switch into <parent>/Phyllon-test-<n> and cleans up.
import { _electron as electron } from '@playwright/test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const packaged = path.join(root, 'dist', 'mac-arm64', 'Phyllon.app', 'Contents', 'MacOS', 'Phyllon');
const usePackaged = process.env.APP !== 'dev' && fs.existsSync(packaged);
const shots = process.env.SHOTS || '';
const cloudParent = process.env.CLOUD_TEST_PARENT || '';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'phyllon-loc-'));
const log = (m) => console.log(`✓ ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const launch = (env) => electron.launch({
  ...(usePackaged ? { executablePath: packaged, args: [] } : { args: [root] }),
  env: { ...process.env, PHYLLON_APP_USERDATA: path.join(tmp, 'userData'), PHYLLON_APP_NO_TRASH: '1', PHYLLON_CLAUDE_BIN: path.join(root, 'tests', 'fixtures', 'fake-claude.mjs'), ...env },
});
const ready = async (app) => { const p = await app.firstWindow(); await p.waitForSelector('body[data-ready="1"]', { timeout: 20000 }); return p; };
const cleanups = [];

try {
  console.log(`Launching ${usePackaged ? 'packaged Phyllon.app' : 'electron (dev)'}`);
  // ---- first run: nothing chosen yet, so the app asks where the notes go (default folder is a temp one, not ~/Documents)
  const home = path.join(tmp, 'Documents', 'Phyllon');
  let app = await launch({ PHYLLON_APP_DEFAULT_DIR: home });
  globalThis.__app = app;
  let page = await ready(app);
  await page.waitForSelector('#locFirst:not([hidden])');
  assert.equal(await page.locator('#locFirst h2').textContent(), 'Where should Phyllon keep your notes?');
  assert.ok(!/\/Users|\/var\/folders|~\//.test(await page.locator('#locFirst').innerText()), 'no paths on the first-run screen');
  assert.equal(await page.locator('#onboarding').isHidden(), true, 'Claude setup waits for this choice');
  if (shots) await page.screenshot({ path: path.join(shots, 'location-first-run.png') });
  log('first run shows "Where should Phyllon keep your notes?" with service names and no paths');
  await page.locator('#locFirst [data-loc=keep]').click();
  await page.waitForSelector('#onboarding:not([hidden])'); // then Claude's own first-run step
  await page.locator('#onboarding [data-ob=later]').click(); // "Not now" is remembered
  assert.ok(fs.existsSync(home));
  await app.close();
  app = await launch({ PHYLLON_APP_DEFAULT_DIR: home });
  globalThis.__app = app;
  page = await ready(app);
  assert.equal(await page.locator('#locFirst').isHidden(), true);
  log('after choosing, the screen does not come back');

  // ---- Settings (⌘,) → Notes location, the gear button and the sidebar label all lead to the same screen
  await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items[0].submenu.items.find((i) => i.label === 'Settings…').click());
  await page.waitForSelector('#settings:not([hidden]) .loc-grid');
  assert.equal(await page.locator('#setTitle').textContent(), 'Notes location');
  assert.match(await page.locator('.loc-card.current').innerText(), /This Mac/);
  if (shots) await page.screenshot({ path: path.join(shots, 'location-settings.png') });
  await page.keyboard.press('Escape');
  await page.locator('#settingsBtn').click();
  await page.waitForSelector('#settings:not([hidden])');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#locLabel').textContent(), 'Phyllon'); // a temp folder outside the home folder: just its name
  await page.locator('#locBtn').click();
  await page.waitForSelector('#settings:not([hidden]) .loc-grid');
  await page.keyboard.press('Escape');
  log('⌘, / gear / sidebar label all open Notes location; the sidebar names the place');

  // ---- notes to carry along
  fs.writeFileSync(path.join(home, 'Carried.md'), '# Carried\n\nSee [[Folded]] #trip\n');
  fs.mkdirSync(path.join(home, 'Sub'), { recursive: true });
  fs.writeFileSync(path.join(home, 'Sub', 'Folded.md'), 'back to [[Carried]]');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForFunction(() => document.querySelector('#noteList .row[data-path="Carried.md"]'));
  await page.locator('#noteList .row[data-path="Carried.md"]').click();
  // a chat so we can see the per-folder state travel with the notes

  const switchTo = async (dir, mode) => {
    const nav = page.waitForEvent('load', { timeout: 30000 }).catch(() => {});
    page.evaluate(([d, m]) => window.phyllonNative.location.switchTo({ dir: d, mode: m, label: 'Test place' }), [dir, mode]).catch(() => {});
    await nav;
    await page.waitForSelector('body[data-ready="1"]', { timeout: 20000 });
  };

  // Copy: originals stay, notes + folders land in the new place, links still resolve.
  const copyDest = path.join(tmp, 'Copy Dest', 'Phyllon');
  await switchTo(copyDest, 'copy');
  assert.equal(fs.readFileSync(path.join(copyDest, 'Carried.md'), 'utf8'), '# Carried\n\nSee [[Folded]] #trip\n');
  assert.ok(fs.existsSync(path.join(copyDest, 'Sub', 'Folded.md')));
  assert.ok(fs.existsSync(path.join(home, 'Carried.md')), 'copy keeps the originals');
  await page.waitForSelector('.toast');
  assert.match(await page.locator('.toast').first().innerText(), /Copied \d+ notes to Test place/);
  const back = await page.evaluate(() => fetch('/api/note?path=Carried.md').then((r) => r.json()));
  assert.equal(back.outgoing[0].path, 'Sub/Folded.md', '[[links]] still resolve after the switch');
  log('copy: notes and folders arrive, originals stay, links resolve, the page says what happened');

  // Move: verified copy, then the originals go.
  const moveDest = path.join(tmp, 'Move Dest', 'Phyllon');
  await switchTo(moveDest, 'move');
  assert.ok(fs.existsSync(path.join(moveDest, 'Sub', 'Folded.md')));
  assert.ok(!fs.existsSync(path.join(copyDest, 'Carried.md')) && !fs.existsSync(path.join(copyDest, 'Sub')), 'move removes originals after verifying');
  log('move: verified copy, then originals removed');

  // Open as is: another folder with its own notes is used untouched.
  const other = path.join(tmp, 'Existing');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'Theirs.md'), 'theirs');
  await switchTo(other, 'open');
  assert.ok(await page.locator('.note-item', { hasText: 'Theirs' }).count());
  assert.ok(fs.existsSync(path.join(moveDest, 'Carried.md')), 'open leaves the old folder alone');
  log('open as is: the other folder is used untouched');

  // Same-named note in the destination is never overwritten.
  const clash = path.join(tmp, 'Clash');
  fs.mkdirSync(clash);
  fs.writeFileSync(path.join(clash, 'Theirs.md'), 'different');
  await switchTo(clash, 'copy');
  assert.equal(fs.readFileSync(path.join(clash, 'Theirs.md'), 'utf8'), 'different');
  assert.equal(fs.readFileSync(path.join(clash, 'Theirs (from this Mac).md'), 'utf8'), 'theirs');
  log('copying into a folder with a same-named note keeps both');

  // A folder that cannot be used says why and stays put.
  const r = await page.evaluate(() => window.phyllonNative.location.switchTo({ dir: '/System/Phyllon-nope', mode: 'open' }));
  assert.equal(r.ok, false);
  assert.ok(r.error);
  log('an unusable folder is refused with a plain message, notes stay where they were');

  // ---- changes from "another device" show up by themselves, and a dirty note asks instead of overwriting
  await page.locator('#noteList .row[data-path="Theirs.md"]').click();
  await page.waitForFunction(() => document.querySelector('#titleInput')?.value === 'Theirs');
  fs.writeFileSync(path.join(clash, 'Theirs.md'), 'synced from my phone');
  await page.waitForFunction(() => window.phyllonEditor.value === 'synced from my phone', null, { timeout: 10000 });
  fs.writeFileSync(path.join(clash, 'Arrived.md'), 'new from phone');
  await page.waitForSelector('#noteList .row[data-path="Arrived.md"]', { timeout: 10000 });
  await page.locator('#editor .cm-content').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' plus mine');
  fs.writeFileSync(path.join(clash, 'Theirs.md'), 'phone edited again');
  await page.waitForSelector('#conflict:not([hidden])', { timeout: 10000 });
  assert.equal(fs.readFileSync(path.join(clash, 'Theirs.md'), 'utf8'), 'phone edited again');
  if (shots) await page.screenshot({ path: path.join(shots, 'location-conflict.png') });
  await page.locator('#conflict [data-conflict=theirs]').click();
  await page.waitForFunction(() => window.phyllonEditor.value === 'phone edited again');
  log('sync from another device refreshes the tree and the open note; an edited note gets a conflict banner, never overwritten');

  // ---- optional: a real cloud folder
  if (cloudParent) {
    assert.ok(fs.existsSync(cloudParent), `${cloudParent} exists`);
    const test = path.join(cloudParent, `Phyllon-test-${Date.now().toString(36)}`);
    await switchTo(test, 'copy');
    assert.ok(fs.existsSync(path.join(test, 'Theirs.md')), 'notes are in the cloud folder');
    assert.match(await page.locator('#locLabel').textContent(), /Google Drive|iCloud|Dropbox|OneDrive/);
    await page.locator('#locBtn').click();
    await page.waitForSelector('#settings:not([hidden]) .loc-grid');
    assert.match(await page.locator('.loc-lead').innerText(), /saved on /);
    if (shots) await page.screenshot({ path: path.join(shots, 'location-cloud.png') });
    await page.keyboard.press('Escape');
    await page.locator('#noteList .row[data-path="Theirs.md"]').click();
    await page.locator('#editor .cm-content').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' (edited in the cloud folder)');
    await page.waitForFunction(() => document.querySelector('#saveState')?.textContent === 'Saved');
    assert.match(fs.readFileSync(path.join(test, 'Theirs.md'), 'utf8'), /edited in the cloud folder/);
    // outside write into the cloud folder shows up
    fs.writeFileSync(path.join(test, 'FromElsewhere.md'), 'written by another device');
    await page.waitForSelector('#noteList .row[data-path="FromElsewhere.md"]', { timeout: 15000 });
    const hidden = fs.readdirSync(test).filter((n) => n.startsWith('.'));
    assert.deepEqual(hidden, [], 'no hidden files (state, temp) are left in the cloud folder');
    log(`real cloud folder: switch, save, outside change, no hidden files (${path.basename(path.dirname(cloudParent))})`);
    // Go back to a local folder, then remove the test folder. macOS only lets the app (not this script) into a cloud folder, so the app does it.
    await switchTo(clash, 'open');
    fs.rmSync(test, { recursive: true, force: true }); // by exact path: macOS may refuse to *list* a cloud folder, but not this
    assert.equal(fs.existsSync(test), false, 'the test folder was removed from the cloud folder');
    log('cleaned up the test folder in the cloud folder');
  }
  console.log('\nLocation app test passed.');
} finally {
  await globalThis.__app?.close().catch(() => {});
  await sleep(100);
  fs.rmSync(tmp, { recursive: true, force: true });
}
