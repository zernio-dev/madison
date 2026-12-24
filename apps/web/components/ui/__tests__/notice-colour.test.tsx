// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';

import { NoticeBar } from '@/components/shell/NoticeBar';

import { Callout } from '../callout';

afterEach(cleanup);

it.each(['info', 'success', 'warning', 'danger'] as const)('a notice of the kind "%s" is black and has no colour of its own', (tone) => {
  render(
    <>
      <Callout tone={tone}>In the page</Callout>
      <NoticeBar tone={tone} title="Over the page" />
    </>,
  );
  for (const [text, slot] of [
    ['In the page', 'callout'],
    ['Over the page', 'notice-bar'],
  ]) {
    const notice = screen.getByText(text).closest(`[data-slot="${slot}"]`)!;
    expect(notice.className).toContain('text-foreground');
    expect(notice.outerHTML).not.toMatch(/(text|bg|border)-(info|success|warning|danger)/);
  }
});
