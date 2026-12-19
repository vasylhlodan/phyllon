// "Where should Phyllon keep your notes?": plain-language choices (This Mac, iCloud Drive, Google Drive…), what syncing
// means, and the question that follows when the place changes. Pure functions from state to HTML so they are easy to test.
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const home = (p) => String(p || '').replace(/^\/Users\/[^/]+/, '~');

const svg = (inner, color) => `<svg viewBox="0 0 32 32" width="34" height="34" aria-hidden="true" style="color:${color}">${inner}</svg>`;
export const ICONS = {
  mac: svg('<rect x="5" y="6" width="22" height="15" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M11 26h10M16 21v5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>', '#5d5950'),
  icloud: svg('<path d="M9.5 24a5 5 0 0 1-.6-9.96A7 7 0 0 1 22.4 12.5 5.8 5.8 0 0 1 22.5 24z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>', '#2f7cf6'),
  'google-drive': svg('<path d="M11 5h10l8 14h-10z" fill="#fbbc04"/><path d="M11 5 3 19l5 8 8-14z" fill="#0f9d58"/><path d="M8 27h16l5-8H13z" fill="#4285f4"/>', 'inherit'),
  dropbox: svg('<path d="M10 5 3 9.5l7 4.5 6-4.5zM22 5l-6 4.5 6 4.5 7-4.5zM3 18.5 10 23l6-4.5L10 14zM22 14l-6 4.5 6 4.5 7-4.5zM10.2 24.5 16 28.5l5.8-4-5.8-4.2z" fill="currentColor"/>', '#0061ff'),
  onedrive: svg('<path d="M9 24a5.5 5.5 0 0 1-.4-11A7 7 0 0 1 22 11.5a5.5 5.5 0 0 1 .5 12.5z" fill="currentColor"/>', '#0f6cbd'),
  other: svg('<path d="M4 9a2.5 2.5 0 0 1 2.5-2.5H12l2.5 3H25.5A2.5 2.5 0 0 1 28 12v11a2.5 2.5 0 0 1-2.5 2.5h-19A2.5 2.5 0 0 1 4 23z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>', '#5d5950'),
};

const BLURB = {
  mac: 'Stays on this computer only',
  icloud: 'Also on your iPhone, iPad and other Macs',
  'google-drive': 'Also on your other computers and in a web browser',
  dropbox: 'Also on your other devices',
  onedrive: 'Also on your other devices',
  other: 'Any folder, even on an external drive',
};

/** The places a user can pick, as big cards. `loc` is /api/location; `macDir` the default folder on this Mac. */
export function choices(loc, macDir) {
  const root = loc.root || '';
  const inside = (parent) => !!parent && (root === parent || root.startsWith(parent + '/'));
  const out = [];
  out.push({ id: 'mac', service: 'mac', label: 'This Mac', sub: BLURB.mac, dir: macDir || '', current: loc.service === 'mac' || (!!macDir && inside(macDir)) });
  for (const c of loc.cloud || []) {
    const many = (loc.cloud || []).filter((x) => x.service === c.service).length > 1;
    out.push({ id: c.id, service: c.service, label: c.label, sub: many && c.account ? c.account : BLURB[c.service], dir: c.dir, current: inside(c.parent) });
  }
  out.push({ id: 'other', service: 'other', label: 'Another folder…', sub: BLURB.other, dir: '', current: loc.service === 'other' });
  const hit = out.find((c) => c.current && c.id !== 'other' && c.id !== 'mac') || out.find((c) => c.current);
  for (const c of out) c.current = c === hit;
  return out;
}

const card = (c, native) => `<button class="loc-card ${c.current ? 'current' : ''}" data-loc="pick" data-id="${esc(c.id)}" ${native ? '' : 'disabled'} aria-pressed="${c.current}">
    <span class="loc-ico">${ICONS[c.service] || ICONS.other}</span>
    <span class="loc-txt"><b>${esc(c.label)}</b><span>${esc(c.sub)}</span></span>
    ${c.current ? '<span class="loc-badge">In use</span>' : ''}
  </button>`;

const EXPLAIN = `<div class="loc-explain"><b>What does “syncing” mean?</b>
  <p>Pick a service like iCloud Drive or Google Drive and it keeps a copy of your notes online and on your other devices, so what you write here shows up there. “This Mac” keeps your notes on this computer only. You can change this at any time and your notes come with you.</p></div>`;

/**
 * @param loc  /api/location
 * @param ui   { first, native, macDir, showPath, error, flash }
 */
export function pickerHtml(loc, ui = {}) {
  const list = choices(loc, ui.macDir);
  const here = list.find((c) => c.current);
  const where = here ? (here.id === 'other' ? 'in a folder you chose' : `on ${here.label}`) : 'on this Mac';
  const heading = ui.first
    ? `<h2>Where should Phyllon keep your notes?</h2><p class="loc-lead">Choose a place. If you pick iCloud Drive or Google Drive, your notes will be there on your other devices too. You can change your mind later in Settings.</p>`
    : `<p class="loc-lead">Your notes are saved <b>${esc(where)}</b>${loc.notes != null ? ` (${loc.notes} ${loc.notes === 1 ? 'note' : 'notes'})` : ''}. Choose a different place and Phyllon can bring your notes along.</p>`;
  const paths = ui.showPath
    ? `<div class="loc-path"><code>${esc(home(loc.root))}</code>${ui.native ? ' <button class="mini" data-loc="reveal" type="button">Show in Finder</button>' : ''}</div>`
    : '';
  return `${heading}
    ${ui.error ? `<div class="status-line off">${esc(ui.error)}</div>` : ''}
    ${ui.native ? '' : '<div class="status-line off">This copy of Phyllon runs in a browser, so the notes folder is chosen when it starts (<code>--vault</code>). The desktop app lets you change it here.</div>'}
    <div class="loc-grid">${list.map((c) => card(c, ui.native)).join('')}</div>
    ${!(loc.cloud || []).length ? '<p class="loc-none muted">Don’t see Google Drive or iCloud Drive? Install and sign in to its app on this Mac, then open this screen again.</p>' : ''}
    ${EXPLAIN}
    <div class="loc-foot">
      ${ui.native ? `<button class="mini" data-loc="reveal" type="button">Show in Finder</button>` : ''}
      <button class="mini" data-loc="toggle-path" type="button">${ui.showPath ? 'Hide' : 'Show'} folder location</button>
      <span style="flex:1"></span>
      ${ui.first ? `<button class="btn primary" data-loc="keep" type="button">Keep notes on ${here && here.service !== 'mac' ? esc(here.label) : 'this Mac'}</button>` : ''}
    </div>${paths}`;
}

/** After picking a place: what should happen to the notes you already have? */
export function confirmHtml(t, ui = {}) {
  const n = t.mineNotes || 0;
  const there = t.inspect?.notes || 0;
  const noteWord = (k) => `${k} ${k === 1 ? 'note' : 'notes'}`;
  const opts = [];
  if (there > 0) {
    opts.push(['open', `Use the ${noteWord(there)} already there`, 'Phyllon opens that folder as it is. Your current notes stay where they are.']);
    if (n > 0) opts.push(['copy', `Also copy my ${noteWord(n)} there`, 'Nothing is overwritten: if a note has the same name, both are kept.']);
  } else {
    if (n > 0) opts.push(['copy', `Copy my ${noteWord(n)} there`, 'Your current notes stay where they are as a backup.']);
    if (n > 0) opts.push(['move', `Move my ${noteWord(n)} there`, 'Each note is checked after copying, then removed from the old place.']);
    opts.push(['open', n > 0 ? 'Start with an empty folder' : 'Use this place', n > 0 ? 'Your current notes stay where they are.' : 'Phyllon creates a “Phyllon” folder there.']);
  }
  const sel = ui.option && opts.some((o) => o[0] === ui.option) ? ui.option : opts[0][0];
  return `<h2 class="loc-h2">Use ${esc(t.label)} for your notes?</h2>
    <p class="loc-lead">${there > 0 ? `That place already has ${noteWord(there)} in it.` : 'That place is empty.'} What should happen with the notes you have now?</p>
    ${ui.error ? `<div class="status-line off">${esc(ui.error)}</div>` : ''}
    <div class="loc-opts">${opts.map(([id, title, d]) => `<label class="radio loc-opt"><input type="radio" name="locopt" value="${id}" ${id === sel ? 'checked' : ''}> <span><b>${esc(title)}</b><em>${esc(d)}</em></span></label>`).join('')}</div>
    ${ui.showPath ? `<div class="loc-path"><code>${esc(home(t.dir))}</code></div>` : ''}
    <p class="muted loc-small">Links between your notes keep working, because every note keeps its name and folder.</p>
    <div class="modal-actions"><button class="btn" data-loc="back" type="button">Back</button><button class="btn primary" data-loc="go" type="button">Use ${esc(t.label)}</button></div>`;
}

export function progressHtml(p = {}, t = {}) {
  const total = p.total || 0;
  const pct = total ? Math.round((p.done / total) * 100) : 0;
  return `<h2 class="loc-h2">${t.mode === 'move' ? 'Moving' : 'Copying'} your notes…</h2>
    <p class="loc-lead">${total ? `${p.done} of ${total}` : 'Getting ready…'}. Please keep Phyllon open; this can take a while on a cloud folder.</p>
    <div class="loc-bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><div style="width:${pct}%"></div></div>`;
}
