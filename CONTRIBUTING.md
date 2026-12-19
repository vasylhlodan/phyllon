# Contributing to Phyllon

Thanks for helping. Phyllon is a small codebase: a plain Node server (no framework), a plain ES-module front end (no build step except the CodeMirror editor bundle), and an Electron shell.

## Setup

```sh
npm install
npm run app          # desktop app in dev mode
npm start -- --vault ~/Notes   # or in a browser at http://127.0.0.1:4321
```

## Before you open a pull request

```sh
npm test             # unit tests
npm run test:e2e     # Playwright (npx playwright install chromium once)
```

Automated tests must never call the real Claude API or CLI. Use the fake binary in `tests/fixtures/fake-claude.mjs` or `PHYLLON_AI=mock`.

## Guidelines

- Keep notes as plain Markdown files. Never add a database or hidden state to the notes folder (app state belongs in app data).
- Every AI change must go through the review step. Agents never write to the notes directly.
- Small, focused pull requests with a test where it makes sense. Match the surrounding style.
- Do not commit personal paths, API keys or real notes. Screenshots come from `npm run screenshots` (demo notes only).
- Be kind. See the [Contributor Covenant](https://www.contributor-covenant.org/version/2/1/code_of_conduct/) for the spirit.

## Project layout

```
electron/     desktop shell (window, menus, notes location)
server/       HTTP API, vault, agents, Claude Code integration
public/       front end
editor-src/   CodeMirror 6 live-preview editor (bundled into public/vendor)
scripts/      demo notes, screenshots, editor build
tests/        unit, e2e, desktop-app tests
site/         the promo website (static)
```

## Releases

Pushing a tag like `v0.2.0` runs `.github/workflows/release.yml`, which builds the macOS dmg and zip (arm64 and x64) and attaches them to a GitHub release.
