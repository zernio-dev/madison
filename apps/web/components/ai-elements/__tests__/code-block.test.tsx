// @vitest-environment jsdom
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** Colours each line whole: the test is about which text a block shows, not about its colours. */
vi.mock('shiki', () => ({
  createHighlighter: async () => ({
    getLoadedLanguages: () => ['markdown'],
    codeToTokens: (code: string) => ({
      bg: '#fff',
      fg: '#000',
      tokens: code.split('\n').map((content) => [{ content, color: '#123456' }]),
    }),
  }),
}));

import { CodeBlock } from '../code-block';

const COLOURED = 'code span span[style*="rgb(18, 52, 86)"]';

afterEach(cleanup);

/** The text that a block shows: each line is a span of its own. */
const shown = (container: HTMLElement) =>
  [...container.querySelectorAll('code > span')].map((line) => line.textContent?.replace(/\n$/, '')).join('\n');

/** Two files of the same length with the same start and the same end: only one number in the middle is another one. */
const file = (amount: string, lines: number) => {
  const around = Array.from({ length: lines }, (_, index) => `- Line ${index} of the notes about the campaigns of this week.`).join('\n');
  return `${around}\nDaily limit: ${amount} EUR\n${around}`;
};

describe('CodeBlock', () => {
  it.each([
    ['a short text', 3],
    ['a very long text', 400],
  ])('shows its own text beside one that differs only in the middle: %s', async (_, lines) => {
    const first = render(<CodeBlock code={file('0500', lines)} language="markdown" />);
    // The first text has its colours, so they are kept for the next block.
    await waitFor(() => expect(first.container.querySelector(COLOURED)).toBeTruthy());
    expect(shown(first.container)).toBe(file('0500', lines));

    const second = render(<CodeBlock code={file('9500', lines)} language="markdown" />);
    expect(shown(second.container)).toBe(file('9500', lines));
    await waitFor(() => expect(second.container.querySelector(COLOURED)).toBeTruthy());
    expect(shown(second.container)).toBe(file('9500', lines));
    expect(shown(first.container)).toBe(file('0500', lines));
  });
});
