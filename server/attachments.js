// Pictures pasted or dropped into a note: saved as plain files in an "attachments" folder inside the notes folder,
// so they sync with the notes and show up in any Markdown app. Notes link to them with ordinary relative ![](paths).
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { VaultError } from './vault.js';
import { relativeUrl } from './markdown.js';

export const ATTACH_DIR = 'attachments';
export const MAX_ATTACHMENT = 40 * 1024 * 1024;
export const IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg'];
const MIME_EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/avif': '.avif', 'image/svg+xml': '.svg' };

/** What the bytes say they are (the file name or MIME type can lie, e.g. a screenshot called "image.png" that is a JPEG). */
export function sniffImage(buf) {
  if (buf.length >= 8 && buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG') return '.png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.toString('latin1', 0, 6))) return '.gif';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return '.webp';
  if (buf.length >= 12 && buf.toString('latin1', 4, 8) === 'ftyp' && /^avi[fs]/.test(buf.toString('latin1', 8, 12))) return '.avif';
  const head = buf.toString('utf8', 0, 512).trimStart();
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)?(<!doctype svg[^>]*>\s*)?<svg[\s>]/i.test(head)) return '.svg';
  return null;
}

/** A readable, link-safe file stem: no spaces or punctuation that would need escaping in Markdown. */
export function safeStem(name) {
  const stem = path.basename(String(name || ''), path.extname(String(name || '')));
  return stem.normalize('NFC').replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/-{2,}/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 60);
}

const GENERIC = /^(image|img|screenshot|pasted[-_ ]?image|clipboard|untitled|blob|download)(\W*\d*)?$/i;
const pad = (n) => String(n).padStart(2, '0');

/** "image-2026-12-18-234512-a3f9": a screenshot or other unnamed picture gets the time it was added, plus a few random characters. */
export function pastedStem(date = new Date()) {
  const d = date;
  return `image-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${crypto.randomBytes(2).toString('hex')}`;
}

async function exists(p) { try { await fs.access(p); return true; } catch { return false; } }

/**
 * Save an image into <notes folder>/attachments and return where it went.
 * - A name that is already taken by the same bytes is reused (no duplicates); by different bytes gets "-2", "-3"…
 * - Written beside the final name and renamed in, so a sync client never sees half a picture.
 */
export async function saveAttachment(vault, { data, name = '', mime = '', notePath = '', now = new Date() } = {}) {
  if (!Buffer.isBuffer(data) || !data.length) throw new VaultError('That image is empty');
  if (data.length > MAX_ATTACHMENT) throw new VaultError('That image is larger than 40 MB', 413);
  const ext = sniffImage(data);
  if (!ext) throw new VaultError('Phyllon can show PNG, JPEG, GIF, WebP, AVIF and SVG pictures. This file is a different kind.', 415);
  let stem = safeStem(name);
  if (!stem || GENERIC.test(stem)) stem = pastedStem(now);
  const dir = path.join(vault.root, ATTACH_DIR);
  await fs.mkdir(dir, { recursive: true });
  let file;
  let reused = false;
  for (let i = 1; ; i++) {
    file = `${stem}${i === 1 ? '' : `-${i}`}${ext}`;
    const full = path.join(dir, file);
    if (!(await exists(full))) break;
    if ((await fs.readFile(full).catch(() => null))?.equals(data)) { reused = true; break; }
  }
  const full = path.join(dir, file);
  if (!reused) {
    const tmp = path.join(dir, `.${file}.${process.pid}.phyllon-tmp`);
    try {
      await fs.writeFile(tmp, data);
      await fs.rename(tmp, full);
    } catch (e) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw e;
    }
  }
  const rel = `${ATTACH_DIR}/${file}`;
  const folder = notePath.includes('/') ? notePath.slice(0, notePath.lastIndexOf('/')) : '';
  const url = relativeUrl(folder, rel);
  const alt = GENERIC.test(safeStem(name)) || !safeStem(name) ? 'image' : safeStem(name).replace(/[-_]+/g, ' ');
  return { path: rel, name: file, size: data.length, reused, url, alt, markdown: `![${alt}](${url})` };
}

/** Which attachments are not used by any note? (For information only: nothing is ever deleted automatically.) */
export async function unusedAttachments(vault, localImages) {
  const used = new Set();
  for (const n of await vault.scan()) for (const p of localImages(n.content, n.folder)) used.add(p);
  let names = [];
  try { names = await fs.readdir(path.join(vault.root, ATTACH_DIR)); } catch {}
  return names.filter((n) => !n.startsWith('.') && IMAGE_EXT.includes(path.extname(n).toLowerCase()) && !used.has(`${ATTACH_DIR}/${n}`)).sort();
}
