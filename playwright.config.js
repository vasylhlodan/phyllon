import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const fake = path.resolve('tests/fixtures/fake-claude.mjs');

// Servers: one with the mock AI provider, one with no AI configured at all.
const server = (port, env, name, pre = '') => ({
  command: `rm -rf data/e2e-${name} && ${pre}node server/index.js --vault data/e2e-${name}/vault --config data/e2e-${name}/config --port ${port}`,
  url: `http://127.0.0.1:${port}/api/vault`,
  reuseExistingServer: false,
  env: { ANTHROPIC_API_KEY: '', ...env },
  stdout: 'ignore',
});

// A fake HOME with a Claude login in an Orca-style profile folder, for the onboarding test.
const fakeHome = path.resolve('data/e2e-ccprofile/home');
const profile = path.join(fakeHome, 'Library/Application Support/orca/claude-profiles/abc123/home');

// A fake HOME with a Google Drive folder; the notes live inside it, so the location screen has a cloud folder to show.
const locHome = path.resolve('data/e2e-loc/home');
const drive = path.join(locHome, 'Library/CloudStorage/GoogleDrive-me@example.com/My Drive');

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 30_000,
  expect: { timeout: 6_000 },
  reporter: [['list']],
  use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, trace: 'retain-on-failure' },
  projects: [
    { name: 'claude-code', testMatch: /claude-code\.spec\.js/, use: { baseURL: 'http://127.0.0.1:4522' } },
    { name: 'claude-login', testMatch: /claude-login\.spec\.js/, use: { baseURL: 'http://127.0.0.1:4523' } },
    { name: 'claude-missing', testMatch: /claude-missing\.spec\.js/, use: { baseURL: 'http://127.0.0.1:4524' } },
    { name: 'onboarding', testMatch: /onboarding\.spec\.js/, use: { baseURL: 'http://127.0.0.1:4525' } },
    { name: 'location', testMatch: /location\.spec\.js/, use: { baseURL: 'http://127.0.0.1:4526' } },
    { name: 'quickwins', testMatch: /quickwins\.spec\.js/, use: { baseURL: 'http://127.0.0.1:4527' } },
    { name: 'mock-ai', testMatch: /(app|editor|tree)\.spec\.js/, use: { baseURL: 'http://127.0.0.1:4520' } },
    { name: 'no-ai', testMatch: /no-ai\.spec\.js/, use: { baseURL: 'http://127.0.0.1:4521' } },
  ],
  webServer: [
    {
      command: `rm -rf data/e2e-loc && mkdir -p '${drive}' && node server/index.js --vault '${drive}/Phyllon' --config data/e2e-loc/config --port 4526`,
      url: 'http://127.0.0.1:4526/api/vault', reuseExistingServer: false, stdout: 'ignore',
      env: { ANTHROPIC_API_KEY: '', PHYLLON_AI: 'mock', HOME: locHome },
    },
    server(4527, { PHYLLON_AI: 'mock' }, 'quick'),
    server(4525, { PHYLLON_AI: 'claude-code', PHYLLON_CLAUDE_BIN: fake, FAKE_CLAUDE_LOGIN_DIR: profile, HOME: fakeHome, PHYLLON_TERMINAL: 'off' }, 'ccprofile',
      `mkdir -p '${profile}' && echo '{}' > '${profile}/.claude.json' && `),
    server(4522, { PHYLLON_AI: 'claude-code', PHYLLON_CLAUDE_BIN: fake, FAKE_CLAUDE_DELAY_MS: '500' }, 'cc'),
    server(4523, { PHYLLON_AI: 'claude-code', PHYLLON_CLAUDE_BIN: fake, FAKE_CLAUDE_LOGGED_IN: '0', PHYLLON_TERMINAL: 'off' }, 'cclogin'),
    server(4524, { PHYLLON_AI: 'claude-code', PHYLLON_CLAUDE_BIN: '/nonexistent/claude' }, 'ccmissing'),
    server(4520, { PHYLLON_AI: 'mock', PHYLLON_MOCK_DELAY_MS: '300', PHYLLON_SUGGEST_DELAY_MS: '200' }, 'mock'),
    server(4521, { PHYLLON_AI: 'anthropic' }, 'noai'),
  ],
});
