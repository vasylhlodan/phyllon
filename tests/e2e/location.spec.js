import { test, expect } from '@playwright/test';
import { open } from './helpers.js';

// A stand-in for the desktop shell (Electron preload), so the screens that need it can run in a browser.
const nativeStub = (firstRun) => `
  window.__calls = [];
  window.phyllonNative = {
    onMenu() {}, vaultMenu() {}, pickFolder: async () => null, reveal: (r) => window.__calls.push(['reveal', r]),
    location: {
      get: async () => ({ firstRun: ${firstRun}, macDir: '/tmp/phyllon-mac/Phyllon', flash: null }),
      choose: async () => '/tmp/phyllon-other',
      keepFirst: async () => { window.__calls.push(['keep']); return true; },
      switchTo: (o) => { window.__calls.push(['switch', o]); return new Promise(() => {}); },
      onProgress: (cb) => { window.__progress = cb; },
    },
  };`;

test('the sidebar names the place in plain words, and clicking it opens Notes location', async ({ page }) => {
  await open(page);
  await expect(page.locator('#locLabel')).toHaveText('Google Drive · Phyllon');
  await page.locator('#locBtn').click();
  await expect(page.locator('#settings')).toBeVisible();
  await expect(page.locator('#setTitle')).toHaveText('Notes location');
  await expect(page.locator('.loc-lead')).toContainText('saved on Google Drive');
  await expect(page.locator('.loc-card.current')).toContainText('Google Drive');
  // The browser build cannot move the folder: it says so and the cards are inert.
  await expect(page.locator('#settingsBody')).toContainText('runs in a browser');
  await expect(page.locator('.loc-card').first()).toBeDisabled();
});

test('raw paths stay hidden until asked for', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.locator('#settings')).toBeVisible();
  await expect(page.locator('#settingsBody')).not.toContainText('CloudStorage');
  await page.getByRole('button', { name: 'Show folder location' }).click();
  await expect(page.locator('.loc-path')).toContainText('Library/CloudStorage/GoogleDrive-me@example.com/My Drive/Phyllon');
});

test('Settings has Notes location, Claude, Appearance and Shortcuts', async ({ page }) => {
  await open(page);
  await page.locator('#settingsBtn').click();
  await expect(page.locator('#setNav .set-tab')).toHaveText(['Notes location', 'Claude', 'Appearance', 'Shortcuts']);
  await page.locator('#setNav [data-set-section=look]').click();
  await page.getByLabel('Large', { exact: true }).check();
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--note-size').trim())).toBe('20px');
  await page.getByLabel('Dark').check();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByLabel('Match my Mac').check();
  await page.locator('#setNav [data-set-section=keys]').click();
  await expect(page.locator('#settingsBody')).toContainText('New note');
  await page.locator('#setNav [data-set-section=ai]').click();
  await expect(page.locator('#settingsBody')).toContainText('Backend');
});

test('first run asks where to keep the notes, with big choices and no paths', async ({ page }) => {
  await page.addInitScript(nativeStub(true));
  await open(page);
  const screen = page.locator('#locFirst');
  await expect(screen).toBeVisible();
  await expect(screen.locator('h2')).toHaveText('Where should Phyllon keep your notes?');
  await expect(screen.locator('.loc-card')).toHaveText([/This Mac/, /Google Drive/, /Another folder/]);
  await expect(screen).toContainText('What does “syncing” mean?');
  expect(await screen.innerText()).not.toMatch(/\/Users|~\/|CloudStorage/);
  // Claude's setup waits until the place is chosen.
  await expect(page.locator('#onboarding')).toBeHidden();
  await expect(screen.locator('.loc-card.current')).toContainText('Google Drive');
  await screen.locator('.loc-card', { hasText: 'This Mac' }).click();
  await expect.poll(() => page.evaluate(() => window.__calls.some((c) => c[0] === 'switch'))).toBe(true);
  const call = await page.evaluate(() => window.__calls.find((c) => c[0] === 'switch'));
  expect(call[1].mode).toBe('open');
  expect(call[1].dir).toBe('/tmp/phyllon-mac/Phyllon');
});

test('"Keep notes on…" accepts the current place', async ({ page }) => {
  await page.addInitScript(nativeStub(true));
  await open(page);
  await page.locator('#locFirst [data-loc=keep]').click();
  await expect(page.locator('#locFirst')).toBeHidden();
  expect(await page.evaluate(() => window.__calls.some((c) => c[0] === 'keep'))).toBe(true);
});

test('changing the place asks what to do with the notes, then shows progress', async ({ page }) => {
  await page.addInitScript(nativeStub(false));
  await open(page);
  await expect(page.locator('#locFirst')).toBeHidden();
  await page.locator('#locBtn').click();
  await page.locator('.loc-card', { hasText: 'This Mac' }).click();
  await expect(page.locator('.loc-h2')).toHaveText('Use This Mac for your notes?');
  const opts = page.locator('.loc-opt');
  await expect(opts).toHaveCount(3);
  await expect(opts.nth(0)).toContainText('Copy my');
  await expect(opts.nth(1)).toContainText('Move my');
  await expect(opts.nth(2)).toContainText('Start with an empty folder');
  await opts.nth(1).click();
  await page.getByRole('button', { name: 'Use This Mac' }).click();
  await expect(page.locator('.loc-bar')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__calls.some((c) => c[0] === 'switch'))).toBe(true);
  const call = await page.evaluate(() => window.__calls.find((c) => c[0] === 'switch'));
  expect(call[1]).toMatchObject({ dir: '/tmp/phyllon-mac/Phyllon', mode: 'move' });
  await page.evaluate(() => window.__progress({ done: 3, total: 6, file: 'a.md', phase: 'copy' }));
  await expect(page.locator('#settingsBody')).toContainText('3 of 6');
  await expect(page.locator('.loc-bar')).toHaveAttribute('aria-valuenow', '50');
});

test('Another folder… uses the folder dialog', async ({ page }) => {
  await page.addInitScript(nativeStub(false));
  await open(page);
  await page.locator('#locBtn').click();
  await page.locator('.loc-card', { hasText: 'Another folder' }).click();
  await expect(page.locator('.loc-h2')).toContainText('Use');
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.locator('.loc-grid')).toBeVisible();
});
