import { test, expect } from '@playwright/test';
import { open, agentBar, cm } from './helpers.js';

test('claude not installed: clear state, editor still works', async ({ page }) => {
  await open(page);
  const ob = page.locator('#onboarding');
  await expect(ob).toContainText('Claude Code is not installed');
  await expect(ob.getByRole('button', { name: 'Allow & use Claude Code' })).toBeDisabled();
  await ob.getByRole('button', { name: 'Not now' }).click();
  await expect(page.locator('#aiStatusBtn')).toContainText('Claude Code not found');
  await expect(agentBar(page)).toHaveClass(/locked/);
  await page.locator('#aiStatusBtn').click();
  await expect(ob).toBeVisible();
  // The API key fallback is one click away.
  await ob.getByRole('link', { name: 'Use an API key instead' }).click();
  await expect(page.locator('#setKey')).toBeVisible();
  await expect(page.locator('input[name=prov][value=api]')).toBeChecked();
  await page.getByRole('button', { name: 'Close' }).click();
  // And writing is unaffected.
  await page.getByRole('button', { name: '＋ New note' }).first().click();
  await cm(page).click();
  await page.keyboard.type('still works');
  await expect(page.locator('#saveState')).toHaveText('Saved');
});
