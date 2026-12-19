import { test, expect } from '@playwright/test';
import { uid, makeNote, open, readNote, agentBar, editorText, cm } from './helpers.js';

test('write a note with a [[link]] from autocomplete; backlinks and disk update', async ({ page }) => {
  const target = uid('Target');
  const tPath = await makeNote(page, target, 'I am the target.');
  await open(page);
  await page.getByRole('button', { name: '＋ New note' }).click();
  await expect(page.locator('#titleInput')).toHaveValue(/^Untitled/);
  await expect(page.locator('#titleInput')).toBeFocused();
  const title = uid('Fresh');
  await page.locator('#titleInput').fill(title);
  await page.locator('#titleInput').press('Enter');
  await expect(cm(page)).toBeFocused();
  await page.keyboard.type(`Hello, this links to [[${target.slice(0, 8)}`);
  await expect(page.locator('#autocomplete')).toBeVisible();
  await page.locator('#autocomplete .ac-item', { hasText: target }).click();
  await page.keyboard.type(' and has a #e2e/tag.');
  await expect(page.locator('#saveState')).toHaveText('Saved');
  await expect(page.locator('.note-item .t', { hasText: title })).toBeVisible();

  const saved = await readNote(page, `${title}.md`);
  expect(saved.content).toBe(`Hello, this links to [[${target}]] and has a #e2e/tag.`);
  expect(saved.tags).toEqual(['e2e/tag']);

  // The link shows in "Links from this note", and the target lists us as a backlink.
  await expect(page.locator('#panelLinks')).toContainText(target);
  await page.locator('#panelLinks .link-card', { hasText: target }).click();
  await expect(page.locator('#titleInput')).toHaveValue(target);
  await expect(page.locator('#panelLinks')).toContainText('Backlinks · 1');
  await expect(page.locator('#panelLinks .link-card', { hasText: title })).toBeVisible();
  expect((await readNote(page, tPath)).backlinks[0].path).toBe(`${title}.md`);

  // Survives a reload.
  await page.reload();
  await expect(page.locator('#titleInput')).toHaveValue(target);
});

test('links, tags and checkboxes work with a plain click in the one live editor', async ({ page }) => {
  const other = uid('Linked');
  await makeNote(page, other, 'other');
  const p = await makeNote(page, uid('Reader'), `## Heading\n\nGo to [[${other}]] or [[Nowhere ${Date.now()}]] #reading\n\n- [ ] first task\n- [ ] second task\n\n<script>alert(1)</script>`);
  await open(page, p);
  // There is no Write/Read switch any more, and ⌘E does nothing.
  await expect(page.locator('#modeRead, #modeEdit, #preview')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+e');
  await expect(cm(page).locator('.cm-wikilink', { hasText: other })).not.toHaveClass(/missing/);
  await expect(cm(page).locator('.cm-wikilink-missing')).toHaveCount(1);
  await expect(cm(page)).toContainText('<script>alert(1)</script>'); // shown as text, not run
  await cm(page).locator('.cm-checkbox').nth(1).click();
  await expect.poll(async () => (await readNote(page, p)).content).toContain('- [x] second task');
  await cm(page).locator('.cm-tag', { hasText: '#reading' }).click();
  await expect(page.locator('#filterChip')).toContainText('#reading');
  await expect(page.locator('.note-item')).toHaveCount(1);
  await page.locator('#filterChip [data-clear]').click();
  await cm(page).locator('.cm-wikilink', { hasText: other }).click();
  await expect(page.locator('#titleInput')).toHaveValue(other);
});

test('⌘K searches notes and creates a note', async ({ page }) => {
  const word = `zebra${Date.now().toString(36)}`;
  await makeNote(page, uid('Searchable'), `Contains the word ${word} somewhere.`);
  await open(page);
  await page.keyboard.press('ControlOrMeta+k');
  await page.locator('#paletteInput').fill(word);
  await expect(page.locator('.pal-item').first()).toContainText('Searchable');
  await page.keyboard.press('Enter');
  await expect(page.locator('#titleInput')).toHaveValue(/Searchable/);

  const name = uid('From palette');
  await page.keyboard.press('ControlOrMeta+k');
  await page.locator('#paletteInput').fill(name);
  await page.locator('.pal-item', { hasText: `Create note “${name}”` }).click();
  await expect(page.locator('#titleInput')).toHaveValue(name);
});

test('agent proposes a diff; accept applies it to the note', async ({ page }) => {
  const p = await makeNote(page, uid('Summarize me'), 'The launch moves to May. Marketing needs a week.');
  await open(page, p);
  await agentBar(page).locator('[data-action=summarize]').click();
  await expect(page.locator('#panelAgents .pill.running')).toBeVisible();
  const review = page.locator('#reviewView');
  await expect(review.locator('.change')).toHaveCount(1);
  await expect(review.locator('.diff .add').first()).toContainText('Summary:');
  // Nothing written yet.
  expect((await readNote(page, p)).content).not.toContain('Summary');
  await review.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(review.locator('.pill.applied').first()).toBeVisible();
  await review.getByRole('button', { name: '← Back to note' }).click();
  await expect.poll(() => editorText(page)).toMatch(/^> \*\*Summary:\*\* The launch moves to May\./);
  expect((await readNote(page, p)).content).toContain('Summary');
});

test('rejecting a proposal leaves the note untouched', async ({ page }) => {
  const p = await makeNote(page, uid('Keep me'), 'lowercase sentence without period');
  await open(page, p);
  await agentBar(page).locator('[data-action=rewrite]').click();
  const review = page.locator('#reviewView');
  await expect(review.locator('.diff .add')).toContainText('Lowercase sentence without period.');
  await review.getByRole('button', { name: 'Reject all' }).click();
  await expect(page.locator('.toast')).toContainText('Nothing was written');
  expect((await readNote(page, p)).content).toBe('lowercase sentence without period');
});

test('tasks agent creates a new linked note', async ({ page }) => {
  const title = uid('Meeting');
  const p = await makeNote(page, title, '- need to send the deck\n- lunch was good\n- follow up with Ana');
  await open(page, p);
  await agentBar(page).locator('[data-action=tasks]').click();
  const review = page.locator('#reviewView');
  await expect(review.locator('.change')).toHaveCount(2);
  await expect(review.locator('.change').first()).toContainText('new note');
  await review.getByRole('button', { name: 'Accept all' }).click();
  await page.locator('.toast button', { hasText: 'Open' }).click();
  await expect(page.locator('#titleInput')).toHaveValue(`Tasks - ${title}`);
  await expect.poll(() => editorText(page)).toMatch(/- \[ \] need to send the deck\n- \[ \] follow up with Ana/);
  await page.getByRole('tab', { name: 'Links' }).click();
  await expect(page.locator('#panelLinks')).toContainText(title);
});

test('ask an agent from the command palette with ⌘↵', async ({ page }) => {
  const p = await makeNote(page, uid('Ask'), 'Body.');
  await open(page, p);
  await page.keyboard.press('ControlOrMeta+k');
  await page.locator('#paletteInput').fill('add a friendly sign-off');
  await expect(page.locator('.pal-item.agent', { hasText: 'Ask Claude:' })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.locator('#reviewView .diff')).toContainText('Agent note: add a friendly sign-off');
  await expect(page.locator('#reviewView')).toContainText('“add a friendly sign-off”');
});

test('editing during review produces a conflict that can be forced', async ({ page }) => {
  const p = await makeNote(page, uid('Conflict'), 'original text');
  await open(page, p);
  await agentBar(page).locator('[data-action=rewrite]').click();
  await expect(page.locator('#reviewView .change')).toHaveCount(1);
  await page.request.put('/api/note', { data: { path: p, content: 'someone else edited this' } });
  await page.locator('#reviewView').getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(page.locator('.conflict-note')).toBeVisible();
  expect((await readNote(page, p)).content).toBe('someone else edited this');
  await page.getByRole('button', { name: 'Apply anyway' }).click();
  await expect(page.locator('#reviewView .pill.applied').first()).toBeVisible();
  expect((await readNote(page, p)).content).toBe('Original text.\n');
});

test('per-note chat answers and proposes an edit for review', async ({ page }) => {
  const p = await makeNote(page, uid('Chatty'), 'Some content here.');
  await open(page, p);
  await page.getByRole('tab', { name: 'Chat' }).click();
  await page.locator('#chatInput').fill('What is this note about?');
  await page.keyboard.press('Enter');
  await expect(page.locator('.msg.assistant')).toContainText('Mock answer about');
  await page.locator('#chatInput').fill('append a line about deadlines');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('button', { name: 'Review proposed edit' }).click();
  await expect(page.locator('#reviewView .diff')).toContainText('- append a line about deadlines');
  await page.locator('#reviewView').getByRole('button', { name: 'Accept', exact: true }).click();
  await page.getByRole('button', { name: '← Back to note' }).click();
  await expect.poll(() => editorText(page)).toMatch(/- append a line about deadlines/);
  // The thread is saved per note.
  await page.reload();
  await page.getByRole('tab', { name: 'Chat' }).click();
  await expect(page.locator('.msg.user')).toHaveCount(2);
});

test('background agent suggests links and tags after editing', async ({ page }) => {
  const other = uid('Composting');
  await makeNote(page, other, 'c');
  const title = uid('Garden journal');
  const p = await makeNote(page, title, '');
  await open(page, p);
  await cm(page).click();
  await page.keyboard.type(`Today I worked on ${other} and planted beans in the north bed.`);
  const sug = page.locator('#suggestions');
  await expect(sug.locator('.sug-link')).toContainText(other, { timeout: 10_000 });
  await expect(sug.locator('.chip.agent', { hasText: '#garden' })).toBeVisible();
  await sug.getByRole('button', { name: 'Review all' }).click();
  const review = page.locator('#reviewView');
  await expect(review.locator('.diff')).toContainText(`- [[${other}]]`);
  await review.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect.poll(async () => (await readNote(page, p)).content).toContain('#garden');
});

test('unlinked mention can be turned into a link', async ({ page }) => {
  const title = uid('Project Atlas');
  const tp = await makeNote(page, title, 'the project');
  const lp = await makeNote(page, uid('Log'), `Discussed ${title} today.`);
  await open(page, tp);
  const card = page.locator('#panelLinks .link-card', { hasText: 'Log' });
  await card.getByRole('button', { name: 'Link' }).click();
  await page.locator('#reviewView').getByRole('button', { name: 'Accept', exact: true }).click();
  await expect.poll(async () => (await readNote(page, lp)).content).toContain(`[[${title}]]`);
  await page.getByRole('button', { name: '← Back to note' }).click();
  await expect(page.locator('#panelLinks')).toContainText('Backlinks · 1');
});

test('renaming a note updates links in other notes', async ({ page }) => {
  const oldT = uid('Old title');
  const op = await makeNote(page, oldT, 'x');
  const lp = await makeNote(page, uid('Linker'), `see [[${oldT}]]`);
  await open(page, op);
  const newT = uid('New title');
  await page.locator('#titleInput').fill(newT);
  await page.locator('#titleInput').press('Enter');
  await expect(page.locator('.toast')).toContainText('Updated links in 1 note');
  expect((await readNote(page, lp)).content).toBe(`see [[${newT}]]`);
});

test('theme toggle switches to dark and persists', async ({ page }) => {
  await open(page);
  const html = page.locator('html');
  for (let i = 0; i < 3 && (await html.getAttribute('data-theme')) !== 'dark'; i++) await page.locator('#themeBtn').click();
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  await expect(html).toHaveAttribute('data-theme', 'dark');
});
