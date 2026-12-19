#!/usr/bin/env node
// Build Phyllon for Mac, sign it with the Developer ID certificate on this Mac,
// notarize it with Apple, staple the tickets, and check Gatekeeper accepts it.
//
//   npm run release:mac                     build + sign + notarize into dist/
//   npm run release:mac -- --upload v0.1.1  ...then replace the assets on that GitHub release
//   npm run release:mac -- --no-notarize    sign only (quick local check)
//   npm run release:mac -- --arm64          one architecture only
//
// One-time setup (stores an app-specific password in the login keychain):
//   xcrun notarytool store-credentials phyllon-notary --apple-id YOU@example.com --team-id TEAMID
// Override the profile name with APPLE_KEYCHAIN_PROFILE, the certificate with PHYLLON_SIGN_IDENTITY.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (f) => (args.includes(f) ? args[args.indexOf(f) + 1] : undefined);
const notarize = !flag('--no-notarize');
const upload = opt('--upload');
const archs = ['--arm64', '--x64'].filter(flag);
const profile = process.env.APPLE_KEYCHAIN_PROFILE || 'phyllon-notary';

const run = (cmd, a, o = {}) => {
  console.log(`\n$ ${cmd} ${a.join(' ')}`);
  const r = spawnSync(cmd, a, { stdio: 'inherit', cwd: root, ...o });
  if (r.status !== 0) die(`${cmd} failed (exit ${r.status})`);
};
const out = (cmd, a) => execFileSync(cmd, a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
function die(msg) {
  console.error(`\n✖ ${msg}`);
  process.exit(1);
}

if (process.platform !== 'darwin') die('Run this on a Mac.');

// 1. Find the Developer ID Application certificate.
const ids = out('security', ['find-identity', '-v', '-p', 'codesigning']);
const wanted = process.env.PHYLLON_SIGN_IDENTITY;
const match = ids.split('\n').map((l) => l.match(/"Developer ID Application: (.+)"/)).find((m) => m && (!wanted || m[1].includes(wanted)));
if (!match) die('No "Developer ID Application" certificate in the keychain. Create one at developer.apple.com > Certificates.');
const identity = match[1]; // "Name (TEAMID)" — electron-builder wants it without the prefix
console.log(`Signing as: Developer ID Application: ${identity}`);

// 2. Check notarization credentials before spending minutes on a build.
if (notarize) {
  try {
    out('xcrun', ['notarytool', 'history', '--keychain-profile', profile]);
  } catch {
    const team = identity.match(/\(([A-Z0-9]{10})\)$/)?.[1] || 'TEAMID';
    die(`No notarization credentials saved as "${profile}". Run once:\n\n  xcrun notarytool store-credentials ${profile} --apple-id <your Apple ID email> --team-id ${team}\n\nIt asks for an app-specific password (appleid.apple.com > Sign-In and Security > App-Specific Passwords).`);
  }
}

// 3. Build with a release config: Developer ID, hardened runtime, notarization.
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const config = {
  ...pkg.build,
  mac: {
    ...pkg.build.mac,
    identity,
    hardenedRuntime: true,
    gatekeeperAssess: false,
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
    notarize,
  },
  dmg: { ...pkg.build.dmg, sign: true },
};
const cfgFile = path.join(os.tmpdir(), `phyllon-release-${process.pid}.json`);
fs.writeFileSync(cfgFile, JSON.stringify(config, null, 2));
fs.rmSync(path.join(root, 'dist'), { recursive: true, force: true });
run('npm', ['run', 'build:editor', '--silent']);
run('npx', ['electron-builder', '--mac', 'dmg', 'zip', ...(archs.length ? archs : ['--arm64', '--x64']), '--publish', 'never', '--config', cfgFile], {
  env: { ...process.env, APPLE_KEYCHAIN_PROFILE: profile, CSC_IDENTITY_AUTO_DISCOVERY: 'true' },
});
fs.rmSync(cfgFile, { force: true });

const dist = path.join(root, 'dist');
const files = fs.readdirSync(dist);
const dmgs = files.filter((f) => f.endsWith('.dmg')).map((f) => path.join(dist, f));
const zips = files.filter((f) => f.endsWith('.zip')).map((f) => path.join(dist, f));
const apps = fs.readdirSync(dist, { withFileTypes: true })
  .filter((d) => d.isDirectory() && d.name.startsWith('mac'))
  .map((d) => path.join(dist, d.name, `${pkg.build.productName}.app`))
  .filter((p) => fs.existsSync(p));

// 4. electron-builder notarizes and staples the .app; the .dmg is notarized and stapled here.
if (notarize) {
  for (const dmg of dmgs) {
    run('xcrun', ['notarytool', 'submit', dmg, '--keychain-profile', profile, '--wait']);
    run('xcrun', ['stapler', 'staple', dmg]);
  }
}

// 5. Verify what users will get.
for (const app of apps) {
  run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app]);
  if (notarize) {
    run('xcrun', ['stapler', 'validate', app]);
    run('spctl', ['--assess', '--type', 'execute', '--verbose=4', app]);
  }
}
for (const dmg of dmgs) {
  run('codesign', ['--verify', '--verbose=2', dmg]);
  if (notarize) {
    run('xcrun', ['stapler', 'validate', dmg]);
    run('spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', '--verbose=4', dmg]);
  }
}
if (notarize) {
  // The zip must contain the stapled app too.
  for (const zip of zips) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'phyllon-zip-'));
    run('ditto', ['-x', '-k', zip, tmp]);
    run('xcrun', ['stapler', 'validate', path.join(tmp, `${pkg.build.productName}.app`)]);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// 6. Checksums, and optionally upload.
const assets = [...dmgs, ...zips].map((f) => path.basename(f)).sort();
fs.writeFileSync(path.join(dist, 'SHA256SUMS.txt'), out('shasum', ['-a', '256', ...assets.map((a) => path.join('dist', a))]).replaceAll('dist/', ''));
if (upload) {
  // Always target the repo in package.json (this folder may sit inside another git repo).
  const repo = String(pkg.repository?.url || '').match(/github\.com[/:]([^/]+\/[^/.]+)/)?.[1];
  if (!repo) die('package.json has no GitHub repository url');
  // Create the release for a new tag; replace assets on an existing one.
  if (spawnSync('gh', ['release', 'view', upload, '-R', repo], { cwd: root, stdio: 'ignore' }).status !== 0) {
    run('gh', ['release', 'create', upload, '-R', repo, '--generate-notes', '--title', `${pkg.build.productName} ${upload.replace(/^v/, '')}`]);
  }
  run('gh', ['release', 'upload', upload, '-R', repo, ...assets.map((a) => path.join('dist', a)), 'dist/SHA256SUMS.txt', '--clobber']);
}
console.log(`\n✔ ${notarize ? 'Signed and notarized' : 'Signed (not notarized)'}: ${assets.join(', ')}${upload ? ` — uploaded to ${upload}` : ''}`);
