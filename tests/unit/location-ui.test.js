import test from 'node:test';
import assert from 'node:assert/strict';
import { pickerHtml, confirmHtml, progressHtml, choices } from '../../public/location.js';
import { headingsOf } from '../../public/headings.js';

const loc = (o = {}) => ({
  root: '/Users/me/Documents/Phyllon', service: 'mac', notes: 12,
  cloud: [
    { id: 'google-drive:a@b.c', service: 'google-drive', label: 'Google Drive', account: 'a@b.c', parent: '/Users/me/Library/CloudStorage/GoogleDrive-a@b.c/My Drive', dir: '/Users/me/Library/CloudStorage/GoogleDrive-a@b.c/My Drive/Phyllon' },
    { id: 'icloud', service: 'icloud', label: 'iCloud Drive', account: '', parent: '/i', dir: '/i/Phyllon' },
  ],
  ...o,
});
const text = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('the picker offers service names and no paths', () => {
  const h = pickerHtml(loc(), { first: true, native: true, macDir: '/Users/me/Documents/Phyllon' });
  const t = text(h);
  for (const s of ['Where should Phyllon keep your notes?', 'This Mac', 'iCloud Drive', 'Google Drive', 'Another folder', 'What does “syncing” mean?']) assert.ok(t.includes(s), s);
  assert.ok(!/\/Users|CloudStorage|~\//.test(t), 'no raw paths by default');
  assert.match(h, /data-loc="keep"/);
});

test('paths appear only when asked for', () => {
  const t = text(pickerHtml(loc(), { native: true, showPath: true }));
  assert.match(t, /~\/Documents\/Phyllon/);
});

test('the current place is marked, and cloud cards come from what was detected', () => {
  const l = loc({ root: '/Users/me/Library/CloudStorage/GoogleDrive-a@b.c/My Drive/Phyllon', service: 'google-drive' });
  const c = choices(l, '/Users/me/Documents/Phyllon');
  assert.deepEqual(c.map((x) => [x.service, x.current]), [['mac', false], ['google-drive', true], ['icloud', false], ['other', false]]);
  assert.match(text(pickerHtml(l, { native: true })), /saved on Google Drive/);
  assert.deepEqual(choices(loc({ cloud: [] }), '/m').map((x) => x.service), ['mac', 'other']);
});

test('the browser build says the folder is fixed and disables the cards', () => {
  const h = pickerHtml(loc(), { native: false });
  assert.match(h, /runs in a browser/);
  assert.match(h, /loc-card[^>]*disabled/);
});

test('switching asks in plain words what happens to current notes', () => {
  const empty = confirmHtml({ label: 'Google Drive', dir: '/x', mineNotes: 12, inspect: { notes: 0 } });
  assert.match(text(empty), /That place is empty/);
  assert.match(text(empty), /Copy my 12 notes there/);
  assert.match(text(empty), /Move my 12 notes there/);
  assert.match(empty, /value="copy" checked/);
  const full = confirmHtml({ label: 'iCloud Drive', dir: '/x', mineNotes: 12, inspect: { notes: 5 } });
  assert.match(text(full), /already has 5 notes/);
  assert.match(full, /value="open" checked/);
  assert.match(text(full), /Nothing is overwritten/);
  assert.ok(!/\/x/.test(full), 'path hidden');
});

test('progress shows a bar', () => {
  assert.match(progressHtml({ done: 3, total: 6 }, { mode: 'move' }), /Moving[\s\S]*3 of 6[\s\S]*aria-valuenow="50"/);
});

test('headings for the scrollbar ticks skip code and keep order', () => {
  const hs = headingsOf('# One\n\ntext\n\n```\n# not a heading\n```\n\n## Two **bold**\n###### Six\n#hashtag');
  assert.deepEqual(hs.map((h) => [h.level, h.text]), [[1, 'One'], [2, 'Two bold'], [6, 'Six']]);
});
