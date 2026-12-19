// Makes the marketing screenshots in docs/screenshots from the real app, a demo notes folder and a stand-in `claude`.
// Usage: node scripts/screenshots.mjs
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeDemoVault, rewrites } from './demo-vault.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'docs', 'screenshots');
fs.mkdirSync(outDir, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'phyllon-shots-'));
const vault = path.join(tmp, 'Notes');
writeDemoVault(vault);
fs.writeFileSync(path.join(tmp, 'rewrites.json'), JSON.stringify(rewrites));
const port = 4719;
const base = `http://127.0.0.1:${port}`;
const srv = spawn('node', ['server/index.js', '--vault', vault, '--config', path.join(tmp, 'config'), '--port', String(port)], {
  cwd: root, stdio: 'ignore',
  env: { ...process.env, ANTHROPIC_API_KEY: '', PHYLLON_AI: 'claude-code', PHYLLON_CLAUDE_BIN: path.join(root, 'scripts', 'demo-claude.mjs'), PHYLLON_DEMO_REWRITES: path.join(tmp, 'rewrites.json') },
});
for (let i = 0; i < 50; i++) { try { if ((await fetch(`${base}/api/vault`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 200)); }
await fetch(`${base}/api/ai/consent`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ granted: true }) });

const browser = await chromium.launch();
try {
  for (const theme of ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: theme });
    await ctx.addInitScript((t) => { localStorage.setItem('phyllon-theme', t); localStorage.setItem('phyllon-tip', '1'); localStorage.setItem('phyllon-open', JSON.stringify(['Projects', 'Ideas'])); }, theme);
    const page = await ctx.newPage();
    const shot = (name) => page.screenshot({ path: path.join(outDir, `${name}-${theme}.png`) });
    const open = async (rel) => { await page.goto(`${base}/#/note/${encodeURIComponent(rel)}`); await page.reload(); await page.waitForSelector('body[data-ready="1"]'); await page.waitForTimeout(500); };

    // 1. The editor with live preview and the links panel.
    await open('Projects/Launch plan.md');
    await shot('editor');

    // 2. The graph.
    await page.locator('#graphBtn').click();
    await page.getByRole('button', { name: 'All notes' }).click();
    await page.waitForTimeout(2500);
    await shot('graph');
    await page.locator('#graphBtn').click();

    // 3. An agent proposes a change; review it as a diff.
    await open('Projects/Meeting notes.md');
    await page.locator('#agentBar [data-action=rewrite], [data-action=rewrite]').first().click();
    await page.waitForSelector('#reviewView:not([hidden])', { timeout: 20000 });
    await page.waitForTimeout(700);
    await shot('agent-review');
    await page.getByRole('button', { name: 'Reject all' }).click(); await page.waitForTimeout(400);

    // 4. Settings: Claude (your own Claude Code login).
    await open('Welcome.md');
    await page.locator('#settingsBtn').click();
    await page.waitForSelector('#settings:not([hidden])');
    await page.locator('[data-set-section=ai]').click();
    await page.waitForTimeout(600);
    // Show the usual install location rather than this machine's path to the stand-in binary.
    await page.evaluate(() => { const w = document.createTreeWalker(document.querySelector('#settingsBody'), NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) if (n.nodeValue.includes('demo-claude.mjs')) n.nodeValue = '/opt/homebrew/bin/claude'; });
    await page.waitForTimeout(500);
    await shot('settings-claude');
    await ctx.close();
  }
} finally {
  await browser.close();
  srv.kill();
}
console.log('Screenshots written to', outDir);
