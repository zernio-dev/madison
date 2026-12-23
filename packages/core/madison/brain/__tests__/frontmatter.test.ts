import { expect, it } from 'vitest';
import { readableMarkdown } from '../frontmatter';

it('takes the front matter away, and its title becomes the heading when the text has none', () => {
  expect(readableMarkdown('---\ntitle: "A: b"\ntags:\n  - x\n---\n\nWords.')).toBe('# A: b\n\nWords.');
  expect(readableMarkdown('---\r\ntitle: A\r\n---\r\n# Own\r\n')).toBe('# Own\r\n');
  expect(readableMarkdown('---\nupdated: 2026-12-01\n---\nWords.')).toBe('Words.');
});

it('keeps a text that only starts with a line', () => {
  for (const text of ['---\nWords.\n---\nMore.', '---\nNote: this\nstays here\n---\nMore.', '---\ntitle: no end', '# Plain', ''])
    expect(readableMarkdown(text)).toBe(text);
});
