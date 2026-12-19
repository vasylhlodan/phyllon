// Writes a small, realistic notes folder for screenshots and trying the app. Usage: node scripts/demo-vault.mjs <dir>
import fs from 'node:fs';
import path from 'node:path';

const notes = {
  'Welcome.md': `# Welcome to Phyllon

Phyllon keeps your notes as plain Markdown files in a folder you choose. Nothing is locked in: open the same folder in any editor, sync it with iCloud or Git, and it still works.

## Start here

- Write in the editor. Headings, **bold**, lists and links render as you type.
- Link notes with double brackets, like [[Launch plan]] or [[Reading list]].
- Select an AI action under the title (**Continue**, **Rewrite**, **Summarize**, **Find links**, **Make tasks**, **Ask…**). The agent proposes a change and you review it like a pull request.
- Press ⌘K to jump anywhere, and ⇧⌘G to see how your notes connect.

#welcome #start
`,
  'Projects/Launch plan.md': `# Launch plan

We want to ship the first public version before the end of the month. Related: [[Roadmap]], [[Meeting notes]].

## Goals

- A calm, fast editor that feels like writing, not configuring
- AI that proposes changes instead of making them silently
- Notes that stay plain Markdown forever

## This week

- [x] Pick a name and an icon
- [x] Write the README
- [ ] Record a 60 second demo
- [ ] Publish the website
- [ ] Post to Hacker News

## Risks

The biggest risk is trust. People will only let an agent near their notes if every change is visible first, so the review screen has to be excellent. See [[Writing with agents]].

#project #launch
`,
  'Projects/Roadmap.md': `# Roadmap

What comes after [[Launch plan]].

| Quarter | Theme | Highlights |
| --- | --- | --- |
| Now | Foundations | Live preview, folders, history, graph view |
| Next | Agents | Background suggestions, saved prompts, multi-note edits |
| Later | Everywhere | Windows and Linux builds, plugins |

\`\`\`js
// a plugin could be this small
export default { name: 'word-count', run: (note) => note.text.split(/\\s+/).length };
\`\`\`

#project #planning
`,
  'Projects/Meeting notes.md': `# Meeting notes

Weekly sync, Thursday. People: Ana, Ben, Chloe.

we talked about the launch and everyone agreed its mostly ready. Ben wants to cut the plugin idea from v1 because it adds alot of surface area. Ana will write the demo script and Chloe will collect feedback from the beta group, we should also decide on the name for the website, maybe Ana can ask around. next meeting we look at the numbers from the beta and decide about the release date. Also remember to thank the people who tested early builds.

Related: [[Launch plan]]

#meeting
`,
  'Ideas/Writing with agents.md': `# Writing with agents

An agent should behave like a careful colleague: it reads the note, suggests an edit, and waits for a yes.

## Principles

1. **Diffs, not surprises.** Every change comes back as a diff you accept or reject.
2. **Your subscription, your data.** Agents run through your own Claude Code login, on this Mac.
3. **Small scope.** File tools only: no shell, no web, no network from the agent.

> The best tool is the one you forget is there, until you need it.

See also [[Launch plan]] and [[Second brain]].

#ideas #ai
`,
  'Ideas/Second brain.md': `# Second brain

Notes are only useful when you can find them again. Links beat folders, tags beat memory.

- Link related ideas as you write: [[Writing with agents]], [[Atomic notes]]
- Let the graph show clusters you did not plan
- Review once a week

#ideas #pkm
`,
  'Ideas/Atomic notes.md': `# Atomic notes

One idea per note, titled as a claim. Small notes link better and combine into longer pieces later.

Examples live in [[Second brain]] and [[Reading list]].

#ideas #pkm
`,
  'Reading/Reading list.md': `# Reading list

## Now

- *How to Take Smart Notes* by Sönke Ahrens: about [[Atomic notes]]
- *The Pragmatic Programmer*

## Later

- *A Pattern Language*
- *Seeing Like a State*

#reading
`,
  'Reading/Notes on Smart Notes.md': `# Notes on Smart Notes

Key idea: writing is the thinking, not the record of it. Connects to [[Second brain]] and [[Reading list]].

#reading #pkm
`,
  'Journal/2026-12-18.md': `# Friday, 18 December

Slow morning, then a good run at the launch plan. The review screen finally feels right. Walk at sunset.

- Wrote the README intro
- Planned next week: [[Launch plan]]

#journal
`,
  'Journal/2026-12-19.md': `# Saturday, 19 December

Rested. Read a few chapters from [[Reading list]]. Thinking about how notes could grow like a garden: some need pruning, some just need time.

#journal
`,
};

export const rewrites = {
  'Meeting notes': `# Meeting notes

Weekly sync, Thursday. People: Ana, Ben, Chloe.

## Decisions

- The launch is mostly ready.
- Ben wants to cut the plugin idea from v1: it adds a lot of surface area.

## Actions

- [ ] Ana: write the demo script and ask around about the website name
- [ ] Chloe: collect feedback from the beta group
- [ ] Everyone: thank the early testers

## Next meeting

Review the beta numbers and decide on the release date.

Related: [[Launch plan]]

#meeting
`,
};

export function writeDemoVault(dir) {
  for (const [rel, text] of Object.entries(notes)) {
    const f = path.join(dir, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${path.resolve(process.argv[1])}`).href) {
  const dir = process.argv[2];
  if (!dir) { console.error('Usage: node scripts/demo-vault.mjs <dir>'); process.exit(1); }
  writeDemoVault(path.resolve(dir));
  console.log(`Demo notes written to ${path.resolve(dir)}`);
}
