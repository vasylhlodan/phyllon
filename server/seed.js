// Starter notes for an empty vault.
const NOTES = {
  'Welcome.md': `Phyllon keeps your notes as plain Markdown files in a folder on your computer, and lets AI agents help you write, connect and act on them. Every change an agent makes comes to you as a diff you can accept or reject.

## The basics

- **New note** and **New folder** are at the top of the list on the left. Folders are real folders on your disk.
- **Right-click** a note or folder to rename, duplicate, move or delete it. Drag notes onto folders to move them; links keep working.
- Deleting moves things to the Trash, and a toast lets you **Undo**.
- Link notes with double brackets, like [[Writing with agents]] or [[Ideas]].
- Tag notes with a hash, and nest tags with a slash: #phyllon/getting-started
- Press ⌘K (Ctrl+K) to search, jump to a note or run any command. ⌘/ lists every shortcut.
- Click a [[link]] or #tag, or a checkbox, right in the text. Lines you are not editing show as the finished page.

## Next

Open [[Writing with agents]] to see what the agents can do.
`,
  'Writing with agents.md': `Agents work on a note the way a coding agent works on a branch. You ask, the agent proposes, you review.

- **Draft** continues what you started.
- **Rewrite** tightens a note without changing what it says.
- **Summarize** adds a short summary at the top.
- **Link** connects the note to the rest of your vault.
- **Tasks** turns action items into a checklist note.
- **Chat** answers questions about the note and can propose edits.

A background agent also reads notes after you edit them and suggests tags and links. Nothing changes until you accept it.

See [[Welcome]] for the basics. #phyllon/getting-started
`,
  'Ideas.md': `- a weekly review template that pulls open tasks from every note
- need to try writing morning pages with the timer
- should follow up on the reading list from Welcome

#ideas
`,
};

export async function seedVault(vault) {
  const existing = await vault.scan();
  if (existing.length) return false;
  for (const [p, content] of Object.entries(NOTES)) await vault.write(p, content);
  return true;
}
