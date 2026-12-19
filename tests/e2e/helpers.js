import { expect } from '@playwright/test';

let n = 0;
export const uid = (p = 'Note') => `${p} ${Date.now().toString(36)}${++n}`;

export async function makeNote(page, title, content) {
  const res = await page.request.post('/api/note', { data: { title, content } });
  expect(res.ok()).toBeTruthy();
  return (await res.json()).path;
}

export async function open(page, path = '') {
  await page.goto(path ? `/#/note/${encodeURIComponent(path)}` : '/');
  await expect(page.locator('body')).toHaveAttribute('data-ready', '1');
}

export async function readNote(page, path) {
  const res = await page.request.get(`/api/note?path=${encodeURIComponent(path)}`);
  return res.json();
}

export const agentBar = (page) => page.locator('#agentBar');

/** The text of the open note in the editor (Markdown source). */
export const editorText = (page) => page.evaluate(() => window.phyllonEditor.value);
export const cm = (page) => page.locator('#editor .cm-content');
export async function grantConsent(page) {
  const res = await page.request.post('/api/ai/consent', { data: { granted: true } });
  expect(res.ok()).toBeTruthy();
}
