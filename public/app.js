// Preferences saved under the app's earlier name (quire-*) carry over once.
try { for (const k of Object.keys(localStorage)) if (k.startsWith('quire-') && localStorage.getItem('phyllon-' + k.slice(6)) === null) localStorage.setItem('phyllon-' + k.slice(6), localStorage.getItem(k)); } catch {}
// Phyllon front end. Plain ES modules, no build step.
import { createRenderer, taskLines, esc, vaultImageUrl } from '/render.js';
import { createEditor } from '/vendor/editor.js';
import { headingsOf } from '/headings.js';
import { onboardingHtml, aiPhase, aiPill } from '/onboarding.js';
import { pickerHtml, confirmHtml, progressHtml, choices } from '/location.js';
import { createGraphView } from '/graph.js';
import { neighborhood, filterGraph } from '/graph-core.js';

const $ = (sel, root = document) => root.querySelector(sel);
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

// ---------------------------------------------------------------- state
const state = {
  notes: [],
  tags: [],
  titles: new Map(), // lower title -> path
  current: null, // full note from /api/note
  dirty: false,
  tagFilter: null,
  tab: 'links',
  ai: { configured: false },
  runs: [],
  reviewId: null,
  chat: null,
  chatBusy: false,
  watchRuns: new Set(), // runs started in this tab: open review when ready
  scope: 'note', // agents tab: runs for this note, or the whole vault
  openLogs: new Set(), // run ids whose activity log is expanded
  logCache: {}, // run id -> events of a finished run
  chatLive: null, // streaming reply while the chat is busy
  pinned: [], // pinned note paths, oldest pin first
  history: null, // { path, versions, sel, mode, data } while the version history is open
  folders: [], // every folder path, including empty ones
  root: '', // absolute vault path (for Reveal in Finder)
  selected: null, // { kind: 'note' | 'folder', path } highlighted in the tree
  renaming: null, // { kind, path } while a row is being renamed inline
  open: new Set(JSON.parse(localStorage.getItem('phyllon-open') || '[]')), // expanded folders
};

// ---------------------------------------------------------------- api
async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.code = data.code;
    throw err;
  }
  return data;
}
const q = (o) => new URLSearchParams(o).toString();

// ---------------------------------------------------------------- toasts
function toast(text, { error = false, action, onAction, ms = 4200 } = {}) {
  const el = document.createElement('div');
  el.className = 'toast' + (error ? ' err' : '');
  el.innerHTML = `<span>${esc(text)}</span>`;
  if (action) {
    const b = document.createElement('button');
    b.textContent = action;
    b.onclick = () => { onAction(); el.remove(); };
    el.append(b);
  }
  $('#toasts').append(el);
  setTimeout(() => el.remove(), ms);
  return el;
}
function fail(e) {
  if (e.code === 'ai_not_configured') return openSettings(e.message);
  toast(e.message, { error: true });
}

// ---------------------------------------------------------------- theme
function applyTheme() {
  const t = localStorage.getItem('phyllon-theme') || 'system';
  const dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const icons = { light: '☀', dark: '☾', system: '◐' };
  $('#themeBtn').textContent = icons[t];
  $('#themeBtn').title = `Theme: ${t}`;
  setTimeout(() => gui?.view?.redraw(), 0);
}
function cycleTheme() {
  const order = ['system', 'light', 'dark'];
  const t = localStorage.getItem('phyllon-theme') || 'system';
  localStorage.setItem('phyllon-theme', order[(order.indexOf(t) + 1) % 3]);
  applyTheme();
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

// ---------------------------------------------------------------- markdown
const render = createRenderer({ exists: (t) => !!resolveTitle(t), imageUrl: (h) => vaultImageUrl(h, state.current?.folder) });
function resolveTitle(target) {
  const t = target.trim().toLowerCase().replace(/\.md$/, '');
  if (state.titles.has(t)) return state.titles.get(t);
  const hit = state.notes.find((n) => n.path.toLowerCase().replace(/\.md$/, '') === t);
  return hit ? hit.path : null;
}

// ---------------------------------------------------------------- vault + sidebar
async function loadVault() {
  const v = await api('GET', '/api/vault');
  state.notes = v.notes;
  state.folders = v.folders || [];
  state.pinned = v.pinned || [];
  state.root = v.root;
  state.tags = v.tags;
  state.titles = new Map(v.notes.map((n) => [n.title.toLowerCase(), n.path]));
  $('#vaultName').textContent = v.name;
  state.location = v.location;
  $('#locLabel').textContent = v.location?.short || v.name;
  $('#locBtn').dataset.service = v.location?.service || 'other';
  $('#locBtn').title = 'Where your notes are saved. Click to change.';
  renderSidebar();
  if (state.current) renderNoteChrome();
  // Cloud notes that are still downloading: look again shortly.
  clearTimeout(state.dlTimer);
  if (v.notes.some((n) => n.downloading)) state.dlTimer = setTimeout(() => loadVault().catch(() => {}), 4000);
}

const parentOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const baseName = (p) => p.split('/').pop().replace(/\.md$/, '');
const inFolder = (p, folder) => p === folder || p.startsWith(folder + '/');
const saveOpen = () => localStorage.setItem('phyllon-open', JSON.stringify([...state.open]));
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Folders and notes as a nested structure. While a tag filter is on, only folders with matches appear. */
function buildTree(notes, folders, filtered) {
  const root = { name: '', path: '', folders: new Map(), notes: [] };
  const ensure = (p) => {
    let node = root;
    let acc = '';
    for (const seg of p.split('/')) {
      acc = acc ? `${acc}/${seg}` : seg;
      if (!node.folders.has(seg)) node.folders.set(seg, { name: seg, path: acc, folders: new Map(), notes: [] });
      node = node.folders.get(seg);
    }
    return node;
  };
  if (!filtered) folders.forEach(ensure);
  for (const n of notes) (n.folder ? ensure(n.folder) : root).notes.push(n);
  const count = (node) => (node.total = node.notes.length + [...node.folders.values()].reduce((a, f) => a + count(f), 0));
  count(root);
  return root;
}

const ICON_FOLDER = '<svg class="ic" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>';
const ICON_NOTE = '<svg class="ic" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M7 4h7l4 4v12H7z M14 4v4h4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>';

const ICON_PIN = '<svg class="ic pin" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M9 4h6l-.8 5.2L17.5 12.5H6.5L9.8 9.2z M12 12.5V20" fill="currentColor" fill-opacity=".18" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/></svg>';

function renameInput(kind, value) {
  return `<input class="rename-input" data-rename="${kind}" value="${esc(value)}" spellcheck="false" autocomplete="off" aria-label="New name">`;
}

function renderSidebar() {
  if (drag) { state.redrawAfterDrag = true; return; } // never rebuild the list under a drag (a sync event can arrive mid-drag)
  const list = $('#noteList');
  // Do not rebuild the tree under a rename the user is typing into.
  if (state.renaming && document.activeElement?.classList.contains('rename-input')) return;
  const tf = state.tagFilter;
  const notes = tf ? state.notes.filter((n) => n.tags.some((t) => t === tf || t.startsWith(tf + '/'))) : state.notes;
  const tree = buildTree(notes, state.folders, !!tf);
  const sel = state.selected;
  const rows = [];
  const byPath = new Map(notes.map((n) => [n.path, n]));
  const pins = state.pinned.map((p) => byPath.get(p)).filter(Boolean);
  if (pins.length) {
    rows.push('<div class="row section-label" aria-hidden="true">Pinned</div>');
    for (const n of pins) {
      rows.push(`<div class="row note-item pinned-row ${state.current?.path === n.path ? 'active' : ''}" role="treeitem" data-path="${esc(n.path)}" data-pinned="1" draggable="false" style="--d:0" title="${esc(n.excerpt || 'Empty note')}">
        <span class="chev"></span>${ICON_PIN}<span class="t">${esc(n.title)}</span><button class="row-more" data-more title="More…" aria-label="More actions for ${esc(n.title)}">⋯</button>
      </div>`);
    }
    rows.push('<div class="row section-label" aria-hidden="true">Notes</div>');
  }
  const walk = (node, depth) => {
    const folders = [...node.folders.values()].sort((a, b) => collator.compare(a.name, b.name));
    for (const f of folders) {
      const open = tf || state.open.has(f.path);
      const renaming = state.renaming?.kind === 'folder' && state.renaming.path === f.path;
      rows.push(`<div class="row folder ${sel?.kind === 'folder' && sel.path === f.path ? 'sel' : ''}" role="treeitem" aria-expanded="${!!open}" data-folder="${esc(f.path)}" draggable="${renaming ? 'false' : 'true'}" style="--d:${depth}">
        <span class="chev">${open ? '▾' : '▸'}</span>${ICON_FOLDER}
        ${renaming ? renameInput('folder', f.name) : `<span class="t">${esc(f.name)}</span><span class="n">${f.total || ''}</span><button class="row-more" data-more title="More…" aria-label="More actions for ${esc(f.name)}">⋯</button>`}
      </div>`);
      if (open) {
        walk(f, depth + 1);
        if (!f.total && !f.folders.size && !tf) rows.push(`<div class="row hint" style="--d:${depth + 1}"><span class="chev"></span>Empty. Drag notes here.</div>`);
      }
    }
    const sorted = [...node.notes].sort((a, b) => collator.compare(a.title, b.title));
    for (const n of sorted) {
      const renaming = state.renaming?.kind === 'note' && state.renaming.path === n.path;
      const active = state.current?.path === n.path;
      rows.push(`<div class="row note-item ${active ? 'active' : ''} ${sel?.kind === 'note' && sel.path === n.path ? 'sel' : ''}" role="treeitem" data-path="${esc(n.path)}" draggable="${renaming ? 'false' : 'true'}" style="--d:${depth}" title="${esc(n.excerpt || 'Empty note')}">
        <span class="chev"></span>${ICON_NOTE}
        ${renaming ? renameInput('note', n.title) : `<span class="t">${esc(n.title)}</span>${state.pinned.includes(n.path) ? '<span class="pin-mark" title="Pinned">●</span>' : ''}${n.downloading ? '<span class="dl" title="Still downloading from your cloud folder">⇣</span>' : ''}<button class="row-more" data-more title="More…" aria-label="More actions for ${esc(n.title)}">⋯</button>`}
      </div>`);
    }
  };
  walk(tree, 0);
  list.innerHTML = rows.length ? rows.join('') : `<p class="muted empty-tree">${tf ? 'No notes with this tag.' : 'No notes yet.<br>Use <b>New note</b> or <b>New folder</b> above.'}</p>`;
  const chip = $('#filterChip');
  chip.hidden = !tf;
  if (tf) chip.innerHTML = `<span>#${esc(tf)}</span><button title="Clear filter" data-clear>×</button>`;
  $('#tagsSection').hidden = !state.tags.length;
  $('#tagTree').hidden = localStorage.getItem('phyllon-tags') === 'closed';
  $('#tagsToggle').setAttribute('aria-expanded', String(!$('#tagTree').hidden));
  $('#tagsToggle .chev').textContent = $('#tagTree').hidden ? '▸' : '▾';
  $('#tagTree').innerHTML = state.tags.map((t) => {
    const depth = t.tag.split('/').length - 1;
    const name = t.tag.split('/').pop();
    return `<button class="tag-row ${tf === t.tag ? 'on' : ''}" data-tag="${esc(t.tag)}" style="padding-left:${10 + depth * 14}px">#${esc(name)}<span class="n">${t.count}</span></button>`;
  }).join('');
  const input = list.querySelector('.rename-input');
  if (input && !input.dataset.ready) {
    input.dataset.ready = '1';
    input.focus();
    const dot = input.dataset.rename === 'note' ? 0 : 0;
    input.setSelectionRange(dot, input.value.length);
  }
}

function setTagFilter(tag) {
  state.tagFilter = state.tagFilter === tag ? null : tag;
  renderSidebar();
}

// ---------------------------------------------------------------- note view
const editorEl = $('#editor');
const editor = createEditor(editorEl, {
  placeholder: 'Start writing. [[ links a note, # adds a tag, ## makes a heading.',
  exists: (t) => !!resolveTitle(t),
  resolveImage: (h) => vaultImageUrl(h, state.current?.folder),
  onChange: () => scheduleSave(),
  onUpdate: (u) => { updateAutocomplete(); if (u?.docChanged) scheduleToc(); },
  onKeydown: (e) => acKeydown(e),
  onWikilink: (t) => followLink(t),
  onTag: (t) => setTagFilter(t),
  onUrl: (u) => { if (/^(https?:|mailto:)/i.test(u)) window.open(u, '_blank', 'noopener,noreferrer'); },
  onImages: (files, pos, source) => addImages(files, pos, source),
});
window.phyllonEditor = editor; // for tests and debugging
const titleInput = $('#titleInput');

function show(view) {
  $('#emptyView').hidden = view !== 'empty';
  $('#noteView').hidden = view !== 'note';
  $('#reviewView').hidden = view !== 'review';
  $('#historyView').hidden = view !== 'history';
  $('#graphView').hidden = view !== 'graph';
  $('#toc').hidden = view !== 'note' || !state.current;
  if (view !== 'history') state.history = null;
  if (view === 'note') requestAnimationFrame(renderToc);
}

async function openNote(path, { push = true, keepReview = false } = {}) {
  if (state.conflict) await resolveConflict('both');
  await flushSave();
  let note;
  try {
    note = await api('GET', `/api/note?${q({ path })}`);
  } catch (e) {
    if (e.status === 404) { toast(`Note not found: ${path}`, { error: true }); return; }
    if (e.status === 503) { toast(e.message, { error: true }); return; }
    throw e;
  }
  hideConflict();
  state.current = note;
  state.selected = { kind: 'note', path: note.path };
  for (let f = note.folder; f; f = parentOf(f)) state.open.add(f);
  saveOpen();
  state.dirty = false;
  state.chat = null;
  if (!keepReview) state.reviewId = null;
  if (push) history.pushState(null, '', `#/note/${encodeURIComponent(path)}`);
  localStorage.setItem('phyllon-last', path);
  titleInput.value = note.title;
  editor.load(note.content);
  setSaveState('');
  renderNoteChrome();
  show(keepReview ? 'review' : 'note');
  renderSidebar();
  renderPanel();
  if (state.tab === 'chat') loadChat();
  $('#scroller').scrollTop = 0;
  renderToc();
  setTimeout(renderToc, 350); // images and the editor settle after first paint
}

function renderNoteChrome() {
  const n = state.current;
  $('#crumb').textContent = n.folder ? `${n.folder} /` : '';
  $('#noteTags').innerHTML = (n.tags || []).map((t) => `<a class="chip tag" data-tag="${esc(t)}">#${esc(t)}</a>`).join('');
  const pinned = state.pinned.includes(n.path);
  const pb = $('#pinBtn');
  pb.classList.toggle('on', pinned);
  pb.setAttribute('aria-pressed', String(pinned));
  pb.title = `${pinned ? 'Unpin from the sidebar' : 'Pin to the top of the sidebar'} (${isMac ? '⇧⌘P' : 'Ctrl+Shift+P'})`;
}

function setSaveState(text) {
  const el = $('#saveState');
  el.textContent = text;
  el.classList.toggle('dirty', state.dirty);
}

// ---------------------------------------------------------------- saving
let saveTimer = null;
let saving = null;

function scheduleSave() {
  state.dirty = true;
  setSaveState('Editing');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 600);
}

async function saveNow() {
  clearTimeout(saveTimer);
  if (!state.current || !state.dirty || state.conflict) return;
  if (renaming) await renaming.catch(() => {});
  if (saving) await saving;
  if (!state.dirty) return;
  const path = state.current.path;
  const content = editor.value;
  state.dirty = false;
  saving = api('PUT', '/api/note', { path, content, baseMtime: state.current.mtime })
    .then(async (r) => {
      if (state.current?.path !== path) return;
      state.current.mtime = r.mtime;
      state.current.content = content;
      state.current.tags = r.tags;
      setSaveState(state.dirty ? 'Editing' : 'Saved');
      renderNoteChrome();
      await Promise.all([loadVault(), refreshMeta()]);
    })
    .catch((e) => {
      if (e.status === 409) {
        state.dirty = true;
        setSaveState('Not saved');
        showConflict();
      } else {
        state.dirty = true;
        setSaveState('Not saved');
        toast(`Could not save: ${e.message}`, { error: true });
      }
    })
    .finally(() => { saving = null; });
  await saving;
}

// ---------------------------------------------------------------- scrollbar ticks: one per heading
let tocItems = [];
let tocTimer = null;
const scheduleToc = () => { clearTimeout(tocTimer); tocTimer = setTimeout(renderToc, 120); };

function renderToc() {
  const toc = $('#toc');
  const sc = $('#scroller');
  tocItems = state.current ? headingsOf(editor.value) : [];
  if ($('#noteView').hidden || !state.current) { toc.hidden = true; return; }
  toc.hidden = false;
  toc.style.top = `${sc.offsetTop}px`;
  toc.style.height = `${sc.clientHeight}px`;
  // Evenly spaced and centred in the column, like Orca's chat scrollbar; squeezed when there are many.
  const pitch = Math.min(22, (sc.clientHeight - 32) / Math.max(tocItems.length, 1));
  const first = (sc.clientHeight - pitch * (tocItems.length - 1)) / 2;
  tocItems.forEach((h, i) => { h.at = first + i * pitch; });
  $('#tocTicks').innerHTML = tocItems.map((h, i) => `<button class="toc-tick l${Math.min(h.level, 3)}" data-toc="${i}" style="top:${h.at.toFixed(1)}px" title="${esc(h.text)}" aria-label="Go to ${esc(h.text)}"></button>`).join('');
  markToc();
}

/** The scrollbar thumb: sized by visible/total height, placed by scroll position. Hidden while the note fits. */
function updateThumb() {
  const sc = $('#scroller');
  const th = $('#sbThumb');
  const over = sc.scrollHeight - sc.clientHeight;
  th.hidden = over <= 1;
  if (th.hidden) return;
  const track = sc.clientHeight - 8;
  const size = Math.max(32, (sc.clientHeight / sc.scrollHeight) * track);
  th.style.height = `${size}px`;
  th.style.transform = `translateY(${4 + (sc.scrollTop / over) * (track - size)}px)`;
}

/** Where a heading sits inside the scrollable page. Asked fresh each time: the editor measures lines as they come into view. */
function headingY(h) {
  const sc = $('#scroller');
  let top = 0;
  try { top = editor.view.lineBlockAt(h.pos).top; } catch {}
  return editorEl.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop + top;
}

/** Brighten the tick of the section in view. */
function markToc() {
  const sc = $('#scroller');
  updateThumb();
  if (!tocItems.length) return;
  const line = sc.scrollTop + sc.clientHeight * 0.3;
  let cur = -1;
  tocItems.forEach((h, i) => { if (headingY(h) <= line) cur = i; });
  if (sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 4) cur = tocItems.length - 1; // bottom of the page: the last section
  $('#tocTicks').querySelectorAll('.toc-tick').forEach((b, i) => b.classList.toggle('on', i === Math.max(cur, 0)));
}

// ---------------------------------------------------------------- changes made elsewhere (sync, other apps)
function hideConflict() { state.conflict = null; $('#conflict').hidden = true; }

/** The open note changed on disk while you have unsaved edits: ask, never overwrite silently. */
async function showConflict(theirs) {
  const path = state.current?.path;
  if (!path) return;
  try { theirs = theirs || (await api('GET', `/api/note?${q({ path })}`)); } catch { return; }
  if (state.current?.path !== path) return;
  state.conflict = theirs;
  const el = $('#conflict');
  el.hidden = false;
  el.innerHTML = `<div class="conflict-text"><b>This note was changed somewhere else.</b> Another device or app saved a different version while you were typing. Nothing has been overwritten. Which one do you want?</div>
    <div class="conflict-actions">
      <button class="btn" data-conflict="theirs" title="Throw away what you typed and show the newer version">Use the other version</button>
      <button class="btn" data-conflict="both" title="Save what you typed as a separate note and show the newer version">Keep both</button>
      <button class="btn primary" data-conflict="mine" title="Replace the other version with what you typed">Keep mine</button>
    </div>`;
}

async function resolveConflict(how) {
  const theirs = state.conflict;
  const cur = state.current;
  if (!theirs || !cur) return hideConflict();
  const mine = editor.value;
  try {
    if (how === 'mine') {
      cur.mtime = theirs.mtime;
      hideConflict();
      state.dirty = true;
      await saveNow();
      return;
    }
    if (how === 'both') {
      const copy = await api('POST', '/api/note', { title: `${cur.title} (my version)`, folder: cur.folder, content: mine });
      toast(`Your version was kept as “${copy.title}”.`, { action: 'Open it', onAction: () => openNote(copy.path), ms: 9000 });
    }
    hideConflict();
    Object.assign(cur, { mtime: theirs.mtime, content: theirs.content, tags: theirs.tags });
    state.dirty = false;
    editor.value = theirs.content;
    setSaveState('');
    await loadVault();
    refreshMeta();
  } catch (e) { fail(e); }
}

let extTimer = null;
/** Something may have changed on disk (sync from another device, another app): refresh the list and the open note. */
function onExternalChange() {
  if (extTimer) return; // already about to look
  extTimer = setTimeout(async () => {
    extTimer = null;
    await loadVault().catch(() => {});
    const cur = state.current;
    if (!cur || state.conflict || saving) return;
    let n;
    try { n = await api('GET', `/api/note?${q({ path: cur.path })}`); }
    catch (e) {
      if (e.status === 404 && !state.dirty) { toast('This note was removed from the folder.'); route(); }
      return;
    }
    if (state.current?.path !== n.path || Math.abs(n.mtime - cur.mtime) <= 1) return;
    if (state.dirty && n.content !== editor.value) showConflict(n);
    else if (!state.dirty && n.content !== editor.value) { await refreshMeta(); toast('Updated: this note changed on another device.', { ms: 2600 }); }
    else Object.assign(cur, { mtime: n.mtime }); // same text, only the timestamp moved
  }, 200);
}

function connectEvents() {
  if (!window.EventSource) return;
  const es = new EventSource('/api/events');
  es.addEventListener('changed', onExternalChange);
}

async function flushSave() {
  if (state.dirty) await saveNow();
  else if (saving) await saving;
}

/** Refresh backlinks, mentions, suggestions without touching the editor text. */
async function refreshMeta() {
  if (!state.current) return;
  try {
    const n = await api('GET', `/api/note?${q({ path: state.current.path })}`);
    if (state.current?.path !== n.path) return;
    const { content, ...meta } = n;
    Object.assign(state.current, meta);
    if (!state.dirty && content !== editor.value) {
      // Changed outside the editor (agent accepted, other app). Take the new text.
      editor.value = content;
      state.current.content = content;
      editor.refresh();
    }
    renderNoteChrome();
    if (state.tab === 'links') renderLinks();
    if (n.suggestions?.status === 'pending') ensurePolling();
  } catch {}
}

let renaming = null;
async function renameCurrent() {
  const n = state.current;
  const title = titleInput.value.trim();
  if (!n || !title || title === n.title) { titleInput.value = n?.title || ''; return; }
  await flushSave();
  // Saves wait for the rename so they never recreate the old file.
  renaming = api('POST', '/api/note/rename', { path: n.path, title });
  try {
    const r = await renaming;
    // Update in place: the user may already be typing in the editor.
    if (state.current === n) {
      n.path = r.path;
      n.title = r.path.split('/').pop().replace(/\.md$/, '');
      titleInput.value = n.title;
      history.replaceState(null, '', `#/note/${encodeURIComponent(r.path)}`);
      localStorage.setItem('phyllon-last', r.path);
    }
    await loadVault();
    if (r.updated.length) toast(`Renamed. Updated links in ${r.updated.length} note${r.updated.length > 1 ? 's' : ''}.`);
    if (state.current === n) {
      if (state.dirty) await saveNow();
      await refreshMeta();
    }
  } catch (e) {
    titleInput.value = n.title;
    fail(e);
  } finally {
    renaming = null;
  }
}

/** Where a new note goes: the selected folder, else next to the note that is open. */
function contextFolder() {
  const sel = state.selected;
  if (sel?.kind === 'folder') return sel.path;
  if (sel?.kind === 'note') return parentOf(sel.path);
  return state.current?.folder || '';
}

async function newNote(title = 'Untitled', content = '', folder = '') {
  await flushSave();
  const n = await api('POST', '/api/note', { title, content, folder });
  if (folder) { state.open.add(folder); saveOpen(); }
  await loadVault();
  await openNote(n.path);
  if (title === 'Untitled') { titleInput.focus(); titleInput.select(); }
  else editor.focus();
}

async function newFolder(parent = '') {
  try {
    const r = await api('POST', '/api/folder', { name: 'New folder', parent });
    if (parent) state.open.add(parent);
    state.open.add(r.path);
    saveOpen();
    state.selected = { kind: 'folder', path: r.path };
    await loadVault();
    startRename('folder', r.path);
  } catch (e) { fail(e); }
}

// ---------------------------------------------------------------- tree actions: rename, move, duplicate, trash
const itemName = (kind, path) => (kind === 'folder' ? path.split('/').pop() : baseName(path));

function startRename(kind, path) {
  state.renaming = { kind, path };
  state.selected = { kind, path };
  renderSidebar();
  $(`#noteList .rename-input`)?.focus();
}

async function commitRename(input) {
  const r = state.renaming;
  if (!r) return;
  state.renaming = null;
  const value = input.value.trim();
  const old = itemName(r.kind, r.path);
  if (!value || value === old) return renderSidebar();
  try {
    if (r.kind === 'note') {
      if (state.current?.path === r.path) {
        titleInput.value = value;
        await renameCurrent();
        state.selected = { kind: 'note', path: state.current.path };
      } else {
        const res = await api('POST', '/api/note/rename', { path: r.path, title: value });
        state.selected = { kind: 'note', path: res.path };
        if (res.updated.length) toast(`Renamed. Updated links in ${res.updated.length} note${res.updated.length > 1 ? 's' : ''}.`);
      }
    } else {
      await flushSave();
      const res = await api('POST', '/api/folder/rename', { path: r.path, name: value });
      applyMoves(res.moved, { from: r.path, to: res.path });
      if (res.updated.length) toast(`Renamed. Updated links in ${res.updated.length} note${res.updated.length > 1 ? 's' : ''}.`);
    }
    await loadVault();
  } catch (e) {
    fail(e);
    await loadVault();
  }
}

/** After notes or a folder moved on disk, keep the open note, selection and expanded folders pointing at them. */
function applyMoves(moved, folder) {
  const map = new Map(moved.map((m) => [m.from, m.to]));
  const remap = (p) => map.get(p) ?? (folder && inFolder(p, folder.from) ? folder.to + p.slice(folder.from.length) : p);
  if (state.current && remap(state.current.path) !== state.current.path) {
    state.current.path = remap(state.current.path);
    state.current.folder = parentOf(state.current.path);
    history.replaceState(null, '', `#/note/${encodeURIComponent(state.current.path)}`);
    localStorage.setItem('phyllon-last', state.current.path);
    renderNoteChrome();
  }
  if (folder) {
    state.open = new Set([...state.open].map((f) => (inFolder(f, folder.from) ? folder.to + f.slice(folder.from.length) : f)));
    saveOpen();
  }
  if (state.selected) state.selected = { ...state.selected, path: state.selected.kind === 'folder' && folder ? (inFolder(state.selected.path, folder.from) ? folder.to + state.selected.path.slice(folder.from.length) : state.selected.path) : remap(state.selected.path) };
}

function canMove(kind, path, dest) {
  if (parentOf(path) === dest) return false;
  if (kind === 'folder' && (dest === path || dest.startsWith(path + '/'))) return false;
  return true;
}

async function moveItem(kind, path, dest) {
  if (!canMove(kind, path, dest)) return;
  try {
    await flushSave();
    const r = await api('POST', '/api/move', { path, kind, folder: dest });
    applyMoves(r.moved, kind === 'folder' ? { from: path, to: r.path } : null);
    if (kind === 'note' && state.selected?.path === path) state.selected = { kind, path: r.path };
    if (dest) state.open.add(dest);
    saveOpen();
    await loadVault();
    await refreshMeta();
    toast(`Moved “${itemName(kind, path)}” to ${dest ? dest.split('/').pop() : 'the top level'}.${r.updated.length ? ` Updated links in ${r.updated.length} note${r.updated.length > 1 ? 's' : ''}.` : ''}`);
  } catch (e) { fail(e); }
}

async function duplicateNote(path) {
  try {
    await flushSave();
    const n = await api('POST', '/api/note/duplicate', { path });
    await loadVault();
    await openNote(n.path);
  } catch (e) { fail(e); }
}

function confirmDialog({ title, body, ok = 'OK', danger = true }) {
  return new Promise((resolve) => {
    $('#confirmTitle').textContent = title;
    $('#confirmBody').textContent = body;
    const yes = $('#confirmYes');
    yes.textContent = ok;
    yes.classList.toggle('danger', danger);
    yes.classList.toggle('primary', !danger);
    $('#confirm').hidden = false;
    yes.focus();
    const done = (v) => {
      $('#confirm').hidden = true;
      $('#confirmYes').onclick = $('#confirmNo').onclick = $('#confirm').onkeydown = null;
      resolve(v);
    };
    yes.onclick = () => done(true);
    $('#confirmNo').onclick = () => done(false);
    $('#confirm').onkeydown = (e) => { if (e.key === 'Escape') { e.preventDefault(); done(false); } };
  });
}

/** Move a note or folder to the Trash (the system Trash in the desktop app). Folders with notes ask first. */
async function trashItem(kind, path) {
  if (kind === 'folder') {
    const n = state.notes.filter((x) => inFolder(x.path, path)).length;
    const name = itemName(kind, path);
    if (n) {
      const ok = await confirmDialog({
        title: `Move “${name}” to the Trash?`,
        body: `This folder and the ${n} note${n > 1 ? 's' : ''} inside it will be moved to the Trash. You can undo right after, or restore them from the Trash later.`,
        ok: 'Move to Trash',
      });
      if (!ok) return;
    }
  }
  const touchesCurrent = state.current && (kind === 'folder' ? inFolder(state.current.path, path) : state.current.path === path);
  if (touchesCurrent) { clearTimeout(saveTimer); state.dirty = false; } else await flushSave();
  let r;
  try {
    r = await api('DELETE', `/api/${kind}?${q({ path })}`);
  } catch (e) { return fail(e); }
  if (state.selected && inFolder(state.selected.path, path)) state.selected = null;
  if (touchesCurrent) state.current = null;
  await loadVault();
  if (touchesCurrent) {
    const next = state.notes.find((n) => n.folder === parentOf(path)) || state.notes[0];
    if (next) await openNote(next.path); else { show('empty'); renderPanel(); }
  }
  const label = `“${r.name}” moved to the Trash.`;
  if (!r.undo) return toast(label);
  const el = toast(label, {
    action: 'Undo', ms: 10000,
    onAction: async () => {
      try {
        await api('POST', '/api/trash/undo', { token: r.token });
        await loadVault();
        if (kind === 'note') { state.selected = { kind, path }; await openNote(path); }
        else { state.selected = { kind, path }; state.open.add(path); saveOpen(); renderSidebar(); }
        toast(`Restored “${r.name}”.`);
      } catch (e) { fail(e); }
    },
  });
  el.dataset.undo = '1';
}

/** Move to Trash from the menu or keyboard: whatever is selected in the tree, else the open note. */
function trashSelected() {
  const sel = state.selected || (state.current && { kind: 'note', path: state.current.path });
  if (!sel) return toast('Select a note or folder first.', { error: true });
  return trashItem(sel.kind, sel.path);
}

/** The item a command applies to. */
const target = () => state.selected || (state.current && { kind: 'note', path: state.current.path }) || null;

function revealItem(it) {
  if (!window.phyllonNative?.reveal) return;
  window.phyllonNative.reveal(it.kind === 'folder' ? it.path : it.path);
}

// ---------------------------------------------------------------- move picker, context menu
function openMovePicker(it) {
  const folders = ['', ...state.folders];
  const rows = folders.map((f) => {
    const disabled = !canMove(it.kind, it.path, f);
    const depth = f ? f.split('/').length : 0;
    return `<button class="pal-item ${disabled ? 'disabled' : ''}" data-dest="${esc(f)}" ${disabled ? 'disabled' : ''} role="option" style="padding-left:${12 + depth * 16}px"><span class="i">${f ? '▸' : '⌂'}</span><span class="t">${f ? esc(f.split('/').pop()) : 'Top level'}</span></button>`;
  });
  $('#moveTitle').textContent = `Move “${itemName(it.kind, it.path)}” to…`;
  $('#moveList').innerHTML = rows.join('');
  $('#movePicker').hidden = false;
  $('#movePicker').dataset.kind = it.kind;
  $('#movePicker').dataset.path = it.path;
  $('#moveList .pal-item:not([disabled])')?.focus();
}
function closeMovePicker() { $('#movePicker').hidden = true; }

function showMenu(x, y, items) {
  const el = $('#ctxMenu');
  el.innerHTML = items.map((it, i) => it === '-' ? '<div class="sep"></div>' : `<button role="menuitem" data-i="${i}" class="${it.danger ? 'danger' : ''}" ${it.disabled ? 'disabled' : ''}><span>${esc(it.label)}</span>${it.keys ? `<kbd>${esc(it.keys)}</kbd>` : ''}</button>`).join('');
  el.hidden = false;
  const w = el.offsetWidth, h = el.offsetHeight;
  el.style.left = Math.max(6, Math.min(x, innerWidth - w - 6)) + 'px';
  el.style.top = Math.max(6, Math.min(y, innerHeight - h - 6)) + 'px';
  el._items = items;
  el.querySelector('button:not([disabled])')?.focus();
}
function closeMenu() { const el = $('#ctxMenu'); el.hidden = true; el._items = null; }

const mod = (k) => (isMac ? `⌘${k}` : `Ctrl+${k}`);
function menuFor(it) {
  const native = !!window.phyllonNative?.reveal;
  if (!it) {
    return [
      { label: 'New note', keys: mod('N'), run: () => newNote('Untitled', '', '') },
      { label: 'New folder', keys: `⇧${mod('N')}`, run: () => newFolder('') },
    ];
  }
  const items = [];
  if (it.kind === 'folder') {
    items.push({ label: 'New note here', run: () => newNote('Untitled', '', it.path) });
    items.push({ label: 'New folder here', run: () => newFolder(it.path) });
    items.push('-');
  } else {
    items.push({ label: 'Open', run: () => openNote(it.path) });
    items.push('-');
  }
  items.push({ label: 'Rename', keys: 'F2', run: () => startRename(it.kind, it.path) });
  if (it.kind === 'note') {
    items.push({ label: state.pinned.includes(it.path) ? 'Unpin' : 'Pin to top', keys: `⇧${mod('P')}`, run: () => togglePin(it.path) });
    items.push({ label: 'Duplicate', keys: mod('D'), run: () => duplicateNote(it.path) });
  }
  items.push({ label: 'Move to…', keys: `⇧${mod('M')}`, run: () => openMovePicker(it) });
  if (native) items.push({ label: 'Reveal in Finder', run: () => revealItem(it) });
  if (it.kind === 'note') {
    items.push('-');
    items.push({ label: 'Version history…', keys: `⇧${mod('H')}`, run: () => openHistory(it.path) });
    items.push({ label: 'Export as PDF…', keys: `⇧${mod('E')}`, run: () => exportPdf(it.path) });
    items.push({ label: 'Show in graph', keys: `⇧${mod('G')}`, run: () => openGraph({ mode: 'local', path: it.path }) });
  }
  items.push('-');
  items.push({ label: 'Move to Trash', keys: isMac ? '⌘⌫' : 'Ctrl+Backspace', danger: true, run: () => trashItem(it.kind, it.path) });
  return items;
}

function itemFromRow(row) {
  if (!row) return null;
  if (row.dataset.folder != null) return { kind: 'folder', path: row.dataset.folder };
  if (row.dataset.path != null) return { kind: 'note', path: row.dataset.path };
  return null;
}

function selectRow(it) {
  state.selected = it;
  renderSidebar();
}

// Dragging notes and folders onto folders (or the empty area for the top level).
let drag = null;
let hoverTimer = null;
function clearDropMarks() {
  document.querySelectorAll('.drop-target').forEach((n) => n.classList.remove('drop-target'));
  clearTimeout(hoverTimer);
}

function bindTree() {
  const list = $('#noteList');
  list.addEventListener('click', (e) => {
    if (e.target.closest('.rename-input')) { e.stopPropagation(); return; }
    const more = e.target.closest('[data-more]');
    const row = e.target.closest('.row');
    const it = itemFromRow(row);
    if (more && it) { e.stopPropagation(); const r = more.getBoundingClientRect(); selectRow(it); return showMenu(r.left, r.bottom + 2, menuFor(it)); }
    if (!it) { if (state.selected?.kind === 'folder') { state.selected = state.current ? { kind: 'note', path: state.current.path } : null; renderSidebar(); } return; }
    e.stopPropagation();
    if (it.kind === 'folder') {
      if (state.open.has(it.path)) state.open.delete(it.path); else state.open.add(it.path);
      saveOpen();
      selectRow(it);
    } else {
      state.selected = it;
      openNote(it.path);
    }
    list.focus({ preventScroll: true });
  });
  list.addEventListener('dblclick', (e) => {
    const it = itemFromRow(e.target.closest('.row'));
    if (it && it.kind === 'note' && e.altKey) startRename(it.kind, it.path);
  });
  list.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const it = itemFromRow(e.target.closest('.row'));
    if (it) state.selected = it;
    renderSidebar();
    showMenu(e.clientX, e.clientY, menuFor(it));
  });
  list.addEventListener('focusout', (e) => {
    if (e.target.classList?.contains('rename-input') && state.renaming) commitRename(e.target);
  });
  list.addEventListener('keydown', (e) => {
    if (e.target.classList?.contains('rename-input')) {
      if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); }
      else if (e.key === 'Escape') { e.preventDefault(); state.renaming = null; renderSidebar(); list.focus(); }
      e.stopPropagation();
      return;
    }
    const rows = [...list.querySelectorAll('.row[data-path], .row[data-folder]')];
    const cur = rows.findIndex((r) => r.classList.contains('sel'));
    const it = state.selected;
    const go = (i) => {
      const r = rows[Math.max(0, Math.min(rows.length - 1, i))];
      if (!r) return;
      selectRow(itemFromRow(r));
      list.querySelector('.row.sel')?.scrollIntoView({ block: 'nearest' });
    };
    const cmd = e.metaKey || e.ctrlKey;
    if (e.key === 'ArrowDown') { e.preventDefault(); go(cur + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); go(cur < 0 ? 0 : cur - 1); }
    else if (e.key === 'ArrowRight' && it?.kind === 'folder') { e.preventDefault(); state.open.add(it.path); saveOpen(); renderSidebar(); }
    else if (e.key === 'ArrowLeft' && it) {
      e.preventDefault();
      if (it.kind === 'folder' && state.open.has(it.path)) { state.open.delete(it.path); saveOpen(); renderSidebar(); }
      else if (parentOf(it.path)) selectRow({ kind: 'folder', path: parentOf(it.path) });
    }
    else if (e.key === 'Enter' && it) {
      e.preventDefault();
      if (it.kind === 'note') openNote(it.path);
      else { if (state.open.has(it.path)) state.open.delete(it.path); else state.open.add(it.path); saveOpen(); renderSidebar(); }
    }
    else if (e.key === 'F2' && it) { e.preventDefault(); startRename(it.kind, it.path); }
    else if ((e.key === 'Backspace' || e.key === 'Delete') && it && (cmd || !e.shiftKey)) { e.preventDefault(); trashItem(it.kind, it.path); }
    else if (cmd && e.key.toLowerCase() === 'd' && it?.kind === 'note') { e.preventDefault(); duplicateNote(it.path); }
    else if (e.key === 'ContextMenu' && it) {
      e.preventDefault();
      const r = list.querySelector('.row.sel')?.getBoundingClientRect();
      showMenu(r ? r.left + 30 : 20, r ? r.bottom : 20, menuFor(it));
    }
  });

  list.addEventListener('dragstart', (e) => {
    const row = e.target.closest?.('.row');
    const it = itemFromRow(row);
    if (!it) return e.preventDefault();
    drag = it;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', it.path);
    row.classList.add('dragging');
  });
  list.addEventListener('dragend', () => { drag = null; if (state.redrawAfterDrag) { state.redrawAfterDrag = false; setTimeout(renderSidebar, 0); } clearDropMarks(); document.querySelectorAll('.dragging').forEach((n) => n.classList.remove('dragging')); });
  list.addEventListener('dragover', (e) => {
    if (!drag) return;
    const row = e.target.closest('.row');
    // Over a folder: into it. Over a note: into that note's folder. Over empty space: the top level.
    const dest = row ? (row.dataset.folder != null ? row.dataset.folder : parentOf(row.dataset.path || '')) : '';
    if (!canMove(drag.kind, drag.path, dest)) return clearDropMarks();
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const folderRow = row?.dataset.folder != null ? row : row && dest ? list.querySelector(`.row[data-folder="${CSS.escape(dest)}"]`) : null;
    document.querySelectorAll('.drop-target').forEach((n) => { if (n !== folderRow && n !== list) n.classList.remove('drop-target'); });
    list.classList.toggle('drop-target', !folderRow);
    if (folderRow) {
      folderRow.classList.add('drop-target');
      if (row === folderRow && !state.open.has(dest) && !hoverTimer) {
        hoverTimer = setTimeout(() => { hoverTimer = null; state.open.add(dest); saveOpen(); renderSidebar(); }, 700);
      }
    }
  });
  list.addEventListener('dragleave', (e) => { if (!list.contains(e.relatedTarget)) clearDropMarks(); });
  list.addEventListener('drop', (e) => {
    if (!drag) return;
    e.preventDefault();
    const row = e.target.closest('.row');
    const dest = row ? (row.dataset.folder != null ? row.dataset.folder : parentOf(row.dataset.path || '')) : '';
    const d = drag;
    drag = null;
    clearDropMarks();
    moveItem(d.kind, d.path, dest);
  });

  // The vault name at the top is always a drop target for "top level", even when the list is full.
  const vn = $('#vaultName');
  vn.title = 'Drop here to move to the top level';
  vn.addEventListener('dragover', (e) => {
    if (!drag || !canMove(drag.kind, drag.path, '')) return;
    e.preventDefault();
    vn.classList.add('drop-target');
  });
  vn.addEventListener('dragleave', () => vn.classList.remove('drop-target'));
  vn.addEventListener('drop', (e) => {
    if (!drag) return;
    e.preventDefault();
    vn.classList.remove('drop-target');
    const d = drag;
    drag = null;
    clearDropMarks();
    moveItem(d.kind, d.path, '');
  });

  // Menus and pickers
  $('#ctxMenu').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-i]');
    if (!b) return;
    const it = $('#ctxMenu')._items?.[Number(b.dataset.i)];
    closeMenu();
    if (it?.run) it.run();
  });
  $('#ctxMenu').addEventListener('keydown', (e) => {
    const bs = [...$('#ctxMenu').querySelectorAll('button:not([disabled])')];
    const i = bs.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); bs[(i + 1) % bs.length]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); bs[(i - 1 + bs.length) % bs.length]?.focus(); }
    else if (e.key === 'Escape') { e.preventDefault(); closeMenu(); $('#noteList').focus(); }
  });
  document.addEventListener('mousedown', (e) => { if (!e.target.closest('#ctxMenu')) closeMenu(); });
  window.addEventListener('blur', closeMenu);
  $('#moveList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-dest]');
    if (!b || b.disabled) return;
    const { kind, path } = $('#movePicker').dataset;
    closeMovePicker();
    moveItem(kind, path, b.dataset.dest);
  });
  $('#movePicker').addEventListener('keydown', (e) => {
    const bs = [...$('#moveList').querySelectorAll('button:not([disabled])')];
    const i = bs.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); bs[Math.min(bs.length - 1, i + 1)]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); bs[Math.max(0, i - 1)]?.focus(); }
    else if (e.key === 'Escape') { e.preventDefault(); closeMovePicker(); }
  });
  $('#movePicker').addEventListener('mousedown', (e) => { if (e.target.id === 'movePicker') closeMovePicker(); });
}

async function followLink(target) {
  const path = resolveTitle(target);
  if (path) return openNote(path);
  await newNote(target.split('/').pop());
}

// ---------------------------------------------------------------- [[ autocomplete
const ac = { open: false, items: [], sel: 0, start: 0 };

function updateAutocomplete() {
  const pos = editor.head;
  const before = editor.textBefore(200);
  const m = /\[\[([^\[\]\n|#]*)$/.exec(before);
  if (!m || editor.selectionStart !== editor.selectionEnd || !editor.hasFocus) return closeAutocomplete();
  const query = m[1].toLowerCase();
  ac.start = pos - m[1].length;
  const items = state.notes
    .filter((n) => n.path !== state.current?.path && n.title.toLowerCase().includes(query))
    .sort((a, b) => a.title.toLowerCase().indexOf(query) - b.title.toLowerCase().indexOf(query))
    .slice(0, 8)
    .map((n) => ({ title: n.title }));
  if (m[1].trim() && !items.some((i) => i.title.toLowerCase() === query.trim())) items.push({ title: m[1].trim(), create: true });
  if (!items.length) return closeAutocomplete();
  ac.items = items;
  ac.sel = Math.min(ac.sel, items.length - 1);
  ac.open = true;
  const box = $('#autocomplete');
  box.innerHTML = items.map((it, i) => `<button class="ac-item ${i === ac.sel ? 'sel' : ''}" data-i="${i}">${it.create ? `<span class="new">New note:</span> ${esc(it.title)}` : esc(it.title)}</button>`).join('');
  const c = editor.coordsAt(ac.start) || editor.coordsAt(pos) || { left: 40, bottom: 120 };
  box.style.left = Math.max(8, Math.min(c.left, innerWidth - 260)) + 'px';
  box.style.top = c.bottom + 4 + 'px';
  box.hidden = false;
}

function acKeydown(e) {
  if (!ac.open) return false;
  if (e.key === 'ArrowDown') { e.preventDefault(); ac.sel = (ac.sel + 1) % ac.items.length; updateAutocomplete(); return true; }
  if (e.key === 'ArrowUp') { e.preventDefault(); ac.sel = (ac.sel - 1 + ac.items.length) % ac.items.length; updateAutocomplete(); return true; }
  if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pickAutocomplete(ac.sel); return true; }
  if (e.key === 'Escape') { e.preventDefault(); closeAutocomplete(); return true; }
  return false;
}

function closeAutocomplete() {
  ac.open = false;
  ac.sel = 0;
  $('#autocomplete').hidden = true;
}

function pickAutocomplete(i) {
  const it = ac.items[i];
  if (!it) return;
  const pos = editor.head;
  const close = editor.textAfter(2) === ']]' ? '' : ']]';
  const end = ac.start + it.title.length;
  closeAutocomplete();
  // Cursor lands after the closing brackets, so typing carries on after the link.
  editor.replace(ac.start, pos + (close ? 0 : 2), `${it.title}${close || ']]'}`, end + 2);
}

// ---------------------------------------------------------------- pins
async function togglePin(path = state.current?.path) {
  if (!path) return toast('Open a note first.', { error: true });
  const on = !state.pinned.includes(path);
  const name = baseName(path);
  state.pinned = on ? [...state.pinned, path] : state.pinned.filter((p) => p !== path);
  renderSidebar();
  if (state.current) renderNoteChrome();
  try {
    state.pinned = (await api('POST', '/api/pin', { path, pinned: on })).pinned;
    toast(on ? `Pinned “${name}” to the top.` : `Unpinned “${name}”.`, { ms: 2600 });
  } catch (e) {
    fail(e);
    await loadVault().catch(() => {});
  }
  renderSidebar();
  if (state.current) renderNoteChrome();
}

// ---------------------------------------------------------------- pictures: paste, drop, insert
/** Save pictures into the notes folder (attachments/) and put ordinary Markdown image links in the note at `pos`. */
async function addImages(files, pos, source = 'insert') {
  if (!state.current) return toast('Open a note first.', { error: true });
  const path = state.current.path;
  const links = [];
  for (const f of files) {
    try {
      const res = await fetch(`/api/attachment?${q({ note: path, name: f.name || '' })}`, { method: 'POST', headers: { 'content-type': f.type || 'application/octet-stream' }, body: f });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `Could not save the image (${res.status})`);
      links.push(j.markdown);
    } catch (e) { toast(`${f.name || 'Image'}: ${e.message}`, { error: true, ms: 7000 }); }
  }
  if (!links.length || state.current?.path !== path) return;
  editor.insertBlock(pos ?? editor.head, links.join('\n\n'));
  editor.focus();
  if (source === 'paste' || source === 'drop') toast(links.length > 1 ? `Added ${links.length} pictures to the note.` : 'Picture added. It is saved in the attachments folder next to your notes.', { ms: 3200 });
}
function pickImages() {
  if (!state.current) return toast('Open a note first.', { error: true });
  const input = $('#imagePicker');
  input.value = '';
  input.onchange = () => { const files = [...input.files]; if (files.length) addImages(files, editor.head, 'insert'); };
  input.click();
}
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
function bindFileDrops() {
  // Dropping a file anywhere must never navigate the window to it. Over the note it becomes a picture.
  const sc = $('#scroller');
  let depth = 0;
  const off = () => { depth = 0; sc.classList.remove('drop-files'); };
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  sc.addEventListener('dragenter', (e) => { if (hasFiles(e)) { depth++; sc.classList.add('drop-files'); } });
  sc.addEventListener('dragleave', (e) => { if (hasFiles(e) && --depth <= 0) off(); });
  window.addEventListener('drop', (e) => {
    off();
    if (!hasFiles(e)) return;
    e.preventDefault();
    const files = [...e.dataTransfer.files];
    const inNote = !!e.target.closest?.('#scroller') && !$('#noteView').hidden;
    // The editor's own handler already ran for drops on the text; this catches the page margins around it.
    if (inNote && !e.target.closest('#editor') && files.some((f) => /^image\//.test(f.type))) addImages(files.filter((f) => /^image\//.test(f.type)), editor.view.state.doc.length, 'drop');
    else if (!files.some((f) => /^image\//.test(f.type))) toast('Only pictures can be dropped into a note (PNG, JPEG, GIF, WebP, AVIF or SVG).', { error: true });
  });
}

// ---------------------------------------------------------------- version history
const WHEN = { today: new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }), other: new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }), year: new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) };
function when(at) {
  const d = new Date(at), now = new Date();
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  if (diff === 0) return `Today, ${WHEN.today.format(d)}`;
  if (diff === 1) return `Yesterday, ${WHEN.today.format(d)}`;
  return (d.getFullYear() === now.getFullYear() ? WHEN.other : WHEN.year).format(d);
}

async function openHistory(path = state.current?.path) {
  if (!path) return toast('Open a note first.', { error: true });
  if (state.current?.path !== path) await openNote(path);
  await flushSave();
  try {
    const r = await api('GET', `/api/history?${q({ path })}`);
    state.history = { path, versions: r.versions, sel: r.versions[0]?.id || 'current', mode: 'changes', data: null };
    show('history');
    await selectVersion(state.history.sel);
  } catch (e) { fail(e); }
}

async function selectVersion(id) {
  const h = state.history;
  if (!h) return;
  h.sel = id;
  h.data = null;
  renderHistory();
  if (id === 'current') return;
  try {
    const d = await api('GET', `/api/history/version?${q({ path: h.path, id })}`);
    if (state.history === h && h.sel === id) { h.data = d; renderHistory(); }
  } catch (e) { fail(e); }
}

function renderHistory() {
  const h = state.history;
  const el = $('#historyView');
  if (!h) { el.innerHTML = ''; return; }
  const title = baseName(h.path);
  const list = h.versions.map((v) => `
    <button class="hist-item ${h.sel === v.id ? 'on' : ''}" data-version="${v.id}" role="option" aria-selected="${h.sel === v.id}">
      <span class="when">${esc(when(v.at))}</span>
      <span class="what">${esc(v.preview || 'Empty')}</span>
      <span class="size">${v.words} word${v.words === 1 ? '' : 's'}</span>
    </button>`).join('');
  let detail;
  if (h.sel === 'current') {
    detail = `<div class="hist-note"><b>This is the note as it is now.</b>
      <p>Phyllon keeps earlier versions for you as you write: one when you first change a note, then about one every five minutes you keep writing, thinned out over time. They are stored on this Mac, not in your notes folder.</p>
      <p>Pick a version on the left to see what changed, read it, or bring it back. Restoring never loses anything: the text you have now is kept as a version too.</p>
      <button class="btn" data-hist-snapshot>Save a version now</button></div>`;
  } else if (!h.data) detail = '<div class="hist-note muted">Loading…</div>';
  else {
    const d = h.data;
    const same = !d.stats.added && !d.stats.removed;
    detail = `
      <div class="hist-tools">
        <div class="seg mini-seg" role="group" aria-label="View">
          <button data-hist-mode="changes" class="${h.mode === 'changes' ? 'on' : ''}">Changes</button>
          <button data-hist-mode="preview" class="${h.mode === 'preview' ? 'on' : ''}">Version</button>
        </div>
        <span class="hist-stat">${same ? 'Same as the current note' : `Since then: <span class="stat-add">+${d.stats.added}</span> <span class="stat-del">−${d.stats.removed}</span> lines`}</span>
        <span class="spacer"></span>
        <button class="btn primary" data-hist-restore="${esc(d.id)}" ${same ? 'disabled title="Nothing to restore: it is the same text"' : ''}>Restore this version</button>
      </div>
      ${h.mode === 'changes'
        ? `<p class="hist-legend">${same ? 'Nothing has changed since this version.' : '<span class="stat-add">Green</span> was added after this version, <span class="stat-del">red</span> was taken out. Restoring undoes both.'}</p><div class="diff hist-diff">${same ? '' : diffHtml(d.ops, -1)}</div>`
        : `<div class="hist-preview md">${render(d.content) || '<p class="muted">This version is empty.</p>'}</div>`}`;
  }
  el.innerHTML = `
    <div class="hist">
      <div class="hist-head">
        <button class="btn" data-hist-close>← Back to note</button>
        <h2>Version history</h2><span class="hist-title">“${esc(title)}”</span>
      </div>
      <div class="hist-body">
        <div class="hist-list" role="listbox" aria-label="Versions">
          <button class="hist-item current ${h.sel === 'current' ? 'on' : ''}" data-version="current" role="option" aria-selected="${h.sel === 'current'}"><span class="when">Current</span><span class="what">${esc(title)}</span><span class="size">now</span></button>
          ${list || '<p class="muted hist-empty">No earlier versions yet. The first one appears the first time you change this note.</p>'}
        </div>
        <div class="hist-detail">${detail}</div>
      </div>
    </div>`;
}

async function restoreVersion(id) {
  const h = state.history;
  if (!h) return;
  await flushSave();
  try {
    const r = await api('POST', '/api/history/restore', { path: h.path, id });
    const at = r.restoredAt;
    if (state.current?.path === h.path) {
      Object.assign(state.current, { mtime: r.mtime, content: r.content, tags: r.tags });
      state.dirty = false;
      editor.value = r.content;
      editor.refresh();
    }
    show('note');
    await loadVault();
    await refreshMeta();
    setSaveState('Restored');
    scheduleToc();
    toast(`Restored the version from ${when(at)}.`, { action: 'Undo', ms: 14000, onAction: async () => {
      try {
        const u = await api('POST', '/api/history/restore', { path: h.path, id: r.undoId });
        if (state.current?.path === h.path) { Object.assign(state.current, { mtime: u.mtime, content: u.content, tags: u.tags }); state.dirty = false; editor.value = u.content; editor.refresh(); }
        await loadVault(); await refreshMeta(); scheduleToc();
        toast('Back to what you had.', { ms: 2600 });
      } catch (e) { fail(e); }
    } });
  } catch (e) { fail(e); }
}

function closeHistory() {
  state.history = null;
  show(state.current ? 'note' : 'empty');
}

// ---------------------------------------------------------------- PDF export
async function exportPdf(path = state.current?.path) {
  if (!path) return toast('Open a note first.', { error: true });
  if (state.current?.path !== path) await openNote(path);
  await flushSave();
  const n = window.phyllonNative;
  const title = state.current.title;
  if (!n?.exportPdf) { // in a browser: the printable page opens and the print dialog offers "Save as PDF"
    window.open(`/export?${q({ path, print: '1' })}`, '_blank', 'noopener');
    return;
  }
  try {
    const r = await n.exportPdf({ path, title });
    if (!r || r.canceled) return;
    if (!r.ok) return toast(`Could not export: ${r.error}`, { error: true, ms: 8000 });
    toast(`Saved “${r.name}”.`, { action: 'Show in Finder', onAction: () => n.showFile(r.file), ms: 10000 });
  } catch (e) { fail(e); }
}

// ---------------------------------------------------------------- graph
const gui = { mode: localStorage.getItem('phyllon-graph-mode') || 'local', depth: Number(localStorage.getItem('phyllon-graph-depth')) || 1, tag: '', folder: '', hideOrphans: false, data: null, view: null };

async function openGraph({ mode, path } = {}) {
  await flushSave().catch(() => {});
  if (path && state.current?.path !== path) await openNote(path);
  if (mode) gui.mode = mode;
  if (gui.mode === 'local' && !state.current) gui.mode = 'all';
  try { gui.data = await api('GET', '/api/graph'); } catch (e) { return fail(e); }
  show('graph');
  if (!gui.view) gui.view = createGraphView($('#graphStage'), { onOpen: (id) => { show('note'); openNote(id); } });
  renderGraphBar();
  applyGraph({ fresh: true });
  window.phyllonGraph = gui.view;
}

function graphSubset() {
  const cur = state.current?.path || null;
  let g = gui.data;
  if (gui.mode === 'local' && cur) g = neighborhood(g, cur, gui.depth);
  const full = g;
  g = filterGraph(g, { tag: gui.tag, folder: gui.folder, hideOrphans: gui.hideOrphans && gui.mode !== 'local' });
  if (cur && gui.mode === 'local' && !g.nodes.some((n) => n.id === cur)) { const me = full.nodes.find((n) => n.id === cur); if (me) g = { nodes: [me, ...g.nodes], edges: g.edges }; }
  return g;
}

function applyGraph({ fresh = false } = {}) {
  if (!gui.view || !gui.data) return;
  const g = graphSubset();
  gui.view.setData(g, { current: state.current?.path || null, keep: !fresh });
  const count = $('#graphCount');
  if (count) count.textContent = `${g.nodes.length} note${g.nodes.length === 1 ? '' : 's'} · ${g.edges.length} link${g.edges.length === 1 ? '' : 's'}`;
  const stage = $('#graphStage');
  stage.querySelector('.graph-empty')?.remove();
  let msg = '';
  if (!g.nodes.length) msg = gui.data.nodes.length ? 'No notes match these filters.' : 'No notes yet. Links between notes appear here.';
  else if (gui.mode === 'local' && g.nodes.length === 1 && !g.edges.length) msg = 'This note has no links yet. Type [[ in it to link another note, or switch to All notes.';
  if (msg) stage.insertAdjacentHTML('beforeend', `<div class="graph-empty">${esc(msg)}</div>`);
}

function renderGraphBar() {
  const tags = state.tags.map((t) => t.tag);
  const opt = (v, label, cur) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(label)}</option>`;
  $('#graphBar').innerHTML = `
    <div class="seg mini-seg" role="group" aria-label="Which notes">
      <button data-graph-mode="local" class="${gui.mode === 'local' ? 'on' : ''}" ${state.current ? '' : 'disabled'} title="This note and the notes linked to it">This note</button>
      <button data-graph-mode="all" class="${gui.mode === 'all' ? 'on' : ''}" title="Every note in the folder">All notes</button>
    </div>
    ${gui.mode === 'local' ? `<div class="seg mini-seg" role="group" aria-label="How far"><button data-graph-depth="1" class="${gui.depth === 1 ? 'on' : ''}" title="Direct links only">1 link</button><button data-graph-depth="2" class="${gui.depth === 2 ? 'on' : ''}" title="Links of links">2 links</button></div>` : ''}
    <label class="graph-sel"><select id="graphTag" aria-label="Filter by tag">${opt('', 'Any tag', gui.tag)}${tags.map((t) => opt(t, `#${t}`, gui.tag)).join('')}</select></label>
    <label class="graph-sel"><select id="graphFolder" aria-label="Filter by folder">${opt('', 'Any folder', gui.folder)}${state.folders.map((f) => opt(f, f, gui.folder)).join('')}</select></label>
    ${gui.mode === 'all' ? `<label class="check graph-check"><input type="checkbox" id="graphOrphans" ${gui.hideOrphans ? 'checked' : ''}> <span>Hide unlinked</span></label>` : ''}
    <span class="spacer"></span>
    <span class="graph-count" id="graphCount"></span>
    <button class="mini" data-graph-fit title="Fit everything in view (double-click the background too)">Fit</button>
    <button class="btn" data-graph-close>Close</button>`;
}

function closeGraph() { show(state.current ? 'note' : 'empty'); }

// ---------------------------------------------------------------- AI status + settings
async function loadAI() {
  state.ai = await api('GET', '/api/ai/status');
  const a = state.ai;
  const pill = aiPill(a);
  for (const btn of [$('#aiStatusBtn')]) {
    btn.classList.toggle('on', pill.tone === 'on');
    btn.classList.toggle('off', pill.tone !== 'on');
    btn.classList.toggle('bad', pill.tone === 'bad');
    $('.label', btn).textContent = pill.label;
    btn.title = a.configured ? 'Claude is ready. Click to review what it may do.' : 'Claude is not ready: click to set it up';
  }
  $('#agentBar').classList.toggle('locked', !a.configured);
  if ($('#onboarding') && !$('#onboarding').hidden) renderOnboarding();
}

/** The AI status was clicked: Claude Code gets the setup screen, an API key or mock gets the settings. */
function openAI() {
  if (state.ai.usesClaudeCode && !state.ai.pinned && state.ai.choice === 'claude-code') openOnboarding();
  else openSettings(null, null, 'ai');
}

// ---------------------------------------------------------------- Claude onboarding (setup + consent)
const ob = { busy: false, logins: [], searching: false, note: '', noteTone: 'on', askFolder: false };

function openOnboarding() {
  closeSettings();
  Object.assign(ob, { busy: false, note: '', askFolder: false });
  $('#onboarding').hidden = false;
  renderOnboarding();
  recheckClaude({ discover: true });
}
function closeOnboarding() { $('#onboarding').hidden = true; }

function renderOnboarding() {
  ob.native = !!window.phyllonNative?.pickFolder;
  $('#onboardingBody').innerHTML = onboardingHtml(state.ai, ob);
  const input = $('#obFolder');
  if (input) input.focus();
}

async function recheckClaude({ discover = false, note } = {}) {
  ob.busy = true;
  if (note !== undefined) ob.note = note;
  renderOnboarding();
  try {
    state.ai = await api('POST', '/api/ai/check');
    await loadAI();
    const c = state.ai.claude;
    if (discover && c?.installed && c.loggedIn === false) {
      ob.searching = true;
      renderOnboarding();
      ob.logins = (await api('POST', '/api/ai/discover').catch(() => ({ logins: [] }))).logins;
      ob.searching = false;
    }
  } catch (e) { ob.note = e.message; ob.noteTone = 'off'; }
  ob.busy = false;
  renderOnboarding();
  renderPanel();
}

async function useConfigFolder(dir) {
  try {
    await api('PUT', '/api/ai/settings', { claudeConfigDir: dir });
    ob.askFolder = false;
    await recheckClaude({ note: '' });
    const c = state.ai.claude;
    Object.assign(ob, c?.loggedIn ? { note: `Logged in with the Claude Code login in ${dir}.`, noteTone: 'on' } : { note: `No Claude Code login found in ${dir}. Pick another folder or log in with the Terminal button.`, noteTone: 'off' });
    renderOnboarding();
  } catch (e) { fail(e); }
}

async function onboardingClick(act, el) {
  if (act === 'check') return recheckClaude({ discover: true, note: '' });
  if (act === 'later') { localStorage.setItem('phyllon-ai-later', '1'); return closeOnboarding(); }
  if (act === 'done') return closeOnboarding();
  if (act === 'api') return openSettings(null, 'api');
  if (act === 'advanced') { closeOnboarding(); return openSettings(null, 'claude-code'); }
  if (act === 'use-login') return useConfigFolder(el.dataset.dir);
  if (act === 'folder-save') return useConfigFolder($('#obFolder').value.trim());
  if (act === 'folder') {
    const dir = window.phyllonNative?.pickFolder ? await window.phyllonNative.pickFolder() : null;
    if (dir) return useConfigFolder(dir);
    if (!window.phyllonNative?.pickFolder) { ob.askFolder = true; renderOnboarding(); }
    return;
  }
  if (act === 'terminal') {
    try {
      const r = await api('POST', '/api/ai/login-terminal', {});
      Object.assign(ob, { note: r.opened ? 'Terminal opened. Finish logging in there, then come back: Phyllon checks again when you return.' : `Run this in a terminal, then press Check again: ${r.command}`, noteTone: 'on' });
      renderOnboarding();
    } catch (e) { fail(e); }
    return;
  }
  if (act === 'allow') {
    try {
      if (state.ai.choice !== 'claude-code') await api('PUT', '/api/ai/settings', { provider: 'claude-code' });
      state.ai = await api('POST', '/api/ai/consent', { granted: true });
      localStorage.removeItem('phyllon-ai-later');
      await loadAI();
      renderPanel();
      closeOnboarding();
      toast(state.ai.configured ? 'Claude Code is on. Agents run in a scratch copy and you review every change.' : (state.ai.claude?.problem || 'Allowed, but Claude Code is not ready yet.'));
    } catch (e) { fail(e); }
    return;
  }
  if (act === 'revoke') {
    try {
      state.ai = await api('POST', '/api/ai/consent', { granted: false });
      await loadAI();
      renderPanel();
      Object.assign(ob, { note: 'Permission taken back. Agents are off until you allow Claude Code again.', noteTone: 'off' });
      renderOnboarding();
    } catch (e) { fail(e); }
  }
}

function renderAiSettings(reason, choice) {
  const a = state.ai;
  choice = choice || a.choice || 'claude-code';
  const mock = a.provider === 'mock';
  const env = a.keySource === 'env';
  const c = a.claude;
  let status;
  if (reason) status = { ok: false, text: reason };
  else if (mock) status = { ok: true, text: 'Running with the mock AI provider (for tests and demos). Nothing is sent to Anthropic.' };
  else if (choice === 'claude-code' && a.choice === 'claude-code') {
    status = a.configured
      ? { ok: true, text: `Using your Claude Code login${c?.plan ? ` (${esc(c.plan)} plan)` : ''}. Agents run through the claude CLI on this Mac; no API key involved.` }
      : { ok: false, text: c?.problem || (c && !a.consent ? 'Claude Code is ready, but you have not allowed Phyllon to use it yet. Open Claude setup to review and allow it.' : 'Claude Code is not available.') };
  } else if (choice === 'api' && a.choice === 'api') {
    status = a.configured
      ? { ok: true, text: `Connected with an Anthropic API key (${esc(a.model)}). Key from ${env ? 'the ANTHROPIC_API_KEY environment variable' : 'these settings'}. API usage is billed to the key.` }
      : { ok: false, text: 'AI is not set up. Add an Anthropic API key, or switch to Claude Code to use your subscription.' };
  } else status = { ok: false, text: 'Save to switch backend.' };

  const claudeBlock = `
    <div class="field">
      <label>Claude Code</label>
      <div class="cc-status">
        ${c ? `<div><span class="dot ${c.installed ? 'ok' : 'bad'}"></span>${c.installed ? `Installed · ${esc(c.version)} <span class="muted">${esc(c.path)}</span>` : 'Not found'}</div>
        <div><span class="dot ${c.loggedIn === false ? 'bad' : c.installed ? 'ok' : 'idle'}"></span>${c.loggedIn === false ? 'Not logged in' : c.installed ? (c.loggedIn ? `Logged in${c.authMethod ? ` with ${esc(c.authMethod)}` : ''}${c.plan ? ` · ${esc(c.plan)}` : ''}` : 'Login unknown (old CLI)') : 'Not logged in'}</div>` : '<div class="muted">Not checked yet.</div>'}
        <button class="mini" id="setCheck" type="button">Check again</button>
        <button class="mini" id="setOnboard" type="button">Claude setup &amp; permission…</button>
      </div>
      <div class="help">Phyllon runs <code>claude -p</code> headless in a scratch copy of your vault, with file tools only (no shell, no web). Everything it changes comes back as a diff for you to accept.</div>
    </div>
    <div class="field">
      <label for="setClaudeModel">Model</label>
      <input type="text" id="setClaudeModel" value="${esc(a.claudeModel || 'sonnet')}">
      <div class="help">An alias (<code>sonnet</code>, <code>opus</code>, <code>haiku</code>) or a full model id. Leave as <code>sonnet</code> to keep notes cheap on your plan.</div>
    </div>
    <div class="field">
      <label for="setClaudePath">Path to claude (optional)</label>
      <input type="text" id="setClaudePath" value="${esc(a.claudePath || '')}" placeholder="auto-detected: PATH, ~/.local/bin, /opt/homebrew/bin…">
    </div>
    <div class="field">
      <label for="setClaudeConfig">Claude config folder (optional)</label>
      <input type="text" id="setClaudeConfig" value="${esc(a.claudeConfigDir || '')}" placeholder="default: ~/.claude">
      <div class="help">Only if you log in to Claude Code with a custom <code>CLAUDE_CONFIG_DIR</code> (a terminal launches it with that variable, a Dock app does not).</div>
    </div>`;
  const apiBlock = `
    <div class="field">
      <label for="setKey">Anthropic API key</label>
      <input type="password" id="setKey" placeholder="${env ? 'Set by ANTHROPIC_API_KEY' : a.keySource === 'settings' ? '•••••••• saved (type to replace)' : 'sk-ant-…'}" ${env || mock ? 'disabled' : ''} autocomplete="off">
      <div class="help">Optional fallback. Get a key at console.anthropic.com. It is stored in your Phyllon config folder (not in your vault) and billed per request.</div>
    </div>
    <div class="field">
      <label for="setModel">Model</label>
      <input type="text" id="setModel" value="${esc(a.model)}">
    </div>`;
  $('#settingsBody').innerHTML = `
    <div class="status-line ${status.ok ? 'on' : 'off'}">${status.text.startsWith('Using') || status.text.startsWith('Connected') ? status.text : esc(status.text)}</div>
    <div class="field">
      <label>Backend</label>
      <div class="seg-radio">
        <label class="radio"><input type="radio" name="prov" value="claude-code" ${choice === 'claude-code' ? 'checked' : ''} ${a.pinned ? 'disabled' : ''}> <span>Claude Code <em>your subscription</em></span></label>
        <label class="radio"><input type="radio" name="prov" value="api" ${choice === 'api' ? 'checked' : ''} ${a.pinned ? 'disabled' : ''}> <span>Anthropic API key <em>pay per use</em></span></label>
      </div>
    </div>
    ${choice === 'claude-code' ? claudeBlock : apiBlock}
    <div class="field">
      <label for="setEffort">Effort</label>
      <select id="setEffort">${['low', 'medium', 'high', 'xhigh', 'max'].map((e) => `<option ${e === a.effort ? 'selected' : ''}>${e}</option>`).join('')}</select>
      <div class="help">Higher effort thinks longer and costs more. Medium is a good default for notes.</div>
    </div>
    <div class="field">
      <label for="setMax">Agents at once</label>
      <input type="number" id="setMax" min="1" max="8" value="${a.maxConcurrent || 3}" style="width:80px">
      <div class="help">How many agent runs go in parallel; the rest wait their turn.</div>
    </div>
    <div class="field">
      <label class="check"><input type="checkbox" id="setBg" ${a.backgroundAgents ? 'checked' : ''}> <span>Background agent: after you edit a note, ask Claude to suggest tags and links${choice === 'claude-code' ? ' (uses your plan on every pause in typing)' : ''}</span></label>
    </div>
    <div class="modal-actions">
      ${a.keySource === 'settings' && choice === 'api' ? '<button class="btn danger" id="setRemove">Remove key</button>' : ''}
      <span style="flex:1"></span>
      <button class="btn" id="setCancel">Close</button>
      <button class="btn primary" id="setSave">Save</button>
    </div>`;
  setTimeout(() => ($('#setKey') && !$('#setKey').disabled ? $('#setKey') : $('#setClaudeModel') || $('#setModel'))?.focus(), 0);
  $('#setCancel').onclick = closeSettings;
  document.querySelectorAll('input[name=prov]').forEach((r) => (r.onchange = () => openSettings(null, r.value)));
  const ob2 = $('#setOnboard');
  if (ob2) ob2.onclick = openOnboarding;
  const chk = $('#setCheck');
  if (chk) chk.onclick = async () => {
    chk.textContent = 'Checking…';
    try { state.ai = await api('POST', '/api/ai/check'); await loadAI(); openSettings(null, choice); renderPanel(); } catch (e) { fail(e); }
  };
  $('#setSave').onclick = async () => {
    const patch = { effort: $('#setEffort').value, backgroundAgents: $('#setBg').checked, maxConcurrent: Number($('#setMax').value) };
    if (!a.pinned) patch.provider = choice;
    if (choice === 'claude-code') {
      patch.claudeModel = $('#setClaudeModel').value;
      patch.claudePath = $('#setClaudePath').value;
      patch.claudeConfigDir = $('#setClaudeConfig').value;
    } else {
      patch.model = $('#setModel').value;
      const key = $('#setKey').value.trim();
      if (key) patch.apiKey = key;
    }
    try {
      await api('PUT', '/api/ai/settings', patch);
      await loadAI();
      closeSettings();
      toast(state.ai.configured ? 'AI settings saved.' : `Saved. ${choice === 'claude-code' ? (state.ai.claude?.problem || 'Claude Code is not ready.') : 'AI is still not set up: add an API key.'}`);
      renderPanel();
    } catch (e) { fail(e); }
  };
  const rm = $('#setRemove');
  if (rm) rm.onclick = async () => {
    await api('PUT', '/api/ai/settings', { apiKey: '' });
    await loadAI();
    openSettings(null, choice);
    renderPanel();
  };
}
function closeSettings() { $('#settings').hidden = true; }

// ---------------------------------------------------------------- Settings window (notes location, Claude, appearance, shortcuts)
const SECTIONS = [
  ['notes', 'Notes location', '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>'],
  ['ai', 'Claude', '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>'],
  ['look', 'Appearance', '<svg viewBox="0 0 24 24" width="16" height="16"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M12 4a8 8 0 0 0 0 16z" fill="currentColor"/></svg>'],
  ['keys', 'Shortcuts', '<svg viewBox="0 0 24 24" width="16" height="16"><rect x="3" y="6" width="18" height="12" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M7 10h.01M11 10h.01M15 10h.01M8 14h8" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>'],
];
let setSection = 'notes';

/** One Settings window. With no section it opens on "Notes location"; AI callers pass a reason or backend and land on Claude. */
function openSettings(reason, choice, section) {
  $('#onboarding').hidden = true;
  setSection = section || (reason || choice ? 'ai' : 'notes');
  $('#settings').hidden = false;
  $('#setNav').innerHTML = SECTIONS.map(([id, label, icon]) => `<button class="set-tab ${id === setSection ? 'on' : ''}" data-set-section="${id}" role="tab" aria-selected="${id === setSection}">${icon}<span>${label}</span></button>`).join('');
  $('#setTitle').textContent = SECTIONS.find((x) => x[0] === setSection)[1];
  if (setSection === 'ai') return renderAiSettings(reason, choice || state.ai.choice || 'claude-code');
  if (setSection === 'notes') { Object.assign(locState, { first: false, step: 'pick', error: '' }); return renderLocation(); }
  if (setSection === 'look') return renderLook();
  $('#settingsBody').innerHTML = `<p class="muted">Every shortcut in Phyllon. Press <kbd>${mod('/')}</kbd> any time to see this list.</p>${shortcutsHtml()}<div class="modal-actions"><button class="btn" id="setCancel">Close</button></div>`;
  $('#setCancel').onclick = closeSettings;
}

const FONT_SIZES = [['Small', 16], ['Medium', 18], ['Large', 20], ['Extra large', 23]];
function applyFontSize() {
  const px = Number(localStorage.getItem('phyllon-font-size')) || 18;
  document.documentElement.style.setProperty('--note-size', `${px}px`);
}
function renderLook() {
  const theme = localStorage.getItem('phyllon-theme') || 'system';
  const size = Number(localStorage.getItem('phyllon-font-size')) || 18;
  const radio = (name, items, cur) => `<div class="seg-radio wrap">${items.map(([label, v]) => `<label class="radio"><input type="radio" name="${name}" value="${v}" ${String(v) === String(cur) ? 'checked' : ''}> <span>${label}</span></label>`).join('')}</div>`;
  $('#settingsBody').innerHTML = `
    <div class="field"><label>Theme</label>${radio('theme', [['Match my Mac', 'system'], ['Light', 'light'], ['Dark', 'dark']], theme)}</div>
    <div class="field"><label>Text size in notes</label>${radio('fontsize', FONT_SIZES, size)}
      <div class="look-sample" id="lookSample">The quick brown fox jumps over the lazy dog.</div></div>
    <div class="modal-actions"><button class="btn" id="setCancel">Close</button></div>`;
  $('#setCancel').onclick = closeSettings;
  document.querySelectorAll('input[name=theme]').forEach((r) => (r.onchange = () => { localStorage.setItem('phyllon-theme', r.value); applyTheme(); }));
  document.querySelectorAll('input[name=fontsize]').forEach((r) => (r.onchange = () => { localStorage.setItem('phyllon-font-size', r.value); applyFontSize(); editor.view.requestMeasure(); }));
}

// ---------------------------------------------------------------- notes location
const locState = { data: null, first: false, step: 'pick', target: null, option: null, error: '', showPath: false, progress: null, macDir: '' };
const nativeLoc = () => window.phyllonNative?.location;

async function renderLocation() {
  const host = locState.first ? $('#locFirstBody') : $('#settingsBody');
  try { locState.data = await api('GET', '/api/location'); } catch (e) { host.innerHTML = `<div class="status-line off">${esc(e.message)}</div>`; return; }
  if (locState.step === 'confirm') host.innerHTML = confirmHtml({ ...locState.target, mineNotes: locState.data.notes }, locState);
  else if (locState.step === 'progress') host.innerHTML = progressHtml(locState.progress || {}, locState.target);
  else {
    host.innerHTML = pickerHtml(locState.data, { first: locState.first, native: !!nativeLoc(), macDir: locState.macDir, showPath: locState.showPath, error: locState.error });
    if (!locState.first) host.insertAdjacentHTML('beforeend', '<div class="modal-actions"><button class="btn" id="setCancel">Close</button></div>');
    $('#setCancel') && ($('#setCancel').onclick = closeSettings);
  }
}

async function locClick(act, el) {
  const nl = nativeLoc();
  if (act === 'toggle-path') { locState.showPath = !locState.showPath; return renderLocation(); }
  if (act === 'reveal') return window.phyllonNative?.reveal?.('');
  if (act === 'back') { Object.assign(locState, { step: 'pick', error: '' }); return renderLocation(); }
  if (act === 'keep') {
    await nl?.keepFirst?.();
    locState.first = false;
    $('#locFirst').hidden = true;
    maybeOpenClaudeSetup();
    return;
  }
  if (act === 'pick' && nl) {
    const pick = choices(locState.data, locState.macDir).find((c) => c.id === el.dataset.id);
    if (!pick) return;
    if (pick.current && pick.id !== 'other') return toast(`Your notes are already on ${pick.label}.`);
    let dir = pick.dir;
    if (pick.id === 'other') {
      dir = await nl.choose();
      if (!dir) return;
    }
    let info;
    try { info = await api('POST', '/api/location/inspect', { dir }); } catch (e) { return fail(e); }
    const label = pick.id === 'other' ? (info.service === 'other' || info.service === 'mac' ? `“${info.name}”` : info.label) : pick.label;
    locState.target = { id: pick.id, label, dir, inspect: info };
    locState.option = null;
    locState.error = '';
    if (locState.first) return doSwitch('open');
    locState.step = 'confirm';
    return renderLocation();
  }
  if (act === 'go') {
    const picked = document.querySelector('input[name=locopt]:checked');
    return doSwitch(picked?.value || 'open');
  }
}

async function doSwitch(mode) {
  const nl = nativeLoc();
  await flushSave().catch(() => {});
  Object.assign(locState.target, { mode });
  Object.assign(locState, { step: 'progress', progress: mode === 'open' ? { done: 0, total: 0 } : null, error: '' });
  renderLocation();
  const r = await nl.switchTo({ dir: locState.target.dir, mode, label: locState.target.label }).catch((e) => ({ ok: false, error: e.message }));
  if (r && r.ok === false) {
    Object.assign(locState, { step: locState.first ? 'pick' : 'confirm', error: r.error });
    renderLocation();
  }
  // On success the main process reloads this page onto the new folder.
}

function maybeOpenClaudeSetup() {
  if (aiPhase(state.ai) !== 'ready' && state.ai.usesClaudeCode && !state.ai.pinned && state.ai.choice === 'claude-code' && !state.ai.consent && !localStorage.getItem('phyllon-ai-later')) openOnboarding();
}

async function initLocation() {
  const nl = nativeLoc();
  if (!nl) return false;
  const info = await nl.get().catch(() => null);
  if (!info) return false;
  locState.macDir = info.macDir;
  nl.onProgress((p) => { locState.progress = p; if (locState.step === 'progress') renderLocation(); });
  if (info.flash) toast(info.flash, { ms: 7000 });
  if (info.firstRun) {
    Object.assign(locState, { first: true, step: 'pick', error: '' });
    $('#locFirst').hidden = false;
    renderLocation();
    return true;
  }
  return false;
}

function setupCard(what) {
  return `<div class="setup-card">
    <p><strong>Connect Claude</strong> to use ${what}. ${state.ai.choice === 'claude-code' && state.ai.claude?.problem ? esc(state.ai.claude.problem) : 'Everything else in Phyllon works without it.'}</p>
    <button class="btn primary" data-open-settings>Set up AI</button>
  </div>`;
}

// ---------------------------------------------------------------- agents
async function runAgent(action, instruction = '') {
  if (!state.ai.configured && state.ai.usesClaudeCode && !state.ai.pinned && state.ai.choice === 'claude-code') return openOnboarding();
  if (!state.ai.configured) return openSettings(state.ai.choice === 'claude-code' && state.ai.claude?.problem ? state.ai.claude.problem : 'AI is not set up. Connect Claude Code or add an Anthropic API key to run agents.');
  if (!state.current) return toast('Open a note first.', { error: true });
  if (action === 'ask' && !instruction) {
    return openPalette('', { askMode: true });
  }
  await flushSave();
  try {
    const run = await api('POST', '/api/agents/runs', { action, path: state.current.path, instruction });
    state.watchRuns.add(run.id);
    state.runs.unshift(run);
    setTab('agents');
    pollRuns();
  } catch (e) { fail(e); }
}

async function runLocal(action, path, extra) {
  try {
    const run = await api('POST', '/api/agents/runs', { action, path, extra });
    state.watchRuns.add(run.id);
    pollRuns();
  } catch (e) { fail(e); }
}

let pollTimer = null;
function ensurePolling() {
  if (!pollTimer) pollTimer = setTimeout(pollRuns, 700);
}
async function pollRuns() {
  clearTimeout(pollTimer);
  pollTimer = null;
  try {
    const { runs } = await api('GET', '/api/agents/runs');
    const before = new Map(state.runs.map((r) => [r.id, r.status]));
    state.runs = runs;
    for (const r of runs) {
      if (['running', 'queued'].includes(before.get(r.id) ?? 'running') && !['running', 'queued'].includes(r.status) && state.watchRuns.has(r.id)) {
        state.watchRuns.delete(r.id);
        if (r.status === 'ready') {
          if (!state.reviewId) openReview(r.id);
          else toast(`${r.label} is ready to review.`, { action: 'Review', onAction: () => openReview(r.id) });
        } else if (r.status === 'failed') toast(`${r.label} failed: ${r.error}`, { error: true, ms: 8000 });
        else if (r.status === 'done') toast(`${r.label}: ${r.summary || 'no changes proposed.'}`);
      }
    }
    // Logs of finished runs are loaded once when opened; live runs carry their events in the list.
    for (const id of state.openLogs) {
      const r = runs.find((x) => x.id === id);
      if (r && !['running', 'queued'].includes(r.status) && !state.logCache[id]) {
        state.logCache[id] = (await api('GET', `/api/agents/runs/${id}`).catch(() => null))?.events || [];
      }
    }
    renderRunCount();
    if (state.tab === 'agents') renderAgents();
    if (state.reviewId) renderReview();
    if (state.current?.suggestions?.status === 'pending') await refreshMeta();
  } catch {}
  const busy = state.runs.some((r) => r.status === 'running' || r.status === 'queued') || state.current?.suggestions?.status === 'pending';
  if (busy) ensurePolling();
}

function renderRunCount() {
  const n = state.runs.filter((r) => r.status === 'running' || r.status === 'queued' || r.status === 'ready').length;
  $('#runCount').textContent = n ? n : '';
  const here = state.current ? state.runs.filter((r) => r.path === state.current.path && (r.status === 'running' || r.status === 'queued')).length : 0;
  const label = $('.agent-bar-label');
  if (label) label.innerHTML = here ? `<span class="spinner"></span> ${here} working` : '✦ Claude';
}

const ago = (t) => {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString();
};
const statusLabel = { queued: 'waiting', cancelled: 'stopped', running: 'working', ready: 'needs review', applied: 'applied', rejected: 'rejected', partial: 'partly applied', failed: 'failed', done: 'no changes' };

function eventsHtml(events) {
  if (!events?.length) return '<div class="ev muted">Starting…</div>';
  return events.map((e) => e.kind === 'tool' ? `<div class="ev tool">› ${esc(e.text)}</div>`
    : e.kind === 'status' ? `<div class="ev status">${esc(e.text)}</div>`
    : `<div class="ev text">${esc(e.text)}</div>`).join('');
}

function renderAgents() {
  const el = $('#panelAgents');
  const here = state.current?.path;
  const all = state.runs;
  const runs = state.scope === 'note' && here ? all.filter((r) => r.path === here) : all;
  const live = all.filter((r) => r.status === 'running' || r.status === 'queued');
  // Re-rendering replaces the buttons under the cursor and swallows clicks, so while the structure is
  // unchanged (the common case: a run streaming text) only the live text is patched in place.
  const sig = JSON.stringify([state.scope, state.ai.configured, state.reviewId, here, runs.map((r) => [r.id, r.status, r.summary, r.error, state.openLogs.has(r.id), !!state.logCache[r.id], ago(r.createdAt)]), live.length]);
  if (el.dataset.sig === sig) {
    for (const r of runs) {
      const card = el.querySelector(`.run[data-run="${r.id}"]`);
      if (!card) continue;
      const line = card.querySelector('.live-line');
      if (line) line.textContent = r.activity || 'Starting…';
      const log = card.querySelector('.ev-log');
      if (log) {
        const stick = log.scrollTop + log.clientHeight >= log.scrollHeight - 30;
        log.innerHTML = eventsHtml(r.status === 'running' || r.status === 'queued' ? r.events : state.logCache[r.id]);
        if (stick) log.scrollTop = log.scrollHeight;
      }
    }
    return;
  }
  el.dataset.sig = sig;
  const logScroll = new Map([...el.querySelectorAll('.ev-log')].map((n) => [n.dataset.log, n.scrollTop]));
  el.innerHTML = `
    ${state.ai.configured ? '' : setupCard('Claude')}
    <p class="help-line">Claude's work on your notes shows up here. Every run proposes changes, and nothing is saved until you accept them.</p>
    <div class="agents-head">
      <h3>Activity${live.length ? ` · ${live.length} running` : ''}</h3>
      <div class="seg mini-seg" role="group" aria-label="Scope">
        <button data-scope="note" class="${state.scope === 'note' ? 'on' : ''}">This note</button>
        <button data-scope="vault" class="${state.scope === 'vault' ? 'on' : ''}">All notes</button>
      </div>
    </div>
    ${runs.length ? runs.map((r) => {
      const isLive = r.status === 'running' || r.status === 'queued';
      const open = state.openLogs.has(r.id);
      const events = isLive ? r.events : state.logCache[r.id];
      return `
      <div class="run ${state.reviewId === r.id ? 'active' : ''}" data-run="${r.id}" tabindex="0">
        <div class="top"><b>✦ ${esc(r.label)}</b><span class="pill ${r.status}">${r.status === 'running' ? '<span class="spinner"></span> ' : ''}${statusLabel[r.status] || r.status}</span></div>
        <div class="meta">${esc(r.path.replace(/\.md$/, ''))} · ${ago(r.createdAt)}${r.source === 'chat' ? ' · from chat' : ''}</div>
        ${r.instruction ? `<div class="meta">“${esc(r.instruction)}”</div>` : ''}
        ${r.status === 'running' && !open ? `<div class="live-line">${esc(r.activity || 'Starting…')}</div>` : ''}
        ${r.summary ? `<div class="sum">${esc(r.summary)}</div>` : ''}
        ${r.error ? `<div class="err">${esc(r.error)}</div>` : ''}
        <div class="run-actions">
          ${isLive ? `<button class="mini" data-cancel="${r.id}">Stop</button>` : ''}
          <button class="mini" data-log="${r.id}">${open ? 'Hide activity' : 'Activity'}</button>
        </div>
        ${open ? `<div class="ev-log" data-log="${r.id}">${eventsHtml(events)}</div>` : ''}
      </div>`;
    }).join('') : `<div class="empty-state"><p><b>${all.length ? 'Nothing for this note yet.' : 'Nothing yet.'}</b></p><p class="muted">Open a note and use the <b>✦ Claude</b> buttons at the bottom (Continue, Rewrite, Summarize…), or press <kbd>${isMac ? '⌘' : 'Ctrl+'}K</kbd> and describe what you want. Switch to <b>All notes</b> to see work on other notes.</p></div>`}`;
  for (const n of el.querySelectorAll('.ev-log')) {
    const prev = logScroll.get(n.dataset.log);
    n.scrollTop = prev != null && prev + n.clientHeight < n.scrollHeight - 30 ? prev : n.scrollHeight;
  }
}

async function toggleLog(id) {
  if (state.openLogs.has(id)) state.openLogs.delete(id);
  else {
    state.openLogs.add(id);
    const r = state.runs.find((x) => x.id === id);
    if (r && !['running', 'queued'].includes(r.status) && !state.logCache[id]) state.logCache[id] = (await api('GET', `/api/agents/runs/${id}`).catch(() => null))?.events || [];
  }
  renderAgents();
}

async function cancelRun(id) {
  try {
    const r = await api('POST', `/api/agents/runs/${id}/cancel`);
    state.runs = state.runs.map((x) => (x.id === id ? r : x));
    renderRunCount();
    renderAgents();
  } catch (e) { fail(e); }
}

// ---------------------------------------------------------------- review (diff)
async function openReview(id) {
  await flushSave();
  state.reviewId = id;
  history.pushState(null, '', `#/review/${id}`);
  const run = state.runs.find((r) => r.id === id) || (await api('GET', `/api/agents/runs/${id}`).catch(() => null));
  if (!run) { toast('Run not found', { error: true }); return; }
  if (!state.runs.find((r) => r.id === id)) state.runs.unshift(run);
  show('review');
  renderReview();
  if (state.tab === 'agents') renderAgents();
}

function closeReview() {
  state.reviewId = null;
  if (state.current) {
    history.pushState(null, '', `#/note/${encodeURIComponent(state.current.path)}`);
    show('note');
    refreshMeta();
  } else show('empty');
  if (state.tab === 'agents') renderAgents();
}

function diffHtml(ops, ci) {
  const out = [];
  const CONTEXT = 3;
  let i = 0;
  while (i < ops.length) {
    if (ops[i].type !== 'eq') {
      const o = ops[i];
      out.push(`<div class="l ${o.type}"><span class="g">${o.type === 'add' ? '+' : '−'}</span><span class="c">${esc(o.text) || ' '}</span></div>`);
      i++;
      continue;
    }
    let j = i;
    while (j < ops.length && ops[j].type === 'eq') j++;
    const run = ops.slice(i, j);
    const head = i === 0 ? 0 : CONTEXT;
    const tail = j === ops.length ? 0 : CONTEXT;
    if (run.length > head + tail + 2) {
      run.slice(0, head).forEach((o) => out.push(eqLine(o)));
      const hidden = run.slice(head, run.length - tail);
      out.push(`<button class="fold" data-fold="${ci}:${i + head}:${hidden.length}">⋯ ${hidden.length} unchanged line${hidden.length > 1 ? 's' : ''}</button>`);
      run.slice(run.length - tail).forEach((o) => out.push(eqLine(o)));
    } else run.forEach((o) => out.push(eqLine(o)));
    i = j;
  }
  return out.join('');
}
const eqLine = (o) => `<div class="l"><span class="g"></span><span class="c">${esc(o.text) || ' '}</span></div>`;

function renderReview() {
  const run = state.runs.find((r) => r.id === state.reviewId);
  const el = $('#reviewView');
  if (!run) { el.innerHTML = ''; return; }
  const pending = run.changes.some((c) => c.status === 'pending' || c.status === 'conflict');
  el.innerHTML = `
    <div class="review">
      <div class="review-head">
        <button class="btn" data-review-close>← Back to note</button>
        <h2>✦ ${esc(run.label)}</h2>
        <span class="pill ${run.status}">${run.status === 'running' ? '<span class="spinner"></span> ' : ''}${statusLabel[run.status] || run.status}</span>
      </div>
      <p class="review-sub">Agent workspace: <a class="wikilink" data-target="${esc(run.path.replace(/\.md$/, ''))}">${esc(run.path.replace(/\.md$/, ''))}</a>${run.instruction ? ` · “${esc(run.instruction)}”` : ''} · ${ago(run.createdAt)}</p>
      ${run.status === 'running' ? '<div class="review-summary"><span class="spinner"></span> The agent is reading the note and preparing changes…</div>' : ''}
      ${run.error ? `<div class="review-summary" style="background:var(--del-bg);color:var(--del-fg)">${esc(run.error)}</div>` : ''}
      ${run.summary ? `<div class="review-summary"><b>Agent:</b> ${esc(run.summary)}</div>` : ''}
      ${run.changes.length && pending ? `
        <div class="review-actions" style="margin-bottom:16px">
          <button class="btn primary" data-decide="all:accept">Accept all</button>
          <button class="btn danger" data-decide="all:reject">Reject all</button>
          <span class="muted" style="align-self:center">${run.changes.length} change${run.changes.length > 1 ? 's' : ''} proposed</span>
        </div>` : ''}
      ${run.changes.map((c, i) => `
        <div class="change" data-change="${i}">
          <div class="change-head">
            <span class="pill">${c.action === 'create' ? 'new note' : 'edit'}</span>
            <span class="p">${esc(c.path)}</span>
            <span class="stat-add">+${c.stats.added}</span><span class="stat-del">−${c.stats.removed}</span>
            ${c.status === 'pending' || c.status === 'conflict'
              ? `<button class="btn" data-decide="${i}:reject">Reject</button><button class="btn primary" data-decide="${i}:accept">Accept</button>`
              : `<span class="pill ${c.status}">${c.status}</span>`}
          </div>
          ${c.status === 'conflict' ? `<div class="conflict-note"><span>${c.action === 'create' ? 'A note with this name now exists.' : 'This note changed after the agent read it.'} Accepting will overwrite it.</span><button class="btn" data-decide="${i}:force">Apply anyway</button></div>` : ''}
          <div class="diff">${diffHtml(c.ops, i)}</div>
        </div>`).join('')}
    </div>`;
}

async function decide(spec) {
  const [idx, what] = spec.split(':');
  const run = state.runs.find((r) => r.id === state.reviewId);
  if (!run) return;
  try {
    const updated = await api('POST', `/api/agents/runs/${run.id}/changes/${idx}/${what === 'force' ? 'accept' : what}`, { force: what === 'force' });
    Object.assign(run, updated);
    renderReview();
    renderRunCount();
    if (state.tab === 'agents') renderAgents();
    const conflicts = updated.changes.filter((c) => c.status === 'conflict').length;
    if (conflicts) toast(`${conflicts} change${conflicts > 1 ? 's' : ''} could not be applied cleanly. Review the conflict.`, { error: true });
    if (updated.changes.some((c) => c.status === 'accepted')) {
      await loadVault();
      if (state.current) {
        const changedCurrent = updated.changes.some((c) => c.status === 'accepted' && c.path === state.current.path);
        if (changedCurrent) { state.dirty = false; await refreshMeta(); }
      }
    }
    if (!updated.changes.some((c) => c.status === 'pending' || c.status === 'conflict')) {
      const created = updated.changes.find((c) => c.action === 'create' && c.status === 'accepted');
      toast(updated.status === 'rejected' ? 'Changes rejected. Nothing was written.' : 'Changes applied to your vault.', created ? { action: `Open ${created.path.replace(/\.md$/, '')}`, onAction: () => openNote(created.path) } : {});
    }
  } catch (e) { fail(e); }
}

// ---------------------------------------------------------------- right panel
function setTab(tab) {
  state.tab = tab;
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  $('#panelLinks').hidden = tab !== 'links';
  $('#panelChat').hidden = tab !== 'chat';
  $('#panelAgents').hidden = tab !== 'agents';
  renderPanel();
  if (tab === 'chat') loadChat();
  if (tab === 'agents') pollRuns();
}

function renderPanel() {
  if (state.tab === 'links') renderLinks();
  if (state.tab === 'agents') renderAgents();
  if (state.tab === 'chat') renderChat();
  renderRunCount();
}

function renderLinks() {
  const el = $('#panelLinks');
  const n = state.current;
  if (!n) { el.innerHTML = '<p class="muted">Open a note to see its links.</p>'; return; }
  const ctx = (c) => `<div class="ctx">${esc(c)}</div>`;
  const s = n.suggestions || { status: 'idle', tags: [], links: [] };
  let sug = '';
  if (!state.ai.configured) {
    sug = `<div class="suggest"><div class="head"><span>✦ Suggestions</span></div><p class="muted">Connect Claude to get tag and link suggestions for this note. <button class="mini" data-open-settings>Set up Claude</button></p></div>`;
  } else if (state.ai.backgroundAgents || s.status !== 'idle') {
    const has = s.tags.length || s.links.length;
    sug = `<div class="suggest" id="suggestions">
      <div class="head"><span>✦ Suggestions</span>
        ${s.status === 'pending' ? '<span class="spinner"></span>' : `<button class="mini" data-suggest-refresh title="Ask the background agent now">Refresh</button>`}
        ${has ? '<button class="mini" data-suggest-apply>Review all</button>' : ''}
      </div>
      ${s.status === 'error' ? `<p class="muted">${esc(s.error)}</p>` : ''}
      ${s.links.map((l) => `<div class="sug-link"><span class="t" data-target="${esc(l.title)}">[[${esc(l.title)}]]</span><span class="r">${esc(l.reason)}</span><button class="mini" data-sug-add-link="${esc(l.title)}">Add</button><button class="mini" data-sug-dismiss-link="${esc(l.title)}" title="Dismiss">×</button></div>`).join('')}
      ${s.tags.length ? `<div class="chips" style="padding:4px 6px">${s.tags.map((t) => `<span class="chip agent">#${esc(t)} <button data-sug-add-tag="${esc(t)}" title="Add tag">＋</button><button data-sug-dismiss-tag="${esc(t)}" title="Dismiss">×</button></span>`).join('')}</div>` : ''}
      ${!has && s.status !== 'pending' && s.status !== 'error' ? `<p class="muted">${s.status === 'idle' ? 'Suggestions appear after you edit this note.' : 'Nothing to suggest right now.'}</p>` : ''}
    </div>`;
  }
  el.innerHTML = `
    ${sug}
    <section><h3>Backlinks · ${n.backlinks.length}</h3>
      ${n.backlinks.length ? n.backlinks.map((b) => `<button class="link-card" data-path="${esc(b.path)}"><div class="t">${esc(b.title)}</div>${b.contexts.map(ctx).join('')}</button>`).join('') : '<p class="muted">Nothing links here yet. Type [[ in another note to link to this one.</p>'}
    </section>
    <section><h3>Unlinked mentions · ${n.unlinked.length}</h3>
      ${n.unlinked.length ? n.unlinked.map((b) => `<div class="link-card"><div class="row"><span class="t" data-path="${esc(b.path)}" style="cursor:pointer">${esc(b.title)}</span><button class="mini" data-link-mention="${esc(b.path)}" title="Propose a link in ${esc(b.title)}">Link</button></div>${b.contexts.map(ctx).join('')}</div>`).join('') : '<p class="muted">No other note mentions this title in plain text.</p>'}
    </section>
    <section><h3>Links from this note · ${n.outgoing.length}</h3>
      ${n.outgoing.length ? n.outgoing.map((o) => `<button class="link-card" data-target="${esc(o.target)}"><div class="t" style="${o.path ? '' : 'opacity:.6'}">${esc(o.target)}${o.path ? '' : ' <span class="muted">(new note)</span>'}</div></button>`).join('') : '<p class="muted">Type [[ to link another note.</p>'}
    </section>
    ${n.tasks.length ? `<section><h3>Tasks · ${n.tasks.filter((t) => t.done).length}/${n.tasks.length} done</h3>${n.tasks.map((t) => `<div class="muted" style="padding:2px 10px">${t.done ? '☑' : '☐'} ${esc(t.text)}</div>`).join('')}</section>` : ''}`;
}

// ---------------------------------------------------------------- chat
async function loadChat() {
  if (!state.current) return renderChat();
  const path = state.current.path;
  try {
    const t = await api('GET', `/api/chat?${q({ path })}`);
    if (state.current?.path === path) { state.chat = t; renderChat(); }
  } catch (e) { fail(e); }
}

function renderChat() {
  const el = $('#panelChat');
  if (!state.current) { el.innerHTML = '<p class="muted" style="padding:12px">Open a note to chat about it.</p>'; return; }
  if (!state.ai.configured) { el.innerHTML = `<div style="padding:12px 0">${setupCard('the note chat')}</div>`; return; }
  const msgs = state.chat?.messages || [];
  const draft = $('#chatInput')?.value || '';
  el.innerHTML = `
    ${msgs.length ? '<div class="chat-head"><button class="mini" data-chat-clear>Clear chat</button></div>' : ''}
    <div class="chat-log" id="chatLog">
      ${msgs.length ? '' : `<p class="muted">Ask anything about “${esc(state.current.title)}”. Claude reads this note and related ones. Ask for a change and it will propose it for you to review.</p>`}
      ${msgs.map((m) => {
        if (m.role === 'user') return `<div class="msg user">${esc(m.content)}</div>`;
        const run = m.runId && state.runs.find((r) => r.id === m.runId);
        return `<div class="msg assistant md">${render(m.content)}${m.runId ? `<div class="proposal"><button class="btn primary" data-run-open="${m.runId}">Review proposed edit</button>${run ? `<span class="pill ${run.status}">${statusLabel[run.status] || run.status}</span>` : ''}</div>` : ''}</div>`;
      }).join('')}
      ${state.chatBusy ? `<div class="typing">${(state.chatLive?.tools || []).slice(-3).map((t) => `<div class="ev tool">› ${esc(t)}</div>`).join('')}${state.chatLive?.text ? `<div class="msg assistant live">${esc(state.chatLive.text)}</div>` : '<span class="spinner"></span> Thinking…'}</div>` : ''}
    </div>
    <form class="chat-form" id="chatForm">
      <textarea id="chatInput" rows="2" placeholder="Ask about this note…"></textarea>
      <button class="btn primary" type="submit" ${state.chatBusy ? 'disabled' : ''}>Send</button>
    </form>`;
  $('#chatInput').value = draft;
  const log = $('#chatLog');
  log.scrollTop = log.scrollHeight;
}

async function sendChat(text) {
  if (!text.trim() || state.chatBusy || !state.current) return;
  await flushSave();
  const path = state.current.path;
  state.chat = state.chat || { path, messages: [] };
  state.chat.messages.push({ role: 'user', content: text });
  state.chatBusy = true;
  state.chatLive = null;
  renderChat();
  $('#chatInput').value = '';
  const watch = setInterval(async () => {
    try {
      const t = await api('GET', `/api/chat?${q({ path })}`);
      if (t.live != null && state.current?.path === path) { state.chatLive = { text: t.live, tools: t.liveTools || [] }; if (state.tab === 'chat') renderChat(); }
    } catch {}
  }, 500);
  try {
    const t = await api('POST', '/api/chat', { path, message: text });
    if (state.current?.path === path) state.chat = t;
    const last = t.messages[t.messages.length - 1];
    if (last?.runId) await pollRuns();
  } catch (e) {
    state.chat.messages.pop();
    fail(e);
  } finally {
    clearInterval(watch);
    state.chatBusy = false;
    state.chatLive = null;
    if (state.tab === 'chat') renderChat();
    $('#chatInput')?.focus();
  }
}

// ---------------------------------------------------------------- command palette
const pal = { items: [], sel: 0, askMode: false, seq: 0 };

function openPalette(text = '', { askMode = false } = {}) {
  pal.askMode = askMode;
  $('#palette').hidden = false;
  const input = $('#paletteInput');
  input.value = text;
  input.placeholder = askMode ? `Tell Claude what to do with “${state.current?.title || 'this note'}”…` : 'Search notes, run a command, or ask Claude…';
  input.focus();
  updatePalette();
}
function closePalette() { $('#palette').hidden = true; }

// Every shortcut in one place: the Cmd+K list, the shortcuts sheet and the native menu all show these.
const SHORTCUTS = [
  { group: 'Notes and folders', items: [
    ['New note', '⌘N'], ['New folder', '⇧⌘N'], ['Rename', 'F2'], ['Duplicate note', '⌘D'], ['Move to…', '⇧⌘M'],
    ['Move to Trash (select it in the list first)', '⌘⌫'], ['Reveal in Finder', '⇧⌘R'], ['Save now', '⌘S'],
  ] },
  { group: 'Pictures, history and export', items: [
    ['Paste or drop a picture into a note', '⌘V'], ['Insert picture…', '⇧⌘I'], ['Pin or unpin the note', '⇧⌘P'],
    ['Version history', '⇧⌘H'], ['Export as PDF…', '⇧⌘E'], ['Graph view', '⇧⌘G'],
  ] },
  { group: 'Find and navigate', items: [
    ['Search notes, run any command', '⌘K'], ['Ask Claude about this note', '⇧⌘K'],
    ['Links, Chat, Activity panels', '⌘1 ⌘2 ⌘3'], ['Show or hide the sidebar', '⌘\\'], ['Show or hide the right panel', '⌥⌘\\'], ['This list', '⌘/'],
  ] },
  { group: 'In the list', items: [
    ['Move between items', '↑ ↓'], ['Open or fold a folder', '→ ← ↵'], ['Move to Trash', '⌫'], ['Right-click for every action', 'right-click'],
  ] },
];
const keysText = (k) => (isMac ? k : k.replace(/⌘/g, 'Ctrl+').replace(/⇧/g, 'Shift+').replace(/⌥/g, 'Alt+').replace(/⌫/g, 'Backspace'));

const shortcutsHtml = () => SHORTCUTS.map((g) => `<h3 class="sc-group">${esc(g.group)}</h3><dl class="sc">${g.items.map(([t, k]) => `<dt>${esc(t)}</dt><dd><kbd>${esc(keysText(k))}</kbd></dd>`).join('')}</dl>`).join('');
function openShortcuts() {
  $('#shortcutsBody').innerHTML = SHORTCUTS.map((g) => `<h3 class="sc-group">${esc(g.group)}</h3><dl class="sc">${g.items.map(([t, k]) => `<dt>${esc(t)}</dt><dd><kbd>${esc(keysText(k))}</kbd></dd>`).join('')}</dl>`).join('');
  $('#shortcuts').hidden = false;
  $('#shortcutsClose').focus();
}
function closeShortcuts() { $('#shortcuts').hidden = true; }

function togglePanel(which) {
  const app = $('#app');
  const key = which === 'sidebar' ? 'hide-sidebar' : 'hide-panel';
  const on = app.classList.toggle(key);
  localStorage.setItem(`phyllon-${key}`, on ? '1' : '');
}

function showTip(force = false) {
  if (force) localStorage.removeItem('phyllon-tip');
  $('#tip').hidden = !!localStorage.getItem('phyllon-tip');
}

function commandList() {
  const has = !!state.current;
  const it = target();
  const native = !!window.phyllonNative?.reveal;
  const cmds = [
    { i: '＋', t: 'New note', s: mod('N'), run: () => newNote('Untitled', '', contextFolder()) },
    { i: '▣', t: 'New folder', s: `⇧${mod('N')}`, run: () => newFolder(state.selected?.kind === 'folder' ? state.selected.path : '') },
    it && { i: '✎', t: `Rename “${itemName(it.kind, it.path)}”`, s: 'F2', run: () => startRename(it.kind, it.path) },
    it?.kind === 'note' && { i: '⧉', t: 'Duplicate note', s: mod('D'), run: () => duplicateNote(it.path) },
    has && { i: '📌', t: state.pinned.includes(state.current.path) ? 'Unpin this note' : 'Pin this note to the top', s: `⇧${mod('P')}`, run: () => togglePin(state.current.path) },
    has && { i: '🖼', t: 'Insert picture…', s: `⇧${mod('I')}`, run: pickImages },
    has && { i: '🕘', t: 'Version history of this note', s: `⇧${mod('H')}`, run: () => openHistory() },
    has && { i: '⤓', t: 'Export this note as PDF…', s: `⇧${mod('E')}`, run: () => exportPdf() },
    { i: '◎', t: 'Graph view: this note and its links', s: `⇧${mod('G')}`, run: () => openGraph({ mode: 'local' }) },
    { i: '◉', t: 'Graph view: all notes', run: () => openGraph({ mode: 'all' }) },
    it && { i: '→', t: `Move “${itemName(it.kind, it.path)}” to…`, s: `⇧${mod('M')}`, run: () => openMovePicker(it) },
    it && native && { i: '⌕', t: 'Reveal in Finder', run: () => revealItem(it) },
    it && { i: '⌫', t: `Move “${itemName(it.kind, it.path)}” to Trash`, s: isMac ? '⌘⌫' : 'Ctrl+Backspace', run: () => trashItem(it.kind, it.path) },
    has && { i: '💬', t: 'Chat about this note', s: mod('2'), run: () => { setTab('chat'); setTimeout(() => $('#chatInput')?.focus(), 50); } },
    { i: '⇥', t: 'Show or hide the sidebar', s: mod('\\'), run: () => togglePanel('sidebar') },
    { i: '⇤', t: 'Show or hide the right panel', s: isMac ? '⌥⌘\\' : 'Ctrl+Alt+\\', run: () => togglePanel('panel') },
    { i: '⌨', t: 'Keyboard shortcuts', s: mod('/'), run: openShortcuts },
    { i: '◐', t: 'Toggle theme', run: cycleTheme },
    { i: '☁', t: 'Claude setup & permission', run: () => openOnboarding() },
    { i: '⚙', t: 'Settings', s: mod(','), run: () => openSettings(null, null, 'notes') },
    { i: '☁', t: 'Choose where your notes are saved…', run: () => openSettings(null, null, 'notes') },
    { i: '✦', t: 'Claude settings', run: () => openSettings(null, null, 'ai') },
    { i: '?', t: 'Show the getting-around tip', run: () => showTip(true) },
  ];
  if (has) {
    for (const a of state.ai.actions || []) {
      if (a.id === 'ask') continue;
      cmds.push({ i: '✦', t: `Claude: ${a.label}`, agent: true, s: state.current.title, run: () => runAgent(a.id) });
    }
  }
  return cmds.filter(Boolean);
}

async function updatePalette() {
  const text = $('#paletteInput').value;
  const query = text.trim().toLowerCase();
  const seq = ++pal.seq;
  const groups = [];
  const ask = state.current && query
    ? { name: 'Claude', items: [{ i: '✦', html: `<b>Ask Claude:</b> ${esc(text.trim())}`, agent: true, s: state.current.title, run: () => runAgent('ask', text.trim()) }] }
    : null;
  if (pal.askMode) {
    if (ask) groups.push(ask);
  } else {
    const cmds = commandList().filter((c) => !query || c.t.toLowerCase().includes(query));
    let notes;
    if (query) {
      try {
        const r = await api('GET', `/api/search?${q({ q: text })}`);
        if (seq !== pal.seq) return;
        notes = r.results.map((n) => ({ i: '¶', t: n.title, s: n.snippet, run: () => openNote(n.path) }));
      } catch { notes = []; }
      if (!query.startsWith('#') && !state.titles.has(query)) notes.push({ i: '＋', t: `Create note “${text.trim()}”`, run: () => newNote(text.trim()) });
    } else {
      notes = state.notes.slice(0, 8).map((n) => ({ i: '¶', t: n.title, s: n.folder, run: () => openNote(n.path) }));
    }
    if (notes.length) groups.push({ name: query ? 'Notes' : 'Recent notes', items: notes });
    if (ask) groups.push(ask);
    if (cmds.length) groups.push({ name: 'Commands', items: cmds });
  }
  pal.items = groups.flatMap((g) => g.items);
  pal.sel = Math.min(pal.sel, Math.max(0, pal.items.length - 1));
  let k = 0;
  $('#paletteList').innerHTML = groups.map((g) => `<div class="pal-group">${g.name}</div>` + g.items.map((it) => {
    const idx = k++;
    return `<button class="pal-item ${it.agent ? 'agent' : ''} ${idx === pal.sel ? 'sel' : ''}" data-idx="${idx}" role="option"><span class="i">${it.i}</span><span class="t">${it.html || esc(it.t)}</span>${it.s ? `<span class="s">${esc(it.s)}</span>` : ''}</button>`;
  }).join('')).join('') || '<p class="muted" style="padding:10px">Open a note to ask an agent about it.</p>';
}

function movePalette(d) {
  if (!pal.items.length) return;
  pal.sel = (pal.sel + d + pal.items.length) % pal.items.length;
  document.querySelectorAll('.pal-item').forEach((b) => b.classList.toggle('sel', Number(b.dataset.idx) === pal.sel));
  document.querySelector('.pal-item.sel')?.scrollIntoView({ block: 'nearest' });
}

function runPaletteItem(i) {
  const it = pal.items[i];
  if (!it) return;
  closePalette();
  it.run();
}

// ---------------------------------------------------------------- events
function bind() {
  $('#themeBtn').onclick = cycleTheme;
  $('#settingsBtn').onclick = () => openSettings(null, null, 'notes');
  $('#graphBtn').onclick = () => (!$('#graphView').hidden ? closeGraph() : openGraph());
  $('#pinBtn').onclick = () => togglePin();
  $('#historyBtn').onclick = () => openHistory();
  bindFileDrops();
  $('#locBtn').onclick = () => openSettings(null, null, 'notes');
  $('#searchBtn').onclick = () => openPalette();
  $('#newNoteBtn').onclick = () => newNote('Untitled', '', contextFolder());
  $('#newFolderBtn').onclick = () => newFolder(state.selected?.kind === 'folder' ? state.selected.path : '');
  $('#emptyNewBtn').onclick = () => newNote();
  $('#moreBtn').onclick = (e) => {
    if (!state.current) return;
    const r = e.currentTarget.getBoundingClientRect();
    showMenu(r.right - 200, r.bottom + 4, menuFor({ kind: 'note', path: state.current.path }));
  };
  $('#panelBtn').onclick = () => togglePanel('panel');
  $('#tagsToggle').onclick = () => { localStorage.setItem('phyllon-tags', localStorage.getItem('phyllon-tags') === 'closed' ? '' : 'closed'); renderSidebar(); };
  $('#tipClose').onclick = () => { localStorage.setItem('phyllon-tip', '1'); showTip(); };
  $('#shortcutsClose').onclick = closeShortcuts;
  $('#shortcuts').addEventListener('click', (e) => { if (e.target.id === 'shortcuts') closeShortcuts(); });
  $('#shortcuts').addEventListener('keydown', (e) => { if (e.key === 'Escape') closeShortcuts(); });
  bindTree();
  $('#aiStatusBtn').onclick = openAI;

  editorEl.addEventListener('focusout', () => setTimeout(() => { if (!editor.hasFocus) closeAutocomplete(); }, 150));
  $('#autocomplete').addEventListener('mousedown', (e) => {
    const b = e.target.closest('[data-i]');
    if (b) { e.preventDefault(); pickAutocomplete(Number(b.dataset.i)); }
  });

  titleInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); editor.focus(); }
    if (e.key === 'Escape') { titleInput.value = state.current?.title || ''; editor.focus(); }
  });
  titleInput.addEventListener('blur', renameCurrent);

  $('#scroller').addEventListener('scroll', () => requestAnimationFrame(markToc), { passive: true });
  window.addEventListener('resize', scheduleToc);
  $('#sbThumb').addEventListener('pointerdown', (e) => {
    const sc = $('#scroller');
    const th = $('#sbThumb');
    const y0 = e.clientY;
    const s0 = sc.scrollTop;
    const range = sc.clientHeight - 8 - th.offsetHeight;
    const over = sc.scrollHeight - sc.clientHeight;
    th.setPointerCapture(e.pointerId);
    th.classList.add('drag');
    const move = (ev) => { sc.scrollTop = s0 + ((ev.clientY - y0) / Math.max(range, 1)) * over; };
    const up = () => { th.classList.remove('drag'); th.removeEventListener('pointermove', move); th.removeEventListener('pointerup', up); };
    th.addEventListener('pointermove', move);
    th.addEventListener('pointerup', up);
    e.preventDefault();
  });
  $('#toc').addEventListener('click', (e) => {
    const b = e.target.closest('[data-toc]');
    const h = b && tocItems[Number(b.dataset.toc)];
    if (!h) return;
    const sc = $('#scroller');
    sc.scrollTop = Math.max(0, headingY(h) - 24);
    requestAnimationFrame(() => { sc.scrollTop = Math.max(0, headingY(h) - 24); markToc(); }); // estimates settle once the lines are drawn
  });

  // Delegated clicks for links, tags, panel buttons.
  document.addEventListener('click', (e) => {
    const t = e.target;
    const el = (sel) => t.closest(sel);
    let x;
    if ((x = el('[data-conflict]'))) return resolveConflict(x.dataset.conflict);
    if ((x = el('[data-version]'))) return selectVersion(x.dataset.version);
    if ((x = el('[data-hist-mode]'))) { state.history.mode = x.dataset.histMode; return renderHistory(); }
    if ((x = el('[data-hist-restore]'))) return restoreVersion(x.dataset.histRestore);
    if (el('[data-hist-close]')) return closeHistory();
    if (el('[data-hist-snapshot]')) {
      return api('POST', '/api/history/snapshot', { path: state.history.path }).then(async () => { const r = await api('GET', `/api/history?${q({ path: state.history.path })}`); state.history.versions = r.versions; renderHistory(); toast('Version saved.', { ms: 2000 }); }).catch(fail);
    }
    if ((x = el('[data-graph-mode]'))) { if (!x.disabled) { gui.mode = x.dataset.graphMode; localStorage.setItem('phyllon-graph-mode', gui.mode); renderGraphBar(); applyGraph({ fresh: true }); } return; }
    if ((x = el('[data-graph-depth]'))) { gui.depth = Number(x.dataset.graphDepth); localStorage.setItem('phyllon-graph-depth', gui.depth); renderGraphBar(); applyGraph({ fresh: true }); return; }
    if (el('[data-graph-fit]')) return gui.view?.fit();
    if (el('[data-graph-close]')) return closeGraph();
    if ((x = el('[data-loc]'))) return locClick(x.dataset.loc, x);
    if ((x = el('[data-set-section]'))) return openSettings(null, null, x.dataset.setSection);
    if ((x = el('[data-clear]'))) return setTagFilter(state.tagFilter);
    if ((x = el('[data-tag]'))) { if (x.closest('.editor')) return; e.preventDefault(); return setTagFilter(x.dataset.tag); } // tags in the text are handled by the editor itself
    if ((x = el('[data-open-settings]'))) return openAI();
    if ((x = el('[data-ob]'))) { e.preventDefault(); return onboardingClick(x.dataset.ob, x); }
    if ((x = el('[data-link-mention]'))) return runLocal('link-mention', x.dataset.linkMention, { title: state.current.title });
    if ((x = el('[data-target]'))) { e.preventDefault(); return followLink(x.dataset.target); }
    if ((x = el('[data-path]'))) return openNote(x.dataset.path);
    if ((x = el('[data-cancel]'))) return cancelRun(x.dataset.cancel);
    if ((x = el('button[data-log]'))) return toggleLog(x.dataset.log);
    if ((x = el('[data-scope]'))) { state.scope = x.dataset.scope; return renderAgents(); }
    if (el('.ev-log')) return;
    if ((x = el('[data-run]'))) return openReview(x.dataset.run);
    if ((x = el('[data-run-open]'))) return openReview(x.dataset.runOpen);
    if ((x = el('[data-review-close]'))) return closeReview();
    if ((x = el('[data-decide]'))) return decide(x.dataset.decide);
    if ((x = el('[data-fold]'))) {
      const [ci, start, len] = x.dataset.fold.split(':').map(Number);
      const run = state.runs.find((r) => r.id === state.reviewId);
      const ops = (ci === -1 ? state.history.data.ops : run.changes[ci].ops).slice(start, start + len);
      x.outerHTML = ops.map(eqLine).join('');
      return;
    }
    if ((x = el('.tabs button'))) return setTab(x.dataset.tab);
    if ((x = el('#agentBar button'))) return runAgent(x.dataset.action);
    if ((x = el('[data-chat-clear]'))) {
      return api('DELETE', `/api/chat?${q({ path: state.current.path })}`).then((tt) => { state.chat = tt; renderChat(); });
    }
    if ((x = el('[data-suggest-refresh]'))) {
      state.current.suggestions = { ...(state.current.suggestions || {}), status: 'pending' };
      renderLinks();
      return api('POST', '/api/suggestions', { path: state.current.path }).then((s) => { state.current.suggestions = s; renderLinks(); }).catch(fail);
    }
    if ((x = el('[data-suggest-apply]'))) {
      const s = state.current.suggestions;
      return runLocal('apply-suggestions', state.current.path, { tags: s.tags, links: s.links.map((l) => l.title) });
    }
    if ((x = el('[data-sug-add-link]'))) return runLocal('apply-suggestions', state.current.path, { links: [x.dataset.sugAddLink] });
    if ((x = el('[data-sug-add-tag]'))) return runLocal('apply-suggestions', state.current.path, { tags: [x.dataset.sugAddTag] });
    if ((x = el('[data-sug-dismiss-link]')) || (x = el('[data-sug-dismiss-tag]'))) {
      const body = { path: state.current.path, link: x.dataset.sugDismissLink, tag: x.dataset.sugDismissTag };
      return api('POST', '/api/suggestions/dismiss', body).then((s) => { state.current.suggestions = s; renderLinks(); });
    }
    if (t.id === 'palette' || t.id === 'settings' || t.id === 'onboarding') { closePalette(); closeSettings(); closeOnboarding(); }
  });

  $('#panelChat').addEventListener('submit', (e) => {
    e.preventDefault();
    sendChat($('#chatInput').value);
  });
  $('#panelChat').addEventListener('keydown', (e) => {
    if (e.target.id === 'chatInput' && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(e.target.value); }
  });

  $('#paletteInput').addEventListener('input', () => { pal.sel = 0; updatePalette(); });
  $('#paletteInput').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); movePalette(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); movePalette(-1); }
    else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      const text = e.target.value.trim();
      if (text && state.current) { closePalette(); runAgent('ask', text); }
    } else if (e.key === 'Enter') { e.preventDefault(); runPaletteItem(pal.sel); }
    else if (e.key === 'Escape') { e.preventDefault(); closePalette(); }
  });
  $('#paletteList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-idx]');
    if (b) runPaletteItem(Number(b.dataset.idx));
  });

  document.addEventListener('keydown', (e) => {
    const mod = isMac ? e.metaKey : e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); $('#palette').hidden ? openPalette() : closePalette(); }
    else if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); saveNow(); }
    else if (mod && e.key === '/') { e.preventDefault(); $('#shortcuts').hidden ? openShortcuts() : closeShortcuts(); }
    else if (mod && e.shiftKey && e.key.toLowerCase() === 'm' && target()) { e.preventDefault(); openMovePicker(target()); }
    else if (mod && e.key === '\\' && !window.phyllonNative) { e.preventDefault(); togglePanel(e.altKey ? 'panel' : 'sidebar'); }
    else if (mod && e.shiftKey && !window.phyllonNative && 'phegi'.includes(e.key.toLowerCase()) && e.key.length === 1) {
      const k = e.key.toLowerCase();
      e.preventDefault();
      if (k === 'p') togglePin(); else if (k === 'h') openHistory(); else if (k === 'e') exportPdf(); else if (k === 'g') openGraph(); else pickImages();
    }
    else if (e.key === 'Escape') {
      if (!$('#ctxMenu').hidden) closeMenu();
      else if (!$('#onboarding').hidden) closeOnboarding();
      else if (!$('#settings').hidden) closeSettings();
      else if (!$('#palette').hidden || !$('#shortcuts').hidden || !$('#confirm').hidden || !$('#movePicker').hidden) { /* those close themselves */ }
      else if (state.history) closeHistory();
      else if (!$('#graphView').hidden) closeGraph();
      else if (state.reviewId && $('#palette').hidden) closeReview();
    }
  });

  $('#graphBar').addEventListener('change', (e) => {
    if (e.target.id === 'graphTag') gui.tag = e.target.value;
    else if (e.target.id === 'graphFolder') gui.folder = e.target.value;
    else if (e.target.id === 'graphOrphans') gui.hideOrphans = e.target.checked;
    else return;
    applyGraph({ fresh: false });
  });
  window.addEventListener('popstate', route);
  window.addEventListener('focus', () => {
    onExternalChange();
    // Back from Terminal after logging in: look again without being asked.
    if (!$('#onboarding').hidden && !ob.busy && aiPhase(state.ai) !== 'ready') recheckClaude({ discover: true });
  });
  // Cmd/Ctrl held: links in the editor become clickable.
  const modKey = (e) => editorEl.classList.toggle('mod-down', e.metaKey || e.ctrlKey);
  window.addEventListener('keydown', modKey);
  window.addEventListener('keyup', modKey);
  window.addEventListener('blur', () => editorEl.classList.remove('mod-down'));
  window.addEventListener('beforeunload', (e) => { if (state.dirty) { saveNow(); e.preventDefault(); } });
}

async function route() {
  const h = decodeURIComponent(location.hash.slice(1));
  if (h.startsWith('/review/')) {
    const id = h.slice(8);
    if (!state.current) {
      const run = await api('GET', `/api/agents/runs/${id}`).catch(() => null);
      if (run) await openNote(run.path, { push: false, keepReview: true });
    }
    return openReview(id);
  }
  if (h.startsWith('/note/')) {
    state.reviewId = null;
    return openNote(h.slice(6), { push: false });
  }
  const last = localStorage.getItem('phyllon-last');
  const pick = (last && state.notes.find((n) => n.path === last)) || state.notes.find((n) => n.title === 'Welcome') || state.notes[0];
  if (pick) return openNote(pick.path, { push: false });
  show('empty');
  renderPanel();
}

// Desktop shell (Electron): the native menu sends commands here; the preload script provides phyllonNative.
function bindNative() {
  const n = window.phyllonNative;
  if (!n) return;
  document.documentElement.classList.add('native');
  $('#vaultName').onclick = () => n.vaultMenu();
  n.onMenu((cmd) => {
    if (cmd === 'new-note') newNote('Untitled', '', contextFolder());
    else if (cmd === 'new-folder') newFolder(state.selected?.kind === 'folder' ? state.selected.path : '');
    else if (cmd === 'rename') { const t = target(); if (t) startRename(t.kind, t.path); }
    else if (cmd === 'duplicate') { const t = target(); if (t?.kind === 'note') duplicateNote(t.path); }
    else if (cmd === 'move') { const t = target(); if (t) openMovePicker(t); }
    else if (cmd === 'reveal') { const t = target(); if (t) revealItem(t); }
    else if (cmd === 'trash') {
      // ⌘⌫ is also "delete line" in the editor: only act on the tree selection, or when no text field has focus.
      if (document.activeElement === $('#noteList') || !document.activeElement?.closest?.('#editor, input, textarea')) trashSelected();
      else toast('Select a note or folder in the list, then use Move to Trash.');
    }
    else if (cmd === 'toggle-sidebar') togglePanel('sidebar');
    else if (cmd === 'toggle-panel') togglePanel('panel');
    else if (cmd === 'shortcuts') openShortcuts();
    else if (cmd === 'tip') showTip(true);
    else if (cmd === 'search') openPalette();
    else if (cmd === 'ask') openPalette('', { askMode: true });
    else if (cmd === 'theme') cycleTheme();
    else if (cmd === 'settings') openSettings(null, null, 'notes');
    else if (cmd === 'location') openSettings(null, null, 'notes');
    else if (cmd === 'claude-setup') openOnboarding();
    else if (cmd === 'save') saveNow();
    else if (cmd === 'pin') togglePin();
    else if (cmd === 'history') openHistory();
    else if (cmd === 'export-pdf') exportPdf();
    else if (cmd === 'graph') (!$('#graphView').hidden ? closeGraph() : openGraph());
    else if (cmd === 'insert-image') pickImages();
    else if (cmd.startsWith('agent:')) runAgent(cmd.slice(6));
    else if (cmd.startsWith('tab:')) setTab(cmd.slice(4));
  });
}

async function main() {
  applyTheme();
  applyFontSize();
  for (const k of ['hide-sidebar', 'hide-panel']) $('#app').classList.toggle(k, !!localStorage.getItem(`phyllon-${k}`));
  showTip();
  bind();
  bindNative();
  if (!isMac) document.querySelectorAll('kbd').forEach((k) => (k.textContent = k.textContent.replace('⌘', 'Ctrl+')));
  await Promise.all([loadVault(), loadAI()]);
  const { runs } = await api('GET', '/api/agents/runs');
  state.runs = runs;
  await route();
  renderRunCount();
  pollRuns();
  connectEvents();
  // First run: where do the notes go? Then ask before Claude ever touches a note. "Not now" is remembered.
  const askedWhere = await initLocation();
  if (!askedWhere) maybeOpenClaudeSetup();
  document.body.dataset.ready = '1';
}

main().catch((e) => {
  console.error(e);
  toast(`Phyllon could not start: ${e.message}`, { error: true, ms: 60000 });
});
