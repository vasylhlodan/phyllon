// Headings of a note, for the tick marks beside the scrollbar. Pure, so it is easy to test.
/** Headings of a Markdown text (outside code fences): [{ level, text, pos }]. */
export function headingsOf(text) {
  const out = [];
  let fence = false;
  let pos = 0;
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    else if (!fence) {
      const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
      if (m) out.push({ level: m[1].length, text: m[2].replace(/[*_`]/g, ''), pos });
    }
    pos += line.length + 1;
  }
  return out;
}
