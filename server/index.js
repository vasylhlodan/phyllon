#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const vaultDir = path.resolve(arg('vault') || process.env.PHYLLON_VAULT || path.join(here, '..', 'data', 'vault'));
const port = Number(arg('port') || process.env.PORT || 4321);
const host = process.env.HOST || '127.0.0.1';

const { server, agents, settings } = await createApp({ vaultDir, configDir: arg('config') || process.env.PHYLLON_CONFIG_DIR || undefined });
await agents.provider?.check?.();
server.listen(port, host, () => {
  const ai = agents.configured ? `${agents.provider.name} (${agents.provider.name === 'claude-code' ? settings.claudeModel : settings.model})` : 'not set up (log in to Claude Code, or add a key in AI settings)';
  console.log(`Phyllon is running at http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
  console.log(`Vault: ${vaultDir}`);
  console.log(`AI:    ${ai}`);
});
