// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';

import { ErrorBanner } from '@/app/(app)/paged-list';
import { NoticeBar } from '@/components/shell/NoticeBar';

import { Callout } from '../callout';
import { WarningText } from '../marks';

afterEach(cleanup);

it('a line that warns has a mark, because its text has no colour of its own', () => {
  render(<WarningText>This spends more</WarningText>);
  const line = screen.getByText('This spends more');
  expect(line.querySelectorAll('[data-mark="warning"][aria-hidden="true"]')).toHaveLength(1);
  expect(line.className).toContain('text-foreground');
});

it('an error has another mark than a notice, and only an error is announced at once', () => {
  const iconOf = (text: string) => screen.getByText(text).closest('[data-slot]')!.querySelector('svg')!.innerHTML;
  render(
    <>
      <Callout tone="info">A notice</Callout>
      <Callout tone="danger">An error</Callout>
      <NoticeBar tone="info" title="A bar" />
      <NoticeBar tone="danger" title="A bar with an error" />
    </>,
  );
  expect(iconOf('An error')).not.toBe(iconOf('A notice'));
  expect(iconOf('A bar with an error')).toBe(iconOf('An error'));
  expect(iconOf('A bar')).toBe(iconOf('A notice'));
  expect(screen.getAllByRole('alert').map((one) => one.textContent)).toEqual(['An error', 'A bar with an error']);
});

it('a list that failed has the mark of an error, and no colour of its own', () => {
  render(<ErrorBanner message="The list did not load." />);
  const banner = screen.getByRole('alert');
  expect(banner.querySelectorAll('[data-mark="error"]')).toHaveLength(1);
  expect(banner.outerHTML).not.toMatch(/(text|bg|border)-danger/);
});
