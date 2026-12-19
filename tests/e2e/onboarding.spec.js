import { test, expect } from '@playwright/test';
import { uid, makeNote, open, agentBar } from './helpers.js';

// Server: the fake claude is only logged in for a custom config folder (like an Orca profile), which sits
// among the "other logins" on this fake HOME. No consent has been given yet.
test.describe.configure({ mode: 'serial' });

test('first run: explains, finds the login in another folder, asks before anything runs', async ({ page }) => {
  await open(page);
  const ob = page.locator('#onboarding');
  await expect(ob).toBeVisible();
  await expect(ob).toContainText('your Claude subscription');
  await expect(ob).toContainText('What an agent may touch');
  await expect(ob).toContainText('A scratch copy');
  await expect(ob).toContainText('Read, Edit, Write');
  await expect(ob).toContainText('Nothing reaches your vault until you press Accept');
  await expect(ob).toContainText('Claude Code is installed');
  await expect(ob).toContainText('not logged in');

  // The login lives in a custom CLAUDE_CONFIG_DIR: Phyllon finds it and offers it.
  const row = ob.locator('.ob-found-row');
  await expect(row).toContainText('claude-profiles');
  await expect(page.locator('#aiStatusBtn')).toContainText('Claude Code: log in');
  await expect(ob.getByRole('button', { name: 'Allow & use Claude Code' })).toBeDisabled();
  await row.getByRole('button', { name: 'Use this login' }).click();
  await expect(ob).toContainText('You are logged in');
  await expect(ob).toContainText('max plan');

  // Logged in is not permission: still nothing runs.
  await expect(page.locator('#aiStatusBtn')).toContainText('Claude Code: allow');
  await expect(agentBar(page)).toHaveClass(/locked/);
  const p = await makeNote(page, uid('Consent'), 'some text');
  const blocked = await page.request.post('/api/agents/runs', { data: { action: 'rewrite', path: p } });
  expect(blocked.status()).toBe(412);
  expect((await blocked.json()).error).toMatch(/permission|configured|not set up/i);

  await ob.getByRole('button', { name: 'Allow & use Claude Code' }).click();
  await expect(ob).toBeHidden();
  await expect(page.locator('#aiStatusBtn')).toContainText('Claude Code · sonnet');
  await expect(page.locator('#aiStatusBtn')).toContainText('Claude Code · sonnet');
  await expect(agentBar(page)).not.toHaveClass(/locked/);
  const ok = await page.request.post('/api/agents/runs', { data: { action: 'rewrite', path: p } });
  expect(ok.ok()).toBeTruthy();
});

test('the status in the toolbar leads back to the screen, where permission can be taken back', async ({ page }) => {
  await open(page);
  await expect(page.locator('#onboarding')).toBeHidden(); // consent is remembered, no nagging
  await makeNote(page, uid('Anything'), 'x');
  await open(page);
  await page.locator('#aiStatusBtn').click();
  const ob = page.locator('#onboarding');
  await expect(ob).toContainText('You have allowed Phyllon to use Claude Code');
  await ob.getByRole('link', { name: 'Take permission back' }).click();
  await expect(ob).toContainText('Permission taken back');
  await expect(page.locator('#aiStatusBtn')).toContainText('Claude Code: allow');
  await expect(agentBar(page)).toHaveClass(/locked/);
  await ob.getByRole('button', { name: 'Allow & use Claude Code' }).click();
  await expect(page.locator('#aiStatusBtn')).toContainText('Claude Code · sonnet');
});

test('typing a config folder by hand works too', async ({ page }) => {
  await page.request.put('/api/ai/settings', { data: { claudeConfigDir: '/nonexistent' } });
  await open(page);
  await page.locator('#aiStatusBtn').click();
  const ob = page.locator('#onboarding');
  await expect(ob).toContainText('not logged in');
  await ob.getByRole('button', { name: 'Choose config folder…' }).click();
  await expect(ob.locator('#obFolder')).toBeVisible();
  await ob.locator('#obFolder').fill('/also/nonexistent');
  await ob.getByRole('button', { name: 'Use folder' }).click();
  await expect(ob).toContainText('No Claude Code login found');
  await expect(ob.locator('.ob-actions code').first()).toContainText('auth login');
  await page.request.put('/api/ai/settings', { data: { claudeConfigDir: '' } });
});
