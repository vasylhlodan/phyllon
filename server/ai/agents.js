// Agents: each run works on a note (its "workspace") and proposes changes that
// the user reviews as diffs and accepts or rejects, like a pull request.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { diffLines, diffStats } from '../diff.js';
import { linkFirstMention, parseTags } from '../markdown.js';
import { VaultError } from '../vault.js';
import { ChangeSet, ChatReply, Suggestions } from './schemas.js';
import { AIError } from './providers.js';

export const ACTIONS = {
  draft: { label: 'Continue writing', ai: true },
  rewrite: { label: 'Rewrite', ai: true },
  summarize: { label: 'Summarize', ai: true },
  link: { label: 'Find links', ai: true },
  tasks: { label: 'Make tasks', ai: true },
  ask: { label: 'Ask Claude', ai: true },
  'link-mention': { label: 'Link mention', ai: false },
  'apply-suggestions': { label: 'Apply suggestions', ai: false },
};

const SYSTEM = `You are an agent inside Phyllon, a local-first Markdown notes app. The user's notes live in a folder ("vault").
Each note is a .md file. Notes link to each other with [[Note Title]] wikilinks (the title is the file name without .md) and use #tags (lowercase, nested with "/"). Tasks are "- [ ] item" checklists.

You never edit files directly. You return a change set: for each note you want to change, give its vault-relative path, "update" or "create", and the complete new Markdown content. The user reviews every change as a diff and accepts or rejects it.

Rules:
- Keep the user's voice, language, structure and formatting unless asked to change them. Do not invent facts about the user.
- Only change the notes the task needs. Never delete content you were not asked to remove.
- Only link to notes that exist (you are given the list of titles), unless creating a new note in the same change set.
- New notes go at the vault root unless the task says otherwise. Do not use paths starting with "." or containing "..".
- If nothing should change, return an empty changes list and say why in the summary.`;

// For backends that work on real files (Claude Code): same rules, but edit a scratch copy directly.
const SYSTEM_FILES = `You are an agent inside Phyllon, a local-first Markdown notes app. Your working directory is a scratch copy of the user's notes folder ("vault"): each note is a .md file, in subfolders if any. Notes link to each other with [[Note Title]] wikilinks (the title is the file name without .md) and use #tags (lowercase, nested with "/"). Tasks are "- [ ] item" checklists.

Make changes by editing the .md files in your working directory with your Edit and Write tools. Your edits are not applied to the real notes: the user reviews every change as a diff and accepts or rejects it.

Rules:
- Keep the user's voice, language, structure and formatting unless asked to change them. Do not invent facts about the user.
- Only change the notes the task needs. Never delete content you were not asked to remove. Do not delete or rename files.
- Only link to notes that exist, unless you create a new note in the same pass.
- New notes go at the vault root unless the task says otherwise.
- When you are done, reply with one or two plain sentences saying what you changed and why (no preamble). If nothing should change, change nothing and say why.`;

const INSTRUCTIONS = {
  draft: 'Continue and expand this draft in the same voice. Keep everything already written; add the next useful sections or paragraphs.',
  rewrite: 'Rewrite this note for clarity and flow. Keep the meaning, facts, links, tags and tasks. Do not make it longer than needed.',
  summarize: 'Add a short summary (2 to 4 sentences, or a few bullets) near the top of this note, under the title if there is one, as a "> **Summary:**" blockquote. Leave the rest unchanged.',
  link: 'Connect this note to the rest of the vault: turn mentions of existing notes into [[wikilinks]], and if there are clearly related notes that are not mentioned, add them in a short "## Related" section at the end. Do not change other wording.',
  tasks: 'Turn the action items in this note into a checklist. Create a new note named "Tasks - <this note title>" with "- [ ] " tasks (each concrete and actionable, with owners or dates if the note has them) and a link back to this note, and add a link to the new task note at the end of this note.',
  ask: 'Do what the user asks below.',
};

const MAX_RELATED = 8;
const MAX_RELATED_CHARS = 4000;

const id = () => crypto.randomBytes(6).toString('hex');
const hash = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);

export class Agents {
  constructor({ vault, settings, provider, stateDir }) {
    this.vault = vault;
    this.settings = settings;
    this.provider = provider; // null when AI is not configured
    this.chatLive = new Map(); // note path -> streaming text of the reply being written
    this.live = new Map(); // runId -> { ac: AbortController, open: index of the streaming text event }
    this.waiting = []; // runs waiting for a free slot
    this.active = 0;
    this.dir = stateDir || vault.stateDir || path.join(vault.root, '.phyllon');
    this.runs = [];
    this.suggestions = new Map(); // path -> { status, hash, tags, links, error }
    this.timers = new Map();
    this.pending = new Set();
  }

  async load() {
    try {
      this.runs = JSON.parse(await fs.readFile(path.join(this.dir, 'runs.json'), 'utf8'));
      // A run that was in flight when the server stopped can't finish.
      for (const r of this.runs) if (r.status === 'running') Object.assign(r, { status: 'failed', error: 'Interrupted by a restart' });
    } catch {
      this.runs = [];
    }
    return this;
  }

  async #save() {
    await fs.mkdir(this.dir, { recursive: true });
    this.runs = this.runs.slice(-200);
    await fs.writeFile(path.join(this.dir, 'runs.json'), JSON.stringify(this.runs, null, 1));
  }

  get configured() {
    return !!this.provider && this.provider.ready !== false && this.provider.consented !== false;
  }

  get backgroundOn() {
    const v = this.settings.backgroundAgents;
    // Each background pass is a real model call: off by default on a subscription, on for an API key.
    return v === undefined ? this.provider?.name !== 'claude-code' : !!v;
  }

  async requireAI() {
    if (!this.provider) throw new AIError('AI is not set up. Add an Anthropic API key in AI settings to use agents.', 412);
    await this.provider.ensureReady?.();
  }

  /** Record a progress event from the provider on the run (streamed to the UI by polling). */
  #event(run, e) {
    const st = this.live.get(run.id) || {};
    run.events ||= [];
    const text = (t) => String(t).slice(0, 4000);
    if (e.kind === 'delta') {
      if (st.open != null && run.events[st.open]) run.events[st.open].text = text(run.events[st.open].text + e.text);
      else { run.events.push({ kind: 'text', text: text(e.text), at: Date.now() }); st.open = run.events.length - 1; }
    } else if (e.kind === 'text') {
      if (st.open != null && run.events[st.open]) run.events[st.open].text = text(e.text);
      else run.events.push({ kind: 'text', text: text(e.text), at: Date.now() });
      st.open = null;
    } else if (e.kind === 'done') {
      st.open = null;
      run.meta = e.meta;
    } else {
      st.open = null;
      run.events.push({ kind: e.kind, text: text(e.text), at: Date.now() });
    }
    if (run.events.length > 80) { run.events.splice(0, run.events.length - 80); st.open = null; }
    this.live.set(run.id, st);
  }

  /** Limit how many AI runs go at once; extra runs wait their turn. */
  async #slot(run) {
    const max = this.settings.maxConcurrent;
    if (this.active >= max) {
      run.status = 'queued';
      await new Promise((resolve) => this.waiting.push({ run, resolve }));
      if (run.status === 'cancelled') return false;
      run.status = 'running';
    }
    this.active++;
    return true;
  }

  #release() {
    this.active--;
    const next = this.waiting.shift();
    if (next) next.resolve();
  }

  /** Stop a running or queued agent. */
  async cancel(runId) {
    const run = this.get(runId);
    if (run.status !== 'running' && run.status !== 'queued') return publicRun(run);
    const live = this.live.get(runId);
    if (run.status === 'queued') {
      run.status = 'cancelled';
      const w = this.waiting.find((x) => x.run === run);
      this.waiting = this.waiting.filter((x) => x !== w);
      w?.resolve();
    } else {
      run.status = 'cancelled'; // set first so the abort handler knows it was on purpose
      live?.ac?.abort();
    }
    run.error = null;
    run.finishedAt = Date.now();
    await this.#save();
    return publicRun(run);
  }

  list() {
    return [...this.runs].reverse().map((r) => publicRun(r));
  }

  /** One run with its full activity log. */
  detail(runId) {
    return publicRun(this.get(runId), { full: true });
  }

  get(runId) {
    const r = this.runs.find((x) => x.id === runId);
    if (!r) throw new VaultError('Agent run not found', 404);
    return r;
  }

  /** Wait for all in-flight work (used by tests). */
  async idle() {
    while (this.pending.size) await Promise.allSettled([...this.pending]);
  }

  #track(p) {
    this.pending.add(p);
    p.finally(() => this.pending.delete(p));
    return p;
  }

  async #context(notePath, { withRelated = false } = {}) {
    const all = await this.vault.scan();
    const note = await this.vault.read(notePath);
    const titles = all.map((n) => n.title).sort();
    let related = [];
    if (withRelated) {
      const words = new Set(
        (note.title + ' ' + note.content).toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || [],
      );
      related = all
        .filter((n) => n.path !== notePath)
        .map((n) => {
          let score = 0;
          if (note.content.toLowerCase().includes(n.title.toLowerCase())) score += 10;
          if (n.content.toLowerCase().includes(note.title.toLowerCase())) score += 6;
          score += n.tags.filter((t) => note.tags.includes(t)).length * 4;
          for (const w of n.title.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || []) if (words.has(w)) score += 2;
          return { n, score };
        })
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, MAX_RELATED)
        .map(({ n }) => ({ path: n.path, title: n.title, content: n.content.slice(0, MAX_RELATED_CHARS) }));
    }
    return { note: { path: note.path, title: note.title, content: note.content }, titles, related };
  }

  #prompt(ctx, task) {
    const parts = [
      `<vault_titles>\n${ctx.titles.join('\n')}\n</vault_titles>`,
    ];
    for (const r of ctx.related) {
      parts.push(`<related_note path="${r.path}">\n${r.content}\n</related_note>`);
    }
    parts.push(`<current_note path="${ctx.note.path}" title="${ctx.note.title}">\n${ctx.note.content}\n</current_note>`);
    parts.push(`<task>\n${task}\n</task>`);
    return parts.join('\n\n');
  }

  /** Start an agent run. Returns immediately with status "running". */
  async start({ action, path: notePath, instruction = '', source = 'command', extra = {} }) {
    const spec = ACTIONS[action];
    if (!spec) throw new VaultError(`Unknown agent action: ${action}`);
    if (spec.ai) await this.requireAI();
    await this.vault.read(notePath); // 404 early
    if (action === 'ask' && !instruction.trim()) throw new VaultError('Tell the agent what to do');
    const run = {
      id: id(), action, label: spec.label, path: notePath, instruction, source,
      status: 'running', createdAt: Date.now(), summary: '', changes: [], error: null,
    };
    this.runs.push(run);
    await this.#save();
    this.live.set(run.id, { ac: new AbortController() });
    const work = spec.ai ? this.#runAI(run) : this.#runLocal(run, extra);
    this.#track(work.catch(() => {}));
    return publicRun(run);
  }

  async #runAI(run) {
    let got = false;
    try {
      got = await this.#slot(run);
      if (!got) return;
      const ctx = await this.#context(run.path, { withRelated: ['link', 'ask', 'draft'].includes(run.action) });
      let task = INSTRUCTIONS[run.action];
      if (run.instruction) task += `\n\nUser instruction: ${run.instruction}`;
      const prompt = this.#prompt(ctx, task);
      const result = await this.provider.generate({
        task: 'action',
        schema: ChangeSet,
        system: SYSTEM,
        files: { system: SYSTEM_FILES, prompt },
        messages: [{ role: 'user', content: prompt }],
        context: { action: run.action, instruction: run.instruction, ...ctx },
        onEvent: (e) => this.#event(run, e),
        signal: this.live.get(run.id)?.ac.signal,
      });
      if (run.status === 'cancelled') return;
      await this.#propose(run, result);
    } catch (e) {
      if (run.status !== 'cancelled') {
        run.status = 'failed';
        run.error = e.message;
        run.finishedAt = Date.now();
      }
      await this.#save();
    } finally {
      if (got) this.#release();
      this.live.delete(run.id);
    }
  }

  async #runLocal(run, extra) {
    try {
      const note = await this.vault.read(run.path);
      let next = note.content;
      let summary = '';
      if (run.action === 'link-mention') {
        // extra.title: link the first mention of this title in run.path
        const out = linkFirstMention(next, extra.title);
        if (out) next = out;
        summary = `Linked the mention of [[${extra.title}]].`;
      } else if (run.action === 'apply-suggestions') {
        const tags = (extra.tags || []).map((t) => String(t).replace(/^#/, '').toLowerCase()).filter(Boolean);
        const links = (extra.links || []).filter(Boolean);
        const have = new Set(parseTags(next));
        const newTags = tags.filter((t) => !have.has(t));
        let tail = '';
        if (links.length) tail += `\n\n## Related\n\n${links.map((t) => `- [[${t}]]`).join('\n')}`;
        if (newTags.length) tail += `\n\n${newTags.map((t) => `#${t}`).join(' ')}`;
        next = next.replace(/\s+$/, '') + tail + '\n';
        summary = `Added ${links.length} link(s) and ${newTags.length} tag(s) suggested by the background agent.`;
      }
      await this.#propose(run, { summary, changes: next === note.content ? [] : [{ path: run.path, action: 'update', content: next }] });
    } catch (e) {
      run.status = 'failed';
      run.error = e.message;
      await this.#save();
    }
  }

  /** Validate a change set from the model and attach before/after + diffs. */
  async #propose(run, result) {
    const seen = new Set();
    const changes = [];
    for (const c of result.changes || []) {
      let rel = String(c.path || '').trim().replace(/^\/+/, '');
      if (!rel.toLowerCase().endsWith('.md')) rel += '.md';
      try {
        this.vault.abs(rel);
      } catch {
        continue; // unsafe path from the model: drop it
      }
      if (seen.has(rel)) continue;
      seen.add(rel);
      const exists = await this.vault.exists(rel);
      // Providers that work on a snapshot say what the note looked like when the agent read it;
      // accepting later flags a conflict if the note has changed since.
      const hasBase = c.base !== undefined;
      const action = hasBase ? (c.base === null ? 'create' : 'update') : exists ? 'update' : 'create';
      const before = hasBase ? c.base ?? '' : exists ? (await this.vault.read(rel)).content : '';
      const after = c.content.endsWith('\n') || c.content === '' ? c.content : c.content + '\n';
      if (action === 'update' && before === after) continue;
      const ops = diffLines(before, after);
      changes.push({ path: rel, action, before, after, ops, stats: diffStats(ops), status: 'pending' });
    }
    run.summary = result.summary || '';
    run.changes = changes;
    run.status = changes.length ? 'ready' : 'done';
    run.finishedAt = Date.now();
    await this.#save();
  }

  async decide(runId, index, decision, { force = false } = {}) {
    const run = this.get(runId);
    const idxs = index === 'all' ? run.changes.map((_, i) => i) : [Number(index)];
    for (const i of idxs) {
      const ch = run.changes[i];
      if (!ch) throw new VaultError('Change not found', 404);
      if (ch.status === 'accepted' || ch.status === 'rejected') continue;
      if (decision === 'reject') {
        ch.status = 'rejected';
        continue;
      }
      const exists = await this.vault.exists(ch.path);
      const current = exists ? (await this.vault.read(ch.path)).content : null;
      const conflict = ch.action === 'create' ? exists : current !== ch.before;
      if (conflict && !force) {
        ch.status = 'conflict';
        continue;
      }
      await this.vault.write(ch.path, ch.after);
      ch.status = 'accepted';
    }
    const st = run.changes.map((c) => c.status);
    if (st.every((s) => s === 'accepted')) run.status = 'applied';
    else if (st.every((s) => s === 'rejected')) run.status = 'rejected';
    else if (st.every((s) => s === 'accepted' || s === 'rejected')) run.status = 'partial';
    else run.status = 'ready';
    await this.#save();
    return publicRun(run);
  }

  // ---------- per-note chat ----------

  #chatFile(notePath) {
    return path.join(this.dir, 'chats', `${hash(notePath)}.json`);
  }

  async chat(notePath) {
    let t;
    try {
      t = JSON.parse(await fs.readFile(this.#chatFile(notePath), 'utf8'));
    } catch {
      t = { path: notePath, messages: [] };
    }
    const live = this.chatLive.get(notePath);
    return live ? { ...t, live: live.text, liveTools: live.tools } : t;
  }

  async #saveChat(thread) {
    await fs.mkdir(path.join(this.dir, 'chats'), { recursive: true });
    await fs.writeFile(this.#chatFile(thread.path), JSON.stringify(thread, null, 1));
  }

  async send(notePath, message) {
    await this.requireAI();
    const text = String(message || '').trim();
    if (!text) throw new VaultError('Message is empty');
    const thread = await this.chat(notePath);
    const ctx = await this.#context(notePath, { withRelated: true });
    thread.messages.push({ role: 'user', content: text, at: Date.now() });
    const history = thread.messages.slice(-20).map((m) => ({ role: m.role, content: m.content }));
    // Put the live note content into the latest user turn so the model always sees the current version.
    history[history.length - 1] = {
      role: 'user',
      content: `${this.#prompt(ctx, 'Answer the user message below. If (and only if) they ask you to change notes, include a proposal.')}\n\n<user_message>\n${text}\n</user_message>`,
    };
    const live = { text: '', tools: [] };
    this.chatLive.set(notePath, live);
    const onEvent = (e) => {
      if (e.kind === 'delta') live.text += e.text;
      else if (e.kind === 'text') live.text = e.text;
      else if (e.kind === 'tool') { live.tools.push(e.text); live.text = ''; }
    };
    let result;
    try {
      result = await this.provider.generate({
      onEvent,
      task: 'chat',
      schema: ChatReply,
      system: `${SYSTEM}\n\nYou are chatting with the user about the current note. Be concise and concrete.`,
      files: {
        system: `${SYSTEM_FILES}\n\nYou are chatting with the user about the current note. Answer in Markdown, concisely. Edit files ONLY if the user asks you to change notes; for a question, change nothing. Your final reply is shown to the user as the chat answer.`,
        prompt: `${this.#prompt(ctx, 'Answer the user message below. Edit notes only if they ask you to change them.')}\n\n<user_message>\n${text}\n</user_message>`,
      },
      messages: history,
      context: { message: text, ...ctx },
      });
    } finally {
      this.chatLive.delete(notePath);
    }
    const reply = { role: 'assistant', content: result.reply, at: Date.now() };
    if (result.proposal && result.proposal.changes?.length) {
      const run = {
        id: id(), action: 'ask', label: 'Chat proposal', path: notePath, instruction: text, source: 'chat',
        status: 'running', createdAt: Date.now(), summary: '', changes: [], error: null,
      };
      this.runs.push(run);
      await this.#propose(run, result.proposal);
      reply.runId = run.id;
    }
    thread.messages.push(reply);
    await this.#saveChat(thread);
    return thread;
  }

  async clearChat(notePath) {
    await fs.rm(this.#chatFile(notePath), { force: true });
    return { path: notePath, messages: [] };
  }

  // ---------- background suggestions ----------

  /** Called after a note is saved. Debounced; only runs when AI and background agents are on. */
  noteChanged(notePath, content, delayMs = Number(process.env.PHYLLON_SUGGEST_DELAY_MS || 4000)) {
    if (!this.configured || !this.backgroundOn) return;
    if (content.trim().length < 40) return;
    const h = hash(content);
    const cur = this.suggestions.get(notePath);
    if (cur && cur.hash === h) return;
    clearTimeout(this.timers.get(notePath));
    this.suggestions.set(notePath, { status: 'pending', hash: h, tags: cur?.tags || [], links: cur?.links || [] });
    this.timers.set(notePath, setTimeout(() => this.#track(this.suggest(notePath).catch(() => {})), delayMs));
  }

  async suggest(notePath) {
    await this.requireAI();
    const ctx = await this.#context(notePath);
    const h = hash(ctx.note.content);
    this.suggestions.set(notePath, { ...(this.suggestions.get(notePath) || {}), status: 'pending', hash: h });
    try {
      const out = await this.provider.generate({
        task: 'suggest',
        schema: Suggestions,
        system: `${SYSTEM}\n\nYou are a background agent. Suggest tags and links for the current note. Be conservative: only strong, useful suggestions. Return empty lists if nothing fits.`,
        files: {
          system: `${SYSTEM}\n\nYou are a background agent. Suggest tags and links for the current note. Be conservative: only strong, useful suggestions. Return empty lists if nothing fits.`,
          prompt: this.#prompt(ctx, 'Suggest tags and links for the current note.'),
        },
        messages: [{ role: 'user', content: this.#prompt(ctx, 'Suggest tags and links for the current note.') }],
        context: ctx,
      });
      const have = new Set(ctx.note.content.match(/\[\[([^\]|#]+)/g)?.map((s) => s.slice(2).toLowerCase()) || []);
      const titles = new Map(ctx.titles.map((t) => [t.toLowerCase(), t]));
      const existingTags = new Set(parseTags(ctx.note.content));
      const result = {
        status: 'ready', hash: h, at: Date.now(),
        tags: [...new Set(out.tags.map((t) => t.replace(/^#/, '').toLowerCase().replace(/\s+/g, '-')))]
          .filter((t) => t && !existingTags.has(t)).slice(0, 4),
        links: out.links
          .filter((l) => titles.has(l.title.toLowerCase()) && l.title.toLowerCase() !== ctx.note.title.toLowerCase() && !have.has(l.title.toLowerCase()))
          .map((l) => ({ title: titles.get(l.title.toLowerCase()), reason: l.reason }))
          .slice(0, 4),
      };
      this.suggestions.set(notePath, result);
      return result;
    } catch (e) {
      const result = { status: 'error', hash: h, error: e.message, tags: [], links: [] };
      this.suggestions.set(notePath, result);
      return result;
    }
  }

  suggestionsFor(notePath) {
    return this.suggestions.get(notePath) || { status: 'idle', tags: [], links: [] };
  }

  dismissSuggestion(notePath, { tag, link }) {
    const s = this.suggestions.get(notePath);
    if (!s) return this.suggestionsFor(notePath);
    if (tag) s.tags = s.tags.filter((t) => t !== tag);
    if (link) s.links = s.links.filter((l) => l.title !== link);
    return s;
  }

  /** Keep runs and chats attached to a note after it is renamed. */
  async renamed(from, to) {
    for (const r of this.runs) if (r.path === from) r.path = to;
    await this.#save();
    try {
      const t = await this.chat(from);
      if (t.messages.length) {
        t.path = to;
        await this.#saveChat(t);
        await fs.rm(this.#chatFile(from), { force: true });
      }
    } catch {}
    const s = this.suggestions.get(from);
    if (s) { this.suggestions.delete(from); this.suggestions.set(to, s); }
  }
}

function publicRun(r, { full = false } = {}) {
  const events = r.events || [];
  const live = r.status === 'running' || r.status === 'queued';
  const last = [...events].reverse().find((e) => e.kind !== 'status');
  return {
    ...r,
    events: full ? events : live ? events.slice(-30) : undefined,
    activity: last ? last.text.slice(-160) : undefined,
    changes: r.changes.map((c) => ({ ...c, before: undefined, after: undefined })),
  };
}
