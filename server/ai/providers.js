// AI providers. "anthropic" calls Claude; "mock" is deterministic and used in tests
// (and for trying the UI without a key when PHYLLON_AI=mock).
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { linkFirstMention, findMentions, parseTags } from '../markdown.js';

export class AIError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

export class AnthropicProvider {
  name = 'anthropic';

  constructor(settings, { baseURL } = {}) {
    this.settings = settings;
    this.baseURL = baseURL; // tests point this at a local fake API
  }

  client() {
    return new Anthropic({ apiKey: this.settings.apiKey, ...(this.baseURL ? { baseURL: this.baseURL } : {}) });
  }

  async generate({ system, messages, schema }) {
    let msg;
    try {
      msg = await this.client().beta.messages.parse({
        model: this.settings.model,
        max_tokens: 16000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: this.settings.effort, format: betaZodOutputFormat(schema) },
        system,
        messages,
      });
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError) throw new AIError('The Anthropic API key was rejected. Check it in AI settings.', 401);
      if (e instanceof Anthropic.PermissionDeniedError) throw new AIError('This API key does not have access to the selected model.', 403);
      if (e instanceof Anthropic.NotFoundError) throw new AIError(`Model not found: ${this.settings.model}`, 404);
      if (e instanceof Anthropic.RateLimitError) throw new AIError('Rate limited by the Anthropic API. Try again in a moment.', 429);
      if (e instanceof Anthropic.APIError) throw new AIError(`Anthropic API error${e.status ? ` ${e.status}` : ''}: ${e.message}`);
      throw new AIError(`Could not reach the Anthropic API: ${e.message}`);
    }
    if (msg.stop_reason === 'refusal') throw new AIError('Claude declined this request.', 422);
    if (msg.stop_reason === 'max_tokens') throw new AIError('The answer was too long and got cut off. Try a smaller request.', 422);
    if (!msg.parsed_output) throw new AIError('Claude returned an answer that could not be parsed.');
    return msg.parsed_output;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Deterministic stand-in for Claude. Works from the structured `context`, not the prompt. */
export class MockProvider {
  name = 'mock';

  constructor({ delayMs = Number(process.env.PHYLLON_MOCK_DELAY_MS || 0) } = {}) {
    this.delayMs = delayMs;
    this.calls = [];
  }

  async generate(req) {
    this.calls.push(req);
    if (this.delayMs) await sleep(this.delayMs);
    const { task, context: c } = req;
    if (c?.instruction?.includes('MOCK_FAIL')) throw new AIError('Mock failure requested', 500);
    if (task === 'chat') return mockChat(c);
    if (task === 'suggest') return mockSuggest(c);
    return mockAction(c);
  }
}

function sentenceCase(text) {
  return text
    .split('\n')
    .map((line) => {
      if (!/^[a-z]/.test(line)) return line;
      let l = line[0].toUpperCase() + line.slice(1);
      if (!/[.!?:;,)]$/.test(l)) l += '.';
      return l;
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
}

function firstSentence(text) {
  const body = text.split('\n').filter((l) => l.trim() && !l.startsWith('#')).join(' ');
  const m = body.match(/^(.+?[.!?])(\s|$)/);
  return (m ? m[1] : body).slice(0, 200) || 'This note is empty.';
}

function mockAction(c) {
  const { action, note, titles = [], instruction = '' } = c;
  const content = note.content;
  const update = (next, summary) => ({ summary, changes: [{ path: note.path, action: 'update', content: next }] });
  switch (action) {
    case 'summarize': {
      const block = `> **Summary:** ${firstSentence(content)}\n\n`;
      const lines = content.split('\n');
      if (lines[0]?.startsWith('# ')) return update(`${lines[0]}\n\n${block}${lines.slice(1).join('\n').replace(/^\n+/, '')}`, 'Added a one-line summary at the top.');
      return update(block + content, 'Added a one-line summary at the top.');
    }
    case 'rewrite':
      return update(sentenceCase(content), `Tidied capitalisation and punctuation${instruction ? ` (${instruction})` : ''}.`);
    case 'draft':
      return update(`${content.replace(/\s+$/, '')}\n\n## Next steps\n\n- Expand on ${note.title}\n- Add examples\n`, 'Continued the draft with a next-steps section.');
    case 'link': {
      let next = content;
      const linked = [];
      for (const t of titles) {
        if (t === note.title) continue;
        const out = linkFirstMention(next, t);
        if (out) { next = out; linked.push(t); }
      }
      if (!linked.length) return { summary: 'No related notes are mentioned in this note.', changes: [] };
      return update(next, `Linked ${linked.map((t) => `[[${t}]]`).join(', ')}.`);
    }
    case 'tasks': {
      const items = content
        .split('\n')
        .map((l) => l.replace(/^\s*[-*+]\s+(\[[ xX]\]\s+)?/, '').trim())
        .filter((l) => /\b(todo|need to|should|must|follow up|send|call|book|fix|write)\b/i.test(l));
      const list = (items.length ? items : [`Review ${note.title}`]).map((t) => `- [ ] ${t.replace(/^todo:?\s*/i, '')}`);
      const taskPath = `Tasks - ${note.title}.md`;
      return {
        summary: `Pulled ${list.length} task(s) into a new note and linked it.`,
        changes: [
          { path: taskPath, action: 'create', content: `# Tasks - ${note.title}\n\nFrom [[${note.title}]]\n\n${list.join('\n')}\n` },
          { path: note.path, action: 'update', content: `${content.replace(/\s+$/, '')}\n\nTasks: [[Tasks - ${note.title}]]\n` },
        ],
      };
    }
    default:
      return update(`${content.replace(/\s+$/, '')}\n\n> Agent note: ${instruction || 'done'}\n`, `Followed the instruction: ${instruction}`);
  }
}

function mockChat(c) {
  const last = c.message;
  const words = c.note.content.split(/\s+/).filter(Boolean).length;
  const wantsEdit = /\b(add|append|change|rewrite|edit|insert)\b/i.test(last);
  return {
    reply: `Mock answer about **${c.note.title}** (${words} words). You said: "${last}"`,
    proposal: wantsEdit
      ? {
          summary: 'Appended your request to the note.',
          changes: [{ path: c.note.path, action: 'update', content: `${c.note.content.replace(/\s+$/, '')}\n\n- ${last}\n` }],
        }
      : null,
  };
}

function mockSuggest(c) {
  const existing = new Set(parseTags(c.note.content));
  const tags = c.note.title
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 3 && !existing.has(w))
    .slice(0, 2);
  const links = c.titles
    .filter((t) => t !== c.note.title && findMentions(c.note.content, t).length)
    .slice(0, 4)
    .map((title) => ({ title, reason: 'Mentioned in this note' }));
  return { tags, links };
}
