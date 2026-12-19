import { test, expect } from '@playwright/test';
import { open, agentBar } from './helpers.js';

test('claude installed but logged out: onboarding explains it, with the fixes', async ({ page }) => {
  await open(page);
  // First run: the setup screen opens by itself.
  const ob = page.locator('#onboarding');
  await expect(ob).toBeVisible();
  await expect(ob).toContainText('Use Claude in Phyllon');
  await expect(ob).toContainText('Claude Code is installed');
  await expect(ob).toContainText('9.9.9');
  await expect(ob).toContainText('Log in to Claude Code');
  await expect(ob.getByRole('button', { name: 'Choose config folder…' })).toBeVisible();
  await expect(ob.getByRole('button', { name: 'Allow & use Claude Code' })).toBeDisabled();
  await expect(ob.getByRole('button', { name: 'Check again' })).toBeEnabled();
  // Without a desktop shell the terminal step falls back to showing the command.
  await expect(ob).toContainText('auth login');
  await ob.getByRole('button', { name: 'Not now' }).click();
  await expect(ob).toBeHidden();

  // The status is always visible in the toolbar and in the sidebar, and leads back to the screen.
  await expect(page.locator('#aiStatusBtn')).toContainText('Claude Code: log in');
  await expect(agentBar(page)).toHaveClass(/locked/);
  await page.reload();
  await expect(page.locator('#onboarding')).toBeHidden(); // "Not now" is remembered
  await agentBar(page).locator('[data-action=rewrite]').click();
  await expect(page.locator('#onboarding')).toBeVisible();
});
