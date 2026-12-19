import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Vault } from '../../server/vault.js';
import { saveAttachment, sniffImage, safeStem, unusedAttachments } from '../../server/attachments.js';
import { relativeUrl, rewriteImageLinks, localImages, resolveAgainst } from '../../server/markdown.js';
import { createApp } from '../../server/app.js';
import { tmpDir } from './helpers.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"></svg>');

async function vaultOf(files = {}) {
  const v = new Vault(await tmpDir());
  for (const [p, c] of Object.entries(files)) await v.write(p, c);
  return v;
}

test('sniffImage trusts the bytes, not the name', () => {
  assert.equal(sniffImage(PNG), '.png');
  assert.equal(sniffImage(JPG), '.jpg');
  assert.equal(sniffImage(SVG), '.svg');
  assert.equal(sniffImage(Buffer.from('hello world, not a picture')), null);
});

test('safeStem keeps names link-safe', () => {
  assert.equal(safeStem('Screen Shot 2026-12-18 at 10.30.png'), 'Screen-Shot-2026-12-18-at-10.30');
  assert.equal(safeStem('../../etc/passwd.png'), 'passwd');
  assert.equal(safeStem('Диаграмма (1).jpg'), 'Диаграмма-1');
});

test('a pasted screenshot is saved in attachments/ with a unique timestamped name and a ready link', async () => {
  const v = await vaultOf({ 'A.md': 'x' });
  const a = await saveAttachment(v, { data: PNG, name: 'image.png', mime: 'image/png', notePath: 'A.md', now: new Date(2026, 11, 18, 23, 45, 12) });
  assert.match(a.path, /^attachments\/image-2026-12-18-234512-[0-9a-f]{4}\.png$/);
  assert.equal(a.markdown, `![image](${a.path})`);
  assert.deepEqual(await fs.readFile(path.join(v.root, a.path)), PNG);
  const b = await saveAttachment(v, { data: PNG, mime: 'image/png', notePath: 'A.md' });
  assert.notEqual(a.path, b.path, 'two pastes never collide');
  assert.deepEqual((await fs.readdir(path.join(v.root, 'attachments'))).filter((f) => f.startsWith('.')), [], 'no temp files left behind');
});

test('a dropped file keeps its name; same bytes are reused, different bytes get -2', async () => {
  const v = await vaultOf();
  const a = await saveAttachment(v, { data: PNG, name: 'Floor plan.png', notePath: '' });
  assert.equal(a.path, 'attachments/Floor-plan.png');
  assert.equal(a.alt, 'Floor plan');
  const again = await saveAttachment(v, { data: PNG, name: 'Floor plan.png' });
  assert.equal(again.path, 'attachments/Floor-plan.png');
  assert.equal(again.reused, true);
  const other = await saveAttachment(v, { data: Buffer.concat([PNG, Buffer.from('x')]), name: 'Floor plan.png' });
  assert.equal(other.path, 'attachments/Floor-plan-2.png');
});

test('links are relative to the note, so they work from folders too', async () => {
  const v = await vaultOf();
  assert.equal((await saveAttachment(v, { data: JPG, name: 'a.jpg', notePath: 'Top.md' })).url, 'attachments/a.jpg');
  assert.equal((await saveAttachment(v, { data: JPG, name: 'a.jpg', notePath: 'Work/Plan.md' })).url, '../attachments/a.jpg');
  assert.equal((await saveAttachment(v, { data: JPG, name: 'a.jpg', notePath: 'Work/Deep/Plan.md' })).url, '../../attachments/a.jpg');
  assert.equal(relativeUrl('Work', 'attachments/my pic.png'), '../attachments/my%20pic.png');
});

test('not-an-image and oversized files are refused with a plain message', async () => {
  const v = await vaultOf();
  await assert.rejects(saveAttachment(v, { data: Buffer.from('MZ not an image'), name: 'x.png', mime: 'image/png' }), /PNG, JPEG, GIF/);
  await assert.rejects(saveAttachment(v, { data: Buffer.alloc(0), name: 'x.png' }), /empty/);
  await assert.rejects(saveAttachment(v, { data: Buffer.from('%PDF-1.4'), name: 'doc.pdf' }), /different kind/);
});

test('the attachments folder is not listed as a folder of notes', async () => {
  const v = await vaultOf({ 'A.md': 'x', 'Work/B.md': 'y' });
  await saveAttachment(v, { data: PNG, name: 'a.png' });
  assert.deepEqual(await v.folders(), ['Work']);
  assert.deepEqual((await v.list()).map((n) => n.path).sort(), ['A.md', 'Work/B.md']);
});

test('moving a note rewrites its relative image links; moving a folder keeps links to pictures inside it', async () => {
  const v = await vaultOf({ 'Work/B.md': 'x' });
  await v.write('Top.md', '![a](attachments/a.png)\n\n![b](pics/b.png)\n\n```\n![code](attachments/a.png)\n```');
  await fs.mkdir(path.join(v.root, 'pics'));
  await v.createFolder({ name: 'Archive' });
  const r = await v.move('Top.md', 'Archive');
  const moved = (await v.read('Archive/Top.md')).content;
  assert.match(moved, /!\[a\]\(\.\.\/attachments\/a\.png\)/);
  assert.match(moved, /!\[b\]\(\.\.\/pics\/b\.png\)/);
  assert.match(moved, /```\n!\[code\]\(attachments\/a\.png\)\n```/, 'code is left alone');
  assert.deepEqual(r.updated, ['Archive/Top.md']);
  // Back out again: the links return to what they were.
  await v.move('Archive/Top.md', '');
  assert.match((await v.read('Top.md')).content, /^!\[a\]\(attachments\/a\.png\)/);
  // A folder with its own pictures inside it: nothing needs to change when the whole folder is renamed.
  await v.write('Work/Pics/C.md', '![c](img/c.png) ![d](../../attachments/d.png)');
  await v.renameFolder('Work', 'Projects');
  assert.equal((await v.read('Projects/Pics/C.md')).content, '![c](img/c.png) ![d](../../attachments/d.png)');
  // Moving that folder one level deeper adds a "../" to links that leave it, and none to links that stay inside.
  await v.move('Projects', 'Archive');
  assert.equal((await v.read('Archive/Projects/Pics/C.md')).content, '![c](img/c.png) ![d](../../../attachments/d.png)');
});

test('renaming a note and deleting a note never touch the pictures', async () => {
  const v = await vaultOf();
  const a = await saveAttachment(v, { data: PNG, name: 'keep.png', notePath: 'N.md' });
  await v.write('N.md', `![x](${a.url})`);
  await v.rename('N.md', 'Renamed');
  assert.equal((await v.read('Renamed.md')).content, `![x](${a.url})`);
  await v.trash('Renamed.md');
  assert.ok((await fs.stat(path.join(v.root, a.path))).isFile(), 'the picture is still there after the note went to the Trash');
  assert.deepEqual(await unusedAttachments(v, localImages), ['keep.png'], 'and it is reported as unused, never deleted');
});

test('localImages and resolveAgainst', () => {
  assert.deepEqual(localImages('![a](../attachments/a.png) ![w](https://x/y.png) ![r](/attachments/r.png)', 'Work'), ['attachments/a.png', 'attachments/r.png']);
  assert.equal(resolveAgainst('a', '../../x.png'), null);
  assert.equal(rewriteImageLinks('![a|300](x/a.png "t")', { fromFolder: '', toFolder: 'd' }).text, '![a|300](../x/a.png "t")');
});

test('POST /api/attachment saves raw bytes and returns the Markdown to insert', async () => {
  const dir = await tmpDir();
  const { server } = await createApp({ vaultDir: path.join(dir, 'v'), configDir: path.join(dir, 'c'), ai: 'off', seed: false });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const res = await fetch(`${base}/api/attachment?note=${encodeURIComponent('Work/N.md')}&name=${encodeURIComponent('My shot.png')}`, { method: 'POST', body: PNG, headers: { 'content-type': 'image/png' } });
    const j = await res.json();
    assert.equal(res.status, 200);
    assert.equal(j.markdown, '![My shot](../attachments/My-shot.png)');
    const img = await fetch(`${base}/vault-file/attachments/My-shot.png`);
    assert.equal(img.status, 200);
    assert.equal(img.headers.get('content-type'), 'image/png');
    const bad = await fetch(`${base}/api/attachment?name=x.png`, { method: 'POST', body: Buffer.from('nope') });
    assert.equal(bad.status, 415);
  } finally { server.close(); }
});
