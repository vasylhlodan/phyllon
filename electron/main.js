// Phyllon desktop app. The notes server runs inside this process on a local port and the window
// shows it, so the app and the browser version are the same code. Native: window, menu, dock icon,
// Cmd+N / Cmd+O, the notes location (this Mac, iCloud Drive, Google Drive, any folder) and recent locations.
import { app, BrowserWindow, Menu, dialog, shell, ipcMain, nativeImage } from 'electron';
import fsp from 'node:fs/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrateAppData } from '../server/legacy.js';
import { createApp } from '../server/app.js';
import { copyNotes, copyState, stateDirFor, ensureFolder } from '../server/location.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ICON = path.join(here, '..', 'build', 'icon.png');
const MAX_RECENT = 8;

app.setName('Phyllon');
if (process.env.PHYLLON_APP_USERDATA) app.setPath('userData', process.env.PHYLLON_APP_USERDATA);

if (!app.requestSingleInstanceLock() && !process.env.PHYLLON_APP_USERDATA) app.quit();

// ---------------------------------------------------------------- app config (recent vaults, window size)
const configFile = () => path.join(app.getPath('userData'), 'phyllon-app.json');
let config = { vault: null, recent: [], bounds: null, port: 0, locationChosen: undefined, flash: null };
function loadConfig() {
  try { config = { ...config, ...JSON.parse(fs.readFileSync(configFile(), 'utf8')) }; } catch {}
  // Someone who already had a folder open before this setting existed has made their choice.
  if (config.locationChosen === undefined) config.locationChosen = !!config.vault;
}
const settingsDir = () => path.join(app.getPath('userData'), 'settings');
function saveConfig() {
  try {
    fs.mkdirSync(path.dirname(configFile()), { recursive: true });
    fs.writeFileSync(configFile(), JSON.stringify(config, null, 2));
  } catch {}
}
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const defaultVault = () => {
  if (process.env.PHYLLON_APP_DEFAULT_DIR) return process.env.PHYLLON_APP_DEFAULT_DIR;
  const docs = app.getPath('documents');
  const fresh = path.join(docs, 'Phyllon');
  const old = path.join(docs, 'Quire'); // someone who used the earlier name keeps their notes where they are
  return !isDir(fresh) && isDir(old) ? old : fresh;
};

// ---------------------------------------------------------------- server + window
let current = null; // { dir, server, agents, url }
let win = null;

async function stopServer() {
  if (!current) return;
  const { server, agents } = current;
  current = null;
  for (const r of agents.list()) if (r.status === 'running' || r.status === 'queued') await agents.cancel(r.id).catch(() => {});
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve(server.address().port); });
  });
}

async function startVault(dir) {
  await stopServer();
  fs.mkdirSync(dir, { recursive: true });
  const { server, agents } = await createApp({
    vaultDir: dir,
    configDir: settingsDir(),
    // Delete = the macOS Trash (recoverable in Finder), never a permanent removal.
    trash: process.env.PHYLLON_APP_NO_TRASH ? undefined : async (full) => { await shell.trashItem(full); },
  });
  // Reuse the last port so the page's saved preferences (theme) survive restarts; fall back to any free one.
  let port;
  try { port = await listen(server, config.port || 0); } catch { port = await listen(server, 0); }
  await agents.provider?.check?.().catch(() => {});
  current = { dir, server, agents, url: `http://127.0.0.1:${port}/` };
  config.port = port;
  config.vault = dir;
  config.recent = [dir, ...config.recent.filter((d) => d !== dir)].slice(0, MAX_RECENT);
  saveConfig();
  app.addRecentDocument(dir);
  buildMenus();
  return current;
}

async function openVault(dir) {
  if (!isDir(dir)) {
    config.recent = config.recent.filter((d) => d !== dir);
    saveConfig();
    buildMenus();
    return dialog.showErrorBox('Folder not found', `${dir} is not a folder any more.`);
  }
  try {
    const { url } = await startVault(dir);
    if (!win || win.isDestroyed()) createWindow();
    else await win.loadURL(url);
    win.setTitle(`Phyllon — ${path.basename(dir)}`);
  } catch (e) {
    dialog.showErrorBox('Could not open your notes', e.message);
  }
}

async function chooseVault() {
  const r = await dialog.showOpenDialog(win ?? undefined, {
    title: 'Choose a notes folder',
    message: 'Pick a folder for your notes, or create a new one',
    buttonLabel: 'Choose',
    properties: ['openDirectory', 'createDirectory'],
    defaultPath: current?.dir ? path.dirname(current.dir) : app.getPath('documents'),
  });
  if (!r.canceled && r.filePaths[0]) await openVault(r.filePaths[0]);
}

function createWindow() {
  const b = config.bounds || {};
  win = new BrowserWindow({
    width: b.width || 1360, height: b.height || 860, x: b.x, y: b.y,
    minWidth: 900, minHeight: 560,
    title: 'Phyllon',
    show: false,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 16 },
    backgroundColor: '#fbf8f3',
    webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, spellcheck: true },
  });
  win.once('ready-to-show', () => win.show());
  win.loadURL(current.url);
  win.setTitle(`Phyllon — ${path.basename(current.dir)}`);
  const remember = () => { if (!win.isDestroyed() && !win.isMaximized() && !win.isFullScreen()) { config.bounds = win.getBounds(); saveConfig(); } };
  win.on('resized', remember);
  win.on('moved', remember);
  win.on('closed', () => { win = null; });
  // Links to the outside world open in the browser, never inside the app.
  const external = (url) => { if (!url.startsWith(current?.url || 'about:')) { shell.openExternal(url); return true; } return false; };
  win.webContents.setWindowOpenHandler(({ url }) => { external(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (external(url)) e.preventDefault(); });
}

// ---------------------------------------------------------------- menus
const send = (cmd) => () => {
  if (!win || win.isDestroyed()) return;
  win.show();
  win.webContents.send('menu', cmd);
};

function recentItems() {
  const items = config.recent.filter(isDir).map((d) => ({
    label: path.basename(d) + (d === current?.dir ? '  ✓' : ''),
    sublabel: d,
    click: () => openVault(d),
  }));
  return items.length ? items : [{ label: 'No recent places', enabled: false }];
}

function buildMenus() {
  const recent = [
    ...recentItems(),
    { type: 'separator' },
    { label: 'Clear Menu', click: () => { config.recent = current ? [current.dir] : []; saveConfig(); buildMenus(); } },
  ];
  const template = [
    {
      label: 'Phyllon',
      submenu: [
        { role: 'about', label: 'About Phyllon' },
        { type: 'separator' },
        { label: 'Claude Setup & Permission…', click: send('claude-setup') },
        { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: send('settings') },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        { label: 'New Note', accelerator: 'CmdOrCtrl+N', click: send('new-note') },
        { label: 'New Folder', accelerator: 'CmdOrCtrl+Shift+N', click: send('new-folder') },
        { type: 'separator' },
        { label: 'Notes Location…', accelerator: 'CmdOrCtrl+O', click: send('location') },
        { label: 'Recent Locations', submenu: recent },
        { type: 'separator' },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: send('save') },
        { label: 'Show Notes in Finder', click: () => current && shell.openPath(current.dir) },
        { type: 'separator' },
        { label: 'Pin or Unpin Note', accelerator: 'CmdOrCtrl+Shift+P', click: send('pin') },
        { label: 'Version History…', accelerator: 'CmdOrCtrl+Shift+H', click: send('history') },
        { label: 'Export as PDF…', accelerator: 'CmdOrCtrl+Shift+E', click: send('export-pdf') },
        { type: 'separator' },
        { label: 'Rename', accelerator: 'F2', click: send('rename') },
        { label: 'Duplicate', accelerator: 'CmdOrCtrl+D', click: send('duplicate') },
        { label: 'Move to…', accelerator: 'CmdOrCtrl+Shift+M', click: send('move') },
        { label: 'Reveal in Finder', accelerator: 'CmdOrCtrl+Shift+R', click: send('reveal') },
        // Shown for discoverability only: ⌘⌫ also deletes a line in the editor, so the page decides what it means.
        { label: 'Move to Trash', accelerator: 'CmdOrCtrl+Backspace', registerAccelerator: false, click: send('trash') },
        { type: 'separator' },
        { role: 'close' },
      ],
    },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }, { type: 'separator' }, { label: 'Insert Picture…', accelerator: 'CmdOrCtrl+Shift+I', click: send('insert-image') }, { type: 'separator' }, { label: 'Search…', accelerator: 'CmdOrCtrl+K', click: send('search') }] },
    {
      label: 'View',
      submenu: [
        { label: 'Graph View', accelerator: 'CmdOrCtrl+Shift+G', click: send('graph') },
        { type: 'separator' },
        { label: 'Cycle Theme', click: send('theme') },
        { type: 'separator' },
        { label: 'Toggle Sidebar', accelerator: 'CmdOrCtrl+\\', click: send('toggle-sidebar') },
        { label: 'Toggle Right Panel', accelerator: 'CmdOrCtrl+Alt+\\', click: send('toggle-panel') },
        { type: 'separator' },
        { label: 'Links Panel', accelerator: 'CmdOrCtrl+1', click: send('tab:links') },
        { label: 'Chat Panel', accelerator: 'CmdOrCtrl+2', click: send('tab:chat') },
        { label: 'Activity Panel', accelerator: 'CmdOrCtrl+3', click: send('tab:agents') },
        { type: 'separator' },
        { role: 'reload' }, { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Claude',
      submenu: [
        { label: 'Ask Claude…', accelerator: 'CmdOrCtrl+Shift+K', click: send('ask') },
        { type: 'separator' },
        { label: 'Continue Draft', click: send('agent:draft') },
        { label: 'Rewrite', click: send('agent:rewrite') },
        { label: 'Summarize', click: send('agent:summarize') },
        { label: 'Link Related Notes', click: send('agent:link') },
        { label: 'Turn into Tasks', click: send('agent:tasks') },
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        { label: 'Keyboard Shortcuts', accelerator: 'CmdOrCtrl+/', click: send('shortcuts') },
        { label: 'Show Welcome Tip', click: send('tip') },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  if (process.platform === 'darwin') {
    app.dock?.setMenu(Menu.buildFromTemplate([
      { label: 'New Window', click: () => { if (!win && current) createWindow(); } },
      { label: 'Notes Location…', click: send('location') },
      { type: 'separator' },
      ...recentItems(),
    ]));
  }
}

ipcMain.on('open-vault', chooseVault);

// ---------------------------------------------------------------- export as PDF
// The note is rendered by the notes server as a light, print-ready page (/export); a hidden window loads it and
// Chromium prints it to PDF (page size by region, margins, page numbers in the footer).
let lastExport = null; // the one file "Show in Finder" may reveal
const pdfName = (title) => `${String(title || 'Note').replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').replace(/^\.+/, '').trim().slice(0, 100) || 'Note'}.pdf`;
ipcMain.handle('export-pdf', async (_e, { path: rel, title } = {}) => {
  if (!current || typeof rel !== 'string') return { ok: false, error: 'No note is open.' };
  const dir = lastExport ? path.dirname(lastExport) : app.getPath('documents');
  let file = process.env.PHYLLON_APP_EXPORT_TO || null; // tests choose the file without the dialog
  if (!file) {
    const r = await dialog.showSaveDialog(win ?? undefined, {
      title: 'Export as PDF', message: 'Save this note as a PDF', buttonLabel: 'Export',
      defaultPath: path.join(dir, pdfName(title)), filters: [{ name: 'PDF', extensions: ['pdf'] }], properties: ['createDirectory', 'showOverwriteConfirmation'],
    });
    if (r.canceled || !r.filePath) return { canceled: true };
    file = r.filePath.toLowerCase().endsWith('.pdf') ? r.filePath : `${r.filePath}.pdf`;
  }
  const w = new BrowserWindow({ show: false, width: 900, height: 1200, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false } });
  try {
    await w.loadURL(`${current.url}export?path=${encodeURIComponent(rel)}`);
    await w.webContents.executeJavaScript('window.__ready');
    const country = app.getLocaleCountryCode?.() || '';
    const pdf = await w.webContents.printToPDF({
      pageSize: ['US', 'CA', 'MX', 'PH'].includes(country) ? 'Letter' : 'A4',
      printBackground: true,
      margins: { top: 0.85, bottom: 0.95, left: 0.95, right: 0.95 },
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: `<div style="width:100%;font:8px -apple-system,Helvetica,Arial,sans-serif;color:#9a9488;display:flex;justify-content:space-between;padding:0 16mm"><span>${String(title || '').replace(/[&<>"']/g, '')}</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`,
    });
    const tmp = `${file}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, pdf);
    await fsp.rename(tmp, file);
    lastExport = file;
    return { ok: true, file, name: path.basename(file), bytes: pdf.length };
  } catch (e) {
    return { ok: false, error: e.message };
  } finally {
    if (!w.isDestroyed()) w.destroy();
  }
});
ipcMain.on('show-file', (_e, file) => { if (file && file === lastExport) shell.showItemInFolder(file); });

// ---------------------------------------------------------------- notes location (called from the Settings window)
const sendWin = (ch, payload) => { if (win && !win.isDestroyed()) win.webContents.send(ch, payload); };
ipcMain.handle('location:get', () => {
  const flash = config.flash;
  config.flash = null;
  if (flash) saveConfig();
  return { firstRun: !config.locationChosen && !process.env.PHYLLON_APP_VAULT, macDir: defaultVault(), flash };
});
ipcMain.handle('location:choose', async () => {
  const r = await dialog.showOpenDialog(win ?? undefined, {
    title: 'Choose a folder for your notes',
    message: 'Pick any folder: on this Mac, on an external drive, or inside iCloud Drive or Google Drive.',
    buttonLabel: 'Choose Folder',
    properties: ['openDirectory', 'createDirectory'],
    defaultPath: current?.dir ? path.dirname(current.dir) : app.getPath('documents'),
  });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('location:keep', () => { config.locationChosen = true; saveConfig(); return true; });
ipcMain.handle('location:switch', async (_e, { dir, mode, label } = {}) => {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return { ok: false, error: 'That is not a folder Phyllon can use.' };
  if (!current) return { ok: false, error: 'No notes are open.' };
  const from = current.dir;
  const to = path.resolve(dir);
  try {
    if (to === from) { config.locationChosen = true; saveConfig(); return { ok: true }; }
    await ensureFolder(to);
    // Can we really write there? A cloud folder may need a permission, or be offline.
    const probe = path.join(to, `.phyllon-probe-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.rmSync(probe, { force: true });
    let result = null;
    if (mode === 'copy' || mode === 'move') {
      result = await copyNotes(from, to, { move: mode === 'move', onProgress: (p) => sendWin('location-progress', p) });
      await copyState(stateDirFor(settingsDir(), from), stateDirFor(settingsDir(), to)).catch(() => {});
      if (result.failed.length) {
        return { ok: false, error: `${result.failed.length} ${result.failed.length === 1 ? 'note' : 'notes'} could not be copied (${result.failed[0].file}: ${result.failed[0].error}). Nothing was removed from your current folder.` };
      }
    }
    config.locationChosen = true;
    const n = result ? result.copied + result.skipped : 0;
    config.flash = mode === 'open' ? `Your notes are now saved in ${label || path.basename(to)}.`
      : `${mode === 'move' ? 'Moved' : 'Copied'} ${n} ${n === 1 ? 'note' : 'notes'} to ${label || path.basename(to)}.${result.renamed.length ? ` ${result.renamed.length} had the same name as a note already there, so both were kept.` : ''}`;
    saveConfig();
    await openVault(to);
    return { ok: true };
  } catch (e) {
    const denied = e.code === 'EPERM' || e.code === 'EACCES';
    return { ok: false, error: denied ? 'Phyllon is not allowed to use that folder yet. Open System Settings › Privacy & Security › Files and Folders (or Full Disk Access), allow Phyllon, and try again.' : `Could not use that folder: ${e.message}` };
  }
});
// Reveal a note or folder in Finder. Only paths inside the open notes folder are accepted.
ipcMain.on('reveal', (_e, rel) => {
  if (!current || typeof rel !== 'string') return;
  const full = path.resolve(current.dir, rel);
  if (full !== current.dir && !full.startsWith(current.dir + path.sep)) return;
  if (fs.existsSync(full)) shell.showItemInFolder(full); else shell.openPath(current.dir);
});
ipcMain.handle('pick-folder', async () => {
  const r = await dialog.showOpenDialog(win ?? undefined, {
    title: 'Choose your Claude Code config folder',
    message: 'The folder that holds .claude.json (default: ~/.claude, or whatever CLAUDE_CONFIG_DIR points to)',
    buttonLabel: 'Use Folder',
    properties: ['openDirectory', 'showHiddenFiles'],
    defaultPath: app.getPath('home'),
  });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.on('vault-menu', () => {
  Menu.buildFromTemplate([
    ...recentItems(),
    { type: 'separator' },
    { label: 'Notes Location…', click: send('location') },
    { label: 'Show in Finder', click: () => current && shell.openPath(current.dir) },
  ]).popup({ window: win ?? undefined });
});

// ---------------------------------------------------------------- lifecycle
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('open-file', (e, p) => { e.preventDefault(); if (app.isReady() && isDir(p)) openVault(p); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (!win && current) createWindow(); });
let quitting = false;
app.on('before-quit', (e) => {
  if (quitting) return;
  quitting = true;
  e.preventDefault();
  stopServer().catch(() => {}).finally(() => app.exit(0));
});

app.whenReady().then(async () => {
  if (!process.env.PHYLLON_APP_USERDATA) migrateAppData(app.getPath('userData')); // data from the earlier name (Quire)
  loadConfig();
  if (process.platform === 'darwin') app.dock?.setIcon(nativeImage.createFromPath(ICON));
  const forced = process.env.PHYLLON_APP_VAULT;
  const start = forced || (config.vault && isDir(config.vault) ? config.vault : defaultVault());
  fs.mkdirSync(start, { recursive: true }); // first launch: ~/Documents/Phyllon
  buildMenus();
  await openVault(start);
});
