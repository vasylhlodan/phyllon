import { z } from 'zod';

export const ChangeSet = z.object({
  summary: z.string().describe('One or two sentences describing what you changed and why.'),
  changes: z.array(z.object({
    path: z.string().describe('Vault-relative path of the note, e.g. "Projects/Launch.md".'),
    action: z.enum(['update', 'create']),
    content: z.string().describe('The complete new Markdown content of the note.'),
  })),
});

export const ChatReply = z.object({
  reply: z.string().describe('Your answer to the user, in Markdown.'),
  proposal: ChangeSet.nullable().describe('Proposed edits if the user asked you to change notes, otherwise null.'),
});

export const Suggestions = z.object({
  tags: z.array(z.string()).describe('Up to 4 lowercase tags (without #) that fit this note and are not already on it.'),
  links: z.array(z.object({
    title: z.string().describe('Exact title of an existing note.'),
    reason: z.string().describe('Short reason, under 12 words.'),
  })).describe('Up to 4 existing notes this note should link to.'),
});
