// AI settings: API key, model and toggles. Stored outside the vault so a key
// never ends up in a synced notes folder.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

export const DEFAULT_MODEL = 'claude-opus-5-5';
export const DEFAULT_EFFORT = 'medium';
export const DEFAULT_CLAUDE_MODEL = 'sonnet'; // alias understood by the claude CLI
export const PROVIDERS = ['claude-code', 'api'];
/** Bump when the agent's reach changes (tools, what leaves the machine) so people are asked again. */
export const CONSENT_VERSION = 1;

export class Settings {
  constructor(configDir = process.env.PHYLLON_CONFIG_DIR || path.join(os.homedir(), '.config', 'phyllon'), env = process.env) {
    this.file = path.join(configDir, 'settings.json');
    this.env = env;
    this.data = {};
    this.defaultProvider = 'claude-code'; // what to use until the user picks one
  }

  async load() {
    try {
      this.data = JSON.parse(await fs.readFile(this.file, 'utf8'));
    } catch {
      this.data = {};
    }
    return this;
  }

  async update(patch) {
    const next = { ...this.data };
    if ('apiKey' in patch) {
      const k = String(patch.apiKey || '').trim();
      if (k) next.apiKey = k;
      else delete next.apiKey;
    }
    if (patch.provider !== undefined) next.provider = PROVIDERS.includes(patch.provider) ? patch.provider : 'claude-code';
    if (patch.claudeModel !== undefined) next.claudeModel = String(patch.claudeModel).trim() || DEFAULT_CLAUDE_MODEL;
    if (patch.claudePath !== undefined) {
      const c = String(patch.claudePath || '').trim();
      if (c) next.claudePath = c;
      else delete next.claudePath;
    }
    if (patch.claudeConfigDir !== undefined) {
      const c = String(patch.claudeConfigDir || '').trim();
      if (c) next.claudeConfigDir = c;
      else delete next.claudeConfigDir;
    }
    if (patch.aiConsent !== undefined) {
      if (patch.aiConsent) next.aiConsent = { version: CONSENT_VERSION, at: new Date().toISOString() };
      else delete next.aiConsent;
    }
    if (patch.maxConcurrent !== undefined) next.maxConcurrent = Math.min(8, Math.max(1, Number(patch.maxConcurrent) || 3));
    if (patch.model !== undefined) next.model = String(patch.model).trim() || DEFAULT_MODEL;
    if (patch.effort !== undefined) next.effort = ['low', 'medium', 'high', 'xhigh', 'max'].includes(patch.effort) ? patch.effort : DEFAULT_EFFORT;
    if (patch.backgroundAgents !== undefined) next.backgroundAgents = !!patch.backgroundAgents;
    this.data = next;
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(this.file, JSON.stringify(next, null, 2), { mode: 0o600 });
    return this;
  }

  /** Which backend runs the agents: the local Claude Code login (default) or an Anthropic API key. */
  get provider() {
    return PROVIDERS.includes(this.data.provider) ? this.data.provider : this.defaultProvider;
  }

  /** Has the person explicitly allowed Phyllon to run Claude Code on their notes? */
  get aiConsent() {
    return this.data.aiConsent?.version === CONSENT_VERSION;
  }

  get aiConsentAt() {
    return this.aiConsent ? this.data.aiConsent.at || null : null;
  }

  get claudeModel() {
    return this.env.PHYLLON_CLAUDE_MODEL || this.data.claudeModel || DEFAULT_CLAUDE_MODEL;
  }

  get claudePath() {
    return this.data.claudePath || '';
  }

  get claudeConfigDir() {
    return this.data.claudeConfigDir || '';
  }

  get maxConcurrent() {
    return this.data.maxConcurrent || 3;
  }

  get apiKey() {
    return this.env.ANTHROPIC_API_KEY || this.data.apiKey || '';
  }

  get keySource() {
    if (this.env.ANTHROPIC_API_KEY) return 'env';
    if (this.data.apiKey) return 'settings';
    return null;
  }

  get model() {
    return this.env.PHYLLON_MODEL || this.data.model || DEFAULT_MODEL;
  }

  get effort() {
    return this.data.effort || DEFAULT_EFFORT;
  }

  /** undefined = never chosen (the default depends on the backend). */
  get backgroundAgents() {
    return this.data.backgroundAgents;
  }
}
