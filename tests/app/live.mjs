// LIVE check (costs a little of your Claude Code plan): launches the packaged app with a bare GUI-like
// PATH, no API key, and runs one real "Summarize" agent through the local `claude` login.
// Usage: npm run dist && node tests/app/live.mjs
import { _electron as electron } from '@playwright/test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const packaged = path.join(root, 'dist', 'mac-arm64', 'Phyllon.app', 'Contents', 'MacOS', 'Phyllon');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'phyllon-live-'));
const vault = path.join(tmp, 'Live Vault');
fs.mkdirSync(vault);
fs.writeFileSync(path.join(vault, 'Garden.md'), '# Garden\n\nI want to plant tomatoes and basil in April. The raised bed needs new soil first, and I should ask Maria about compost.\n');
const shots = process.env.SHOTS || '';

const env = { ...process.env, PHYLLON_APP_USERDATA: path.join(tmp, 'userData'), PHYLLON_APP_VAULT: vault, PHYLLON_CLAUDE_MODEL: process.env.PHYLLON_CLAUDE_MODEL || 'haiku', PATH: '/usr/bin:/bin' };
delete env.ANTHROPIC_API_KEY;
delete env.PHYLLON_CLAUDE_BIN;
delete env.PHYLLON_AI;

const app = await electron.launch({ executablePath: packaged, args: [], env });
try {
  const page = await app.firstWindow();
  await page.waitForSelector('body[data-ready="1"]', { timeout: 20000 });
  // Permission first (the real first-run screen).
  await page.waitForSelector('#onboarding:not([hidden])');
  await page.getByRole('button', { name: 'Allow & use Claude Code' }).click();
  await page.waitForFunction(() => /Claude Code ·/.test(document.querySelector('#aiStatusBtn')?.textContent || ''), null, { timeout: 20000 });
  const label = (await page.locator('#aiStatusBtn').textContent()).trim();
  console.log('AI status button:', label);
  assert.match(label, /Claude Code/);
  await page.locator('.note-item', { hasText: 'Garden' }).click();
  await page.locator('#agentBar [data-action=summarize]').click();
  await page.getByRole('tab', { name: /Activity/ }).click();
  await page.waitForSelector('#panelAgents .pill.running', { timeout: 10000 });
  await page.locator('#panelAgents button[data-log]').first().click();
  // watch the live activity stream in
  const seen = new Set();
  const t0 = Date.now();
  while (Date.now() - t0 < 120000) {
    for (const l of await page.locator('#panelAgents .ev').allTextContents()) if (!seen.has(l)) { seen.add(l); console.log('  stream:', l.replace(/\s+/g, ' ').slice(0, 120)); }
    if (await page.locator('#reviewView:not([hidden])').count()) break;
    await page.waitForTimeout(400);
  }
  await page.waitForSelector('#reviewView:not([hidden])', { timeout: 5000 });
  console.log('Agent summary:', (await page.locator('.review-summary').textContent()).trim());
  assert.doesNotMatch(fs.readFileSync(path.join(vault, 'Garden.md'), 'utf8'), /Summary/, 'vault untouched before accept');
  if (shots) await page.screenshot({ path: path.join(shots, 'live-review.png') });
  await page.getByRole('button', { name: 'Accept', exact: true }).first().click();
  for (let i = 0; i < 50 && !/Summary/i.test(fs.readFileSync(path.join(vault, 'Garden.md'), 'utf8')); i++) await new Promise((r) => setTimeout(r, 100));
  const after = fs.readFileSync(path.join(vault, 'Garden.md'), 'utf8');
  console.log('--- Garden.md after accept ---\n' + after);
  assert.match(after, /Summary/i);
  console.log('LIVE run through Claude Code login: OK');
} finally {
  await app.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true });
}
