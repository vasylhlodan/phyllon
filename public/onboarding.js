// The "Use Claude in Phyllon" screen: what Phyllon does with Claude, whether Claude Code is installed and logged in,
// and the explicit permission step. Pure functions from state to HTML so they are easy to test.
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const home = (p) => String(p || '').replace(/^\/Users\/[^/]+/, '~');

/** One of: 'ready' | 'no-install' | 'no-login' | 'no-consent' | 'other' (mock / API key / off). */
export function aiPhase(ai) {
  if (!ai) return 'other';
  if (!ai.usesClaudeCode || ai.pinned) return 'other';
  const c = ai.claude;
  if (c && c.installed === false) return 'no-install';
  if (c && c.loggedIn === false) return 'no-login';
  if (!ai.consent) return 'no-consent';
  return ai.configured ? 'ready' : 'no-login';
}

/** Text and tone for the always-visible status pill. */
export function aiPill(ai) {
  const phase = aiPhase(ai);
  if (ai?.configured) {
    const label = ai.provider === 'mock' ? 'Mock AI (testing)' : ai.provider === 'claude-code' ? `Claude Code · ${ai.claudeModel}` : `Claude · ${ai.model}`;
    return { tone: 'on', label };
  }
  if (phase === 'no-install') return { tone: 'bad', label: 'Claude Code not found' };
  if (phase === 'no-login') return { tone: 'warn', label: 'Claude Code: log in' };
  if (phase === 'no-consent') return { tone: 'warn', label: 'Claude Code: allow' };
  return { tone: 'warn', label: 'AI not set up' };
}

const SCOPE = [
  ['A scratch copy', 'Claude works in a temporary copy of your notes. Your real files are never edited directly; the copy is deleted when the run ends.'],
  ['Read, Edit, Write', 'Only file tools (Read, Edit, Write, Glob, Grep). No shell commands, no web access, no other apps or MCP servers.'],
  ['You decide', 'Everything it changed comes back as a diff. Nothing reaches your vault until you press Accept.'],
  ['What leaves your Mac', 'The notes it reads are sent to Anthropic by Claude Code, the same as when you use it yourself, and count against your Claude plan.'],
];

function step(n, state, title, detail, actions = '') {
  const icon = state === 'ok' ? '✓' : state === 'bad' ? '!' : state === 'wait' ? '…' : String(n);
  return `<li class="ob-step ${state}"><span class="ob-n">${icon}</span><div class="ob-main"><div class="ob-title">${title}</div>${detail ? `<div class="ob-detail">${detail}</div>` : ''}${actions ? `<div class="ob-actions">${actions}</div>` : ''}</div></li>`;
}

/**
 * @param ai    /api/ai/status
 * @param ui    { busy, logins, note, native, askFolder, searched }
 */
export function onboardingHtml(ai, ui = {}) {
  const c = ai.claude || null;
  const phase = aiPhase(ai);
  const busy = ui.busy;
  const installed = !!c?.installed;
  const loggedIn = installed && c.loggedIn !== false;
  const found = (ui.logins || []).filter((l) => l.loggedIn && !l.current);

  const installStep = step(1, busy && !c ? 'wait' : installed ? 'ok' : 'bad',
    installed ? 'Claude Code is installed' : 'Claude Code is not installed',
    installed ? `${esc(c.version || '')} <span class="muted">${esc(home(c.path))}</span>`
      : `Phyllon runs the <code>claude</code> command. Install Claude Code from <b>claude.com/claude-code</b>, then press Check again. If it lives somewhere unusual, set its path in Advanced settings.`);

  let loginDetail;
  if (!installed) loginDetail = 'Install Claude Code first.';
  else if (loggedIn) loginDetail = `Logged in${c.authMethod ? ` with ${esc(c.authMethod)}` : ''}${c.plan ? ` · ${esc(c.plan)} plan` : ''}${c.configDir ? ` <span class="muted">· ${esc(home(c.configDir))}</span>` : ''}`;
  else loginDetail = `Claude Code is installed but not logged in${ai.claudeConfigDir ? ` for <code>${esc(home(ai.claudeConfigDir))}</code>` : ' in the default folder (<code>~/.claude</code>)'}. If you log in somewhere else (a custom <code>CLAUDE_CONFIG_DIR</code>, such as Orca's), point Phyllon at that folder: apps started from the Dock do not inherit it.`;
  const loginActions = installed && !loggedIn ? `
      ${ai.terminalSupported ? '<button class="btn" data-ob="terminal">Open Terminal to log in</button>' : `<span class="muted">Run <code>${esc(ai.loginCommand)}</code> in a terminal.</span>`}
      <button class="btn" data-ob="folder">Choose config folder…</button>` : '';
  const folderInput = ui.askFolder ? `<div class="ob-folder"><input id="obFolder" placeholder="/path/to/claude/config (the folder that holds .claude.json)" value="${esc(ai.claudeConfigDir || '')}" spellcheck="false"><button class="btn primary" data-ob="folder-save">Use folder</button></div>` : '';
  const foundList = installed && !loggedIn && found.length ? `<div class="ob-found"><div class="muted">Found a Claude Code login elsewhere on this Mac:</div>${found.map((l) => `<div class="ob-found-row"><span><code>${esc(home(l.dir))}</code>${l.plan ? ` · ${esc(l.plan)}` : ''}</span><button class="btn primary" data-ob="use-login" data-dir="${esc(l.dir)}">Use this login</button></div>`).join('')}</div>` : '';
  const searching = installed && !loggedIn && ui.searching ? '<div class="muted">Looking for other logins…</div>' : '';
  const loginStep = step(2, !installed ? 'idle' : loggedIn ? 'ok' : 'bad', loggedIn ? 'You are logged in' : 'Log in to Claude Code', loginDetail, `${loginActions}${folderInput}${foundList}${searching}`);

  const consentState = ai.consent ? 'ok' : loggedIn && installed ? 'idle' : 'idle';
  const consentDetail = ai.consent
    ? `Allowed${ai.consentAt ? ` on ${esc(new Date(ai.consentAt).toLocaleDateString())}` : ''}. You can take this back at any time.`
    : 'Phyllon asks first. Nothing is sent to Claude until you press the button below.';
  const consentStep = step(3, consentState, ai.consent ? 'You have allowed Phyllon to use Claude Code' : 'Allow Phyllon to use Claude Code', consentDetail);

  const ready = installed && loggedIn;
  const primary = phase === 'ready'
    ? '<button class="btn primary" data-ob="done">Done</button>'
    : `<button class="btn primary" data-ob="allow" ${ready ? '' : 'disabled'}>Allow &amp; use Claude Code</button>`;

  return `
    <h2>Use Claude in Phyllon</h2>
    <p class="ob-lead">Phyllon's agents (Draft, Rewrite, Summarize, Link, Tasks and the note chat) run through <b>Claude Code</b> on this Mac, with <b>your Claude subscription</b>. No API key and no Phyllon account: your notes only ever go to Claude.</p>
    ${ui.note ? `<div class="status-line ${ui.noteTone || 'on'}">${esc(ui.note)}</div>` : ''}
    <ol class="ob-steps">${installStep}${loginStep}${consentStep}</ol>
    <div class="ob-footer-row"><button class="btn" data-ob="check" ${busy ? 'disabled' : ''}>${busy ? 'Checking…' : 'Check again'}</button></div>
    <section class="ob-scope" aria-label="What the agent may touch">
      <h3>What an agent may touch</h3>
      <dl>${SCOPE.map(([t, d]) => `<dt>${esc(t)}</dt><dd>${esc(d)}</dd>`).join('')}</dl>
    </section>
    <div class="modal-actions">
      <span class="ob-links"><a href="#" data-ob="api">Use an API key instead</a><a href="#" data-ob="advanced">Advanced settings</a>${ai.consent ? '<a href="#" data-ob="revoke">Take permission back</a>' : ''}</span>
      <span style="flex:1"></span>
      ${phase === 'ready' ? '' : '<button class="btn" data-ob="later">Not now</button>'}
      ${primary}
    </div>`;
}
