import { test, expect } from '@playwright/test';
import { uid, makeNote, open, readNote, agentBar, cm } from './helpers.js';

test('without an API key the editor works and AI shows a clear setup state', async ({ page }) => {
  await open(page);
  await expect(page.locator('#aiStatusBtn')).toContainText('AI not set up');
  await expect(agentBar(page)).toHaveClass(/locked/);

  // Writing still works.
  const p = await makeNote(page, uid('Offline'), '');
  await open(page, p);
  await cm(page).click();
  await page.keyboard.type('Plain notes work without AI.');
  await expect(page.locator('#saveState')).toHaveText('Saved');
  expect((await readNote(page, p)).content).toBe('Plain notes work without AI.');

  // Agent buttons explain the setup instead of failing.
  await agentBar(page).locator('[data-action=rewrite]').click();
  await expect(page.locator('#settings')).toBeVisible();
  await expect(page.locator('#settings .status-line')).toContainText('AI is not set up');
  await page.getByRole('button', { name: 'Close' }).click();

  await page.getByRole('tab', { name: 'Chat' }).click();
  await expect(page.locator('#panelChat .setup-card')).toContainText('Connect Claude');
  await page.getByRole('tab', { name: 'Links' }).click();
  await expect(page.locator('#panelLinks')).toContainText('Connect Claude to get tag and link suggestions');
});

test('saving a key in settings switches AI on', async ({ page }) => {
  await open(page);
  await page.locator('#aiStatusBtn').click();
  await page.locator('#setKey').fill('sk-ant-not-a-real-key');
  await page.locator('#setBg').uncheck();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('#aiStatusBtn')).toContainText('Claude · claude-opus-5-5');
  await expect(agentBar(page)).not.toHaveClass(/locked/);
  // Remove it again so the no-AI state is restored.
  await page.locator('#aiStatusBtn').click();
  await page.getByRole('button', { name: 'Remove key' }).click();
  await expect(page.locator('#aiStatusBtn')).toContainText('AI not set up');
});
