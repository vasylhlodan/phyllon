<p align="center">
  <img src="build/icon.png" width="112" alt="Phyllon icon">
</p>

<h1 align="center">Phyllon</h1>

<p align="center"><strong>Notes that think with you.</strong><br>
A free, open-source, AI-first Markdown notes app for Mac.<br>
Plain files in a folder you own. Claude agents that propose changes you review like a pull request.</p>

<p align="center">
  <a href="https://github.com/vasylhlodan/phyllon/releases/latest"><img alt="Download for Mac" src="https://img.shields.io/badge/Download%20for%20Mac-2a7048?style=for-the-badge&logo=apple&logoColor=white"></a>
  &nbsp;<a href="https://phyllon.vercel.app"><img alt="Website" src="https://img.shields.io/badge/Website-phyllon.vercel.app-14532d?style=for-the-badge"></a>
</p>

<p align="center">
  <img alt="MIT license" src="https://img.shields.io/badge/license-MIT-2a7048">
  <img alt="macOS" src="https://img.shields.io/badge/macOS-Apple%20Silicon%20%2B%20Intel-555">
  <img alt="Local first" src="https://img.shields.io/badge/local--first-plain%20.md%20files-555">
</p>

![Phyllon: a Markdown note with live preview, backlinks and an AI action bar](docs/screenshots/editor-light.png)

*Phyllon* comes from the Greek φύλλον: a leaf, and also a page.

## Why Phyllon

- **Your notes are just files.** Plain `.md` in any folder (This Mac, iCloud Drive, Google Drive, Dropbox, OneDrive, an external disk). Open them in anything, sync them with anything, keep them forever. No database, no lock-in.
- **AI that asks first.** Agents continue, rewrite, summarize, link and turn notes into tasks. Every change comes back as a diff you accept or reject, like reviewing a pull request. Nothing is written until you say so.
- **Uses your own Claude subscription.** Agents run through the [Claude Code](https://claude.com/claude-code) CLI already on your Mac. No API key, no extra account, no Phyllon server in the middle.
- **Free and open source.** MIT licensed, no telemetry, no sign-in, no paywall.

![An agent's rewrite of a meeting note, shown as a diff to accept or reject](docs/screenshots/agent-review-light.png)

## Download

1. Get **Phyllon-arm64.dmg** (Apple Silicon) or **Phyllon-x64.dmg** (Intel) from the [latest release](https://github.com/vasylhlodan/phyllon/releases/latest). Zip versions are there too.
2. Drag Phyllon to Applications.
3. **The first time, right-click Phyllon and choose Open**, then Open again. Phyllon is not notarized by Apple yet (that needs a paid developer account), so macOS asks you to confirm once. If macOS says the app is "damaged", run `xattr -dr com.apple.quarantine /Applications/Phyllon.app` in Terminal.
4. For AI features, install Claude Code and run `claude` once to log in. Phyllon finds it and tells you what is missing. Without it, Phyllon is still a complete notes app.

First launch asks where to keep your notes. Changing it later copies or moves them along, verified and never overwriting.

## Features

| | |
|---|---|
| **Live Markdown** | One editor, no Write/Read switch: headings, bold, links, tables, code and checkboxes render as you type. |
| **Links and backlinks** | `[[Wikilinks]]` with autocomplete, backlinks, unlinked mentions, tags, rename-safe links. |
| **Graph view** | See how notes connect: this note and its neighbours, or everything. Filter by tag or folder. |
| **Claude agents** | Continue, Rewrite, Summarize, Find links, Make tasks, Ask. Several run at once with live activity. Review as diffs. |
| **Chat per note** | Ask questions about a note; if you ask for a change it comes back for review. |
| **Version history** | Automatic versions of every note, diff against now, restore with undo. |
| **Pictures** | Paste or drop images; saved as normal files in `attachments/`, resizable. |
| **Pinned notes, folders, trash** | Real folders on disk, drag and drop, macOS Trash with Undo. |
| **Export as PDF** | A clean printed page with headings, code, tables and images. |
| **Light and dark** | Follows the system, or choose. |

<p>
  <img src="docs/screenshots/graph-dark.png" width="49%" alt="Graph view, dark">
  <img src="docs/screenshots/settings-claude-light.png" width="49%" alt="Claude settings: uses your Claude Code login">
</p>

## Privacy

- Notes never leave your Mac unless **you** sync the folder with a service you chose.
- Phyllon has no accounts, analytics or servers. The notes server runs inside the app on `127.0.0.1`.
- Agents run `claude -p` in a **scratch copy** of your notes with file tools only (read, edit, write, search): no shell, no web. Phyllon diffs the copy against your notes and shows the result for review. Anything you ask an agent to do is sent to Anthropic by Claude Code, under your own subscription and its terms.
- `ANTHROPIC_API_KEY` is stripped from the agent's environment so nothing silently bills an API key. (An optional API-key backend exists; you must choose it in settings.)
- App state (chats, agent history, versions) lives in app data, never in your notes folder, so syncing the folder never clashes between devices.

## Build from source

Needs Node 20+ and macOS for the desktop app.

```sh
git clone https://github.com/vasylhlodan/phyllon.git
cd phyllon
npm install
npm run app            # run the desktop app in dev mode
npm run dist:dmg       # build dist/Phyllon-arm64.dmg and .zip
npm run dist:all       # arm64 and x64
```

Run it in a browser instead (any OS), with notes in a folder of your choice:

```sh
npm start -- --vault ~/Notes --port 4321      # http://127.0.0.1:4321
npm run demo                                   # mock AI and a demo folder
```

Tests:

```sh
npm test               # unit and API tests (node:test), `claude` is a fake binary
npm run test:e2e       # Playwright (run `npx playwright install chromium` once)
npm run test:app       # drives the packaged desktop app
```

Signed and notarized release (maintainers, on a Mac with a "Developer ID Application" certificate):

```sh
# once: save notarization credentials in the keychain (asks for an app-specific password)
xcrun notarytool store-credentials phyllon-notary --apple-id <Apple ID email> --team-id <Team ID>

npm run release:mac                       # sign, notarize, staple and verify into dist/
npm run release:mac -- --upload v0.1.0    # ...and replace the assets on that GitHub release
```

## Upgrading from the pre-release "Quire" builds

Phyllon was called Quire before its first public release. Settings, chats, agent history, pins and your notes folder carry over automatically on first launch (nothing is deleted).

## Contributing

Issues and pull requests are welcome, see [CONTRIBUTING.md](CONTRIBUTING.md). Ideas on the list: Windows and Linux builds, saved prompts, multi-note agent edits, plugins.

## License

[MIT](LICENSE) © Vasyl Hlodan. Phyllon is not affiliated with Anthropic or Obsidian. "Claude" is a trademark of Anthropic.
