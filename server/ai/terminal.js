// Open Terminal.app on a `claude` login, without Apple Events (so macOS shows no "control Terminal" prompt):
// write a small .command file and let `open` hand it to Terminal.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** Quote one shell word. */
export const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** The command a person would type to log in, with the config folder if it is not the default one. */
export function loginCommand({ bin, configDir } = {}) {
  const claude = bin && bin !== 'claude' ? shq(bin) : 'claude';
  return `${configDir ? `export CLAUDE_CONFIG_DIR=${shq(configDir)}; ` : ''}${claude} auth login`;
}

export async function openLoginTerminal({ bin, configDir, platform = process.platform, run = spawn, dir = os.tmpdir() } = {}) {
  const command = loginCommand({ bin, configDir });
  if (platform !== 'darwin') return { opened: false, command };
  const file = path.join(await fs.mkdtemp(path.join(dir, 'phyllon-login-')), 'Log in to Claude Code.command');
  const script = [
    '#!/bin/zsh -l',
    'clear',
    'echo "Phyllon: logging in to Claude Code"',
    'echo',
    command,
    'echo',
    'echo "When this says you are logged in, go back to Phyllon and press Check again. You can close this window."',
    '',
  ].join('\n');
  await fs.writeFile(file, script, { mode: 0o755 });
  await new Promise((resolve, reject) => {
    const child = run('open', ['-a', 'Terminal', file], { stdio: 'ignore' });
    child.on('error', reject);
    child.on('close', (code) => (code ? reject(new Error(`open exited with ${code}`)) : resolve()));
  });
  return { opened: true, command, file };
}
