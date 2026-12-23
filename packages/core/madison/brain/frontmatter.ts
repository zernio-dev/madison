// Client-safe and Workers-safe: no node imports. The front matter of a brain file: `key: value` lines between a first `---` and
// the next one (as apps/server/src/catalog.ts parseFrontmatter).

/** Where the front matter ends (its closing `---`), or -1 when the text has none. */
const endOf = (text: string): number => (text.startsWith('---') ? text.indexOf('\n---', 3) : -1);

export function parseFrontmatter(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const end = endOf(text);
  if (end === -1) return out;
  for (const line of text.slice(3, end).split('\n')) {
    const colon = line.indexOf(':');
    if (colon <= 0 || /^\s/.test(line)) continue;
    out[line.slice(0, colon).trim()] = line
      .slice(colon + 1)
      .trim()
      .replace(/^(["'])(.*)\1$/, '$2');
  }
  return out;
}

/** A line of front matter: `key: value`, a part of the value before it, a comment, or nothing. */
const isField = (line: string): boolean => /^(?:[\w-]+:|\s|- |#|$)/.test(line);

/** A Markdown file as a person reads it: no front matter, and its title as the heading when the text has none of its own. */
export function readableMarkdown(text: string): string {
  const fields = parseFrontmatter(text);
  // A text that starts with a line (`---`) and goes on with words is no front matter: it stays whole.
  if (Object.keys(fields).length === 0 || !text.slice(0, endOf(text)).split('\n').slice(1).every(isField)) return text;
  const body = text
    .slice(endOf(text) + 4)
    .replace(/^[^\n]*\n?/, '')
    .trimStart();
  if (!fields.title || /^# /.test(body)) return body;
  return `# ${fields.title}\n\n${body}`;
}
