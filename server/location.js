// Where the notes live: detecting cloud folders (Google Drive, iCloud Drive, Dropbox, OneDrive),
// plain-language names for a folder, copying notes to a new place safely, and where app state goes.
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export const FOLDER_NAME = 'Phyllon';

/** Files that sync tools and the OS litter around: never notes, never copied, never trigger a refresh. */
export function isIgnorable(name) {
  const n = String(name || '');
  return (
    n === '.DS_Store' || n === 'Icon\r' || n === 'Icon?' || n === 'desktop.ini' || n === 'Thumbs.db' ||
    n.startsWith('.') || // hidden files (also .~lock, .tmp.drivedownload, .icloud placeholders, our own temp files)
    n.startsWith('~$') || n.startsWith('~') && n.endsWith('.tmp') ||
    n.endsWith('.tmp') || n.endsWith('.temp') || n.endsWith('.crdownload') || n.endsWith('.partial') || n.endsWith('~') ||
    /\.icloud$/i.test(n)
  );
}

export const SERVICES = {
  'google-drive': { label: 'Google Drive', blurb: 'Syncs with the Google Drive app on this Mac' },
  icloud: { label: 'iCloud Drive', blurb: 'Syncs across your Apple devices' },
  dropbox: { label: 'Dropbox', blurb: 'Syncs with the Dropbox app' },
  onedrive: { label: 'OneDrive', blurb: 'Syncs with the OneDrive app' },
  mac: { label: 'This Mac', blurb: 'Stays on this computer only' },
  other: { label: 'A folder', blurb: 'Any folder you choose' },
};

const exists = async (p) => { try { await fs.stat(p); return true; } catch (e) { return e.code === 'EPERM' || e.code === 'EACCES'; } };
const isDirSync = (p) => { try { return fsSync.statSync(p).isDirectory(); } catch { return false; } };

/** Cloud folders found on this computer. Each has a `parent` (the service's own folder) and a `dir` (…/Phyllon). */
export async function detectCloudFolders({ home = os.homedir() } = {}) {
  const out = [];
  const cs = path.join(home, 'Library', 'CloudStorage');
  let names = [];
  try { names = await fs.readdir(cs); } catch {}
  for (const n of names.sort()) {
    const base = path.join(cs, n);
    if (/^GoogleDrive/i.test(n)) {
      const account = n.replace(/^GoogleDrive-?/i, '');
      let sub = [];
      try { sub = await fs.readdir(base); } catch {}
      const my = sub.find((s) => s === 'My Drive' || s === 'Mein Drive' || s === 'Mon Drive' || s === 'Mi unidad') || 'My Drive';
      const parent = path.join(base, my);
      if (await exists(parent)) out.push({ id: `google-drive:${account}`, service: 'google-drive', account, parent, dir: path.join(parent, FOLDER_NAME) });
    } else if (/^Dropbox/i.test(n)) {
      out.push({ id: `dropbox:${n}`, service: 'dropbox', account: n.replace(/^Dropbox-?/i, ''), parent: base, dir: path.join(base, FOLDER_NAME) });
    } else if (/^OneDrive/i.test(n)) {
      out.push({ id: `onedrive:${n}`, service: 'onedrive', account: n.replace(/^OneDrive-?/i, ''), parent: base, dir: path.join(base, FOLDER_NAME) });
    }
  }
  const dropbox = path.join(home, 'Dropbox');
  if (!out.some((o) => o.service === 'dropbox') && isDirSync(dropbox)) out.push({ id: 'dropbox:~', service: 'dropbox', account: '', parent: dropbox, dir: path.join(dropbox, FOLDER_NAME) });
  const icloud = path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
  if (await exists(icloud)) out.push({ id: 'icloud', service: 'icloud', account: '', parent: icloud, dir: path.join(icloud, FOLDER_NAME) });
  for (const o of out) o.label = SERVICES[o.service].label;
  return out;
}

/** The service a folder belongs to, from where it sits. Pure: only looks at the path. */
export function describeLocation(dir, { home = os.homedir() } = {}) {
  const d = path.resolve(dir || '');
  const rel = (parent) => path.relative(parent, d).split(path.sep).filter(Boolean);
  const inside = (parent) => d === parent || d.startsWith(parent + path.sep);
  const cs = path.join(home, 'Library', 'CloudStorage');
  let service = 'other';
  let sub = [];
  if (inside(cs)) {
    const [first, ...rest] = rel(cs);
    if (/^GoogleDrive/i.test(first || '')) { service = 'google-drive'; sub = rest[0] && /^(My Drive|Mein Drive|Mon Drive|Mi unidad)$/.test(rest[0]) ? rest.slice(1) : rest; }
    else if (/^Dropbox/i.test(first || '')) { service = 'dropbox'; sub = rest; }
    else if (/^OneDrive/i.test(first || '')) { service = 'onedrive'; sub = rest; }
  }
  const icloud = path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
  if (inside(icloud)) { service = 'icloud'; sub = rel(icloud); }
  const dropbox = path.join(home, 'Dropbox');
  if (service === 'other' && inside(dropbox)) { service = 'dropbox'; sub = rel(dropbox); }
  if (service === 'other' && (inside(path.join(home, 'Documents')) || inside(path.join(home, 'Desktop')) || inside(home))) service = 'mac';
  const cloud = !['mac', 'other'].includes(service);
  const name = (cloud ? sub.join(' / ') : path.basename(d)) || path.basename(d);
  const s = SERVICES[service];
  return { service, cloud, label: s.label, name, short: service === 'other' ? name : `${s.label} · ${name}` };
}

/** Count notes and files in a folder (no content reads), for the "switch location" question. */
export async function inspectFolder(dir) {
  const out = { exists: false, notes: 0, files: 0, bytes: 0, empty: true };
  const walk = async (d) => {
    let entries;
    try { entries = await fs.readdir(d, { withFileTypes: true }); } catch { return; }
    out.exists = true;
    for (const e of entries) {
      if (isIgnorable(e.name)) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) { out.empty = false; await walk(full); }
      else if (e.isFile()) {
        out.empty = false; out.files++;
        if (e.name.toLowerCase().endsWith('.md')) out.notes++;
        try { out.bytes += (await fs.stat(full)).size; } catch {}
      }
    }
  };
  await walk(dir);
  return out;
}

/** The hidden per-notes-folder state (chats, agent runs) lives in app data, not in the notes folder, so it never syncs between devices. */
export function stateDirFor(configDir, root) {
  let real = path.resolve(root);
  try { real = fsSync.realpathSync(real); } catch {}
  const id = crypto.createHash('sha1').update(real).digest('hex').slice(0, 12);
  return path.join(configDir || path.join(os.homedir(), '.config', 'phyllon'), 'state', `${path.basename(real).replace(/[^\w.-]+/g, '_').slice(0, 24)}-${id}`);
}

/** Move state a previous version kept inside the notes folder (.quire/runs.json, chats/) into app data. */
export async function migrateLegacyState(root, stateDir) {
  const old = path.join(root, '.quire'); // the app's earlier name
  let moved = false;
  for (const name of ['runs.json', 'chats']) {
    const from = path.join(old, name);
    if (!(await exists(from))) continue;
    const to = path.join(stateDir, name);
    if (await exists(to)) continue;
    try {
      await fs.mkdir(stateDir, { recursive: true });
      await fs.cp(from, to, { recursive: true });
      await fs.rm(from, { recursive: true, force: true });
      moved = true;
    } catch {}
  }
  if (moved) await fs.rmdir(old).catch(() => {}); // only if it is now empty
  return moved;
}

async function sameFile(a, b) {
  try {
    const [sa, sb] = await Promise.all([fs.stat(a), fs.stat(b)]);
    if (sa.size !== sb.size) return false;
    const [ba, bb] = await Promise.all([fs.readFile(a), fs.readFile(b)]);
    return ba.equals(bb);
  } catch { return false; }
}

async function listTree(root) {
  const files = [];
  const dirs = [];
  const walk = async (d, rel) => {
    for (const e of await fs.readdir(d, { withFileTypes: true })) {
      if (isIgnorable(e.name) || e.name === 'node_modules') continue;
      const full = path.join(d, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { dirs.push(r); await walk(full, r); }
      else if (e.isFile()) files.push({ rel: r, size: (await fs.stat(full)).size });
    }
  };
  await walk(root, '');
  return { files, dirs };
}

/**
 * Copy (or move) every note and attachment from `src` into `dest` without ever losing or overwriting anything.
 * - Identical files already there are left alone. A different file at the same path is kept, and ours lands beside it
 *   as "Name (from this Mac).md".
 * - Every copy is read back and compared before it counts. With `move`, an original is only removed after its copy checked out.
 * - Folder structure and file names stay identical, so [[links]] and chats keep pointing at the same notes.
 * onProgress({ done, total, file, phase }) is called as it goes.
 */
export async function copyNotes(src, dest, { move = false, onProgress = () => {}, label = 'this Mac' } = {}) {
  src = path.resolve(src); dest = path.resolve(dest);
  if (src === dest) throw new Error('That is already where your notes are.');
  if (dest.startsWith(src + path.sep)) throw new Error('Choose a folder outside your current notes folder.');
  if (src.startsWith(dest + path.sep)) throw new Error('Choose a folder that does not contain your current notes folder.');
  const { files, dirs } = await listTree(src);
  await fs.mkdir(dest, { recursive: true });
  for (const d of dirs) await fs.mkdir(path.join(dest, d), { recursive: true });
  const result = { copied: 0, skipped: 0, renamed: [], failed: [], removed: 0, total: files.length };
  let done = 0;
  for (const f of files) {
    const from = path.join(src, f.rel);
    let to = path.join(dest, f.rel);
    onProgress({ done, total: files.length, file: f.rel, phase: 'copy' });
    try {
      let identical = false;
      if (await exists(to)) {
        identical = await sameFile(from, to);
        if (!identical) {
          const ext = path.extname(to);
          const stem = to.slice(0, to.length - ext.length);
          let n = 0, cand;
          do { cand = `${stem} (from ${label}${n ? ` ${n + 1}` : ''})${ext}`; n++; } while (await exists(cand));
          result.renamed.push({ from: f.rel, to: path.relative(dest, cand).split(path.sep).join('/') });
          to = cand;
        }
      }
      if (identical) result.skipped++;
      else {
        const tmp = path.join(path.dirname(to), `.${path.basename(to)}.phyllon-copy`);
        await fs.copyFile(from, tmp);
        if (!(await sameFile(from, tmp))) { await fs.rm(tmp, { force: true }); throw new Error('The copy did not match the original'); }
        const st = await fs.stat(from);
        await fs.utimes(tmp, st.atime, st.mtime).catch(() => {});
        await fs.rename(tmp, to);
        result.copied++;
      }
      if (move) { // verified above (identical, or just read back): the original can go
        await fs.rm(from, { force: true });
        result.removed++;
      }
    } catch (e) {
      result.failed.push({ file: f.rel, error: e.message });
    }
    done++;
  }
  if (move && !result.failed.length) {
    for (const d of dirs.sort((a, b) => b.length - a.length)) await fs.rmdir(path.join(src, d)).catch(() => {});
  }
  onProgress({ done, total: files.length, file: '', phase: 'done' });
  return result;
}

/** Copy the app state (chats, agent runs) kept for one notes folder to the state of another. */
export async function copyState(fromDir, toDir) {
  if (!(await exists(fromDir))) return false;
  await fs.mkdir(toDir, { recursive: true });
  await fs.cp(fromDir, toDir, { recursive: true, force: false, errorOnExist: false });
  return true;
}

/** Create the "Phyllon" folder inside a cloud folder (or return it if it exists). */
export async function ensureFolder(dir) {
  await fs.mkdir(dir, { recursive: true });
  return dir;
}
