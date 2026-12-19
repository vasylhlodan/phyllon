import { test, expect } from '@playwright/test';
import { uid, makeNote, open, readNote, agentBar, grantConsent } from './helpers.js';

test.beforeEach(async ({ page }) => { await grantConsent(page); });

// Backed by a fake `claude` binary (tests/fixtures/fake-claude.mjs): same CLI protocol, no network.
test('Claude Code backend: status, parallel agents with live activity, review and accept', async ({ page }) => {
  await open(page);
  await expect(page.locator('#aiStatusBtn')).toContainText('Claude Code · sonnet');
  await expect(agentBar(page)).not.toHaveClass(/locked/);

  const a = await makeNote(page, uid('Alpha'), 'alpha first line.');
  const b = await makeNote(page, uid('Beta'), 'beta first line.');
  await open(page, a);
  await agentBar(page).locator('[data-action=summarize]').click();
  // Review opens when ready, but start a second agent on another note first (parallel runs).
  const res = await page.request.post('/api/agents/runs', { data: { action: 'rewrite', path: b } });
  expect(res.ok()).toBeTruthy();

  await page.getByRole('tab', { name: /Activity/ }).click();
  await page.getByRole('button', { name: 'All notes' }).click();
  await expect(page.locator('#panelAgents .run')).toHaveCount(2);
  await expect(page.locator('#panelAgents h3')).toContainText('2 running');
  await expect(page.locator('#panelAgents .live-line').first()).toBeVisible();
  // Expand the activity log of a running agent: streamed tool use shows up.
  await page.locator('#panelAgents button[data-log]').first().click();
  await expect(page.locator('#panelAgents .ev-log').first()).toContainText('Reading');

  // Summary run finishes -> review opens, nothing written yet.
  await expect(page.locator('#reviewView')).toBeVisible();
  expect((await readNote(page, a)).content).toBe('alpha first line.');
  await page.getByRole('button', { name: /Accept/ }).first().click();
  await expect.poll(async () => (await readNote(page, a)).content).toContain('fake summary');
});

test('stopping an agent', async ({ page }) => {
  await open(page);
  const p = await makeNote(page, uid('Stoppable'), 'text here FAKE_SLOW');
  await open(page, p);
  await page.request.post('/api/agents/runs', { data: { action: 'rewrite', path: p } });
  await page.getByRole('tab', { name: /Activity/ }).click();
  await expect(page.locator('#panelAgents .live-line')).toContainText('Looking at the note');
  await page.getByRole('button', { name: 'Stop' }).first().click();
  await expect(page.locator('#panelAgents .pill.cancelled').first()).toBeVisible();
  expect((await readNote(page, p)).content).toBe('text here FAKE_SLOW');
});
