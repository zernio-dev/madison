// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MessageResponse } from '../message';

const table = [
  '| Campaign | Spend | Clicks | CPC | Conversions |',
  '|---|---|---|---|---|',
  '| Brand search | 120.50 | 340 | 0.35 | 12 |',
].join('\n');

describe('a table in a chat answer', () => {
  it('has phone classes only behind max-sm, so the desktop table is as before', async () => {
    const { container } = render(<MessageResponse>{table}</MessageResponse>);
    await screen.findByText('Brand search');
    const root = container.firstElementChild as HTMLElement;
    const classes = root.className.split(/\s+/);
    for (const part of ['table-header-cell', 'table-cell']) {
      const mine = classes.filter((name) => name.includes(`data-streamdown=${part}`));
      expect(mine.length).toBeGreaterThan(0);
      // Every one of them is a phone class: none applies without `max-sm:`.
      for (const name of mine) expect(name.startsWith('max-sm:')).toBe(true);
      expect(mine.some((name) => name.endsWith(':px-2'))).toBe(true);
      expect(mine.some((name) => name.endsWith(':break-words'))).toBe(true);
    }
    expect(classes).toContain('max-sm:[&_[data-streamdown=table-header-cell]]:whitespace-normal');
  });
});
