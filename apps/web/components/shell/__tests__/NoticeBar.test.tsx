// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it } from 'vitest';
import { NoticeBar, NoticeSlotProvider } from '../NoticeBar';

afterEach(cleanup);

function Shell() {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <>
      <div ref={setSlot} data-testid="slot" />
      <div data-testid="page">
        <NoticeSlotProvider value={slot}>
          <NoticeBar tone="warning" title="A connection is down." action={<button type="button">Repair</button>}>
            Ana repairs it.
          </NoticeBar>
        </NoticeSlotProvider>
      </div>
    </>
  );
}

it('shows over the app what a page has to say, and not in the page', () => {
  render(<Shell />);
  expect(screen.getByTestId('slot').textContent).toBe('A connection is down. Ana repairs it.Repair');
  expect(screen.getByTestId('page').textContent).toBe('');
});

it('stays in its place with no shell around', () => {
  const { container } = render(<NoticeBar tone="danger" title="The brain is full." />);
  expect(container.textContent).toBe('The brain is full.');
  expect(screen.getByRole('alert')).toBeTruthy();
});
