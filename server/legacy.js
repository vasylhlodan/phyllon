// Carry over data from the app's earlier name (Quire) so nobody loses chats, agent history, settings or pins.
// Everything here only COPIES (never deletes) and never overwrites anything that already exists under the new name.
import fs from 'node:fs';
import path from 'node:path';

const OLD = 'quire';

/** ~/.config/quire -> ~/.config/phyllon (settings, chats, agent runs, history). */
export function migrateConfigDir(newDir) {
  try {
    const old = path.join(path.dirname(newDir), OLD);
    if (path.basename(newDir) !== 'phyllon' || fs.existsSync(newDir) || !fs.existsSync(old)) return false;
    fs.cpSync(old, newDir, { recursive: true, errorOnExist: false, force: false });
    return true;
  } catch { return false; }
}

/** Electron: <Application Support>/Quire/{quire-app.json, settings/} -> <Application Support>/Phyllon/{phyllon-app.json, settings/}. */
export function migrateAppData(userData) {
  try {
    const old = path.join(path.dirname(userData), 'Quire');
    const file = path.join(userData, 'phyllon-app.json');
    if (fs.existsSync(file) || !fs.existsSync(path.join(old, 'quire-app.json'))) return false;
    fs.mkdirSync(userData, { recursive: true });
    fs.copyFileSync(path.join(old, 'quire-app.json'), file);
    const settings = path.join(old, 'settings');
    if (fs.existsSync(settings) && !fs.existsSync(path.join(userData, 'settings'))) {
      fs.cpSync(settings, path.join(userData, 'settings'), { recursive: true, errorOnExist: false, force: false });
    }
    return true;
  } catch { return false; }
}

/** quire-pins.json (in the notes folder) -> phyllon-pins.json. The old file is left alone. */
export function migratePinsFile(root, newName) {
  try {
    const to = path.join(root, newName);
    const from = path.join(root, `${OLD}-pins.json`);
    if (fs.existsSync(to) || !fs.existsSync(from)) return false;
    fs.copyFileSync(from, to);
    return true;
  } catch { return false; }
}
