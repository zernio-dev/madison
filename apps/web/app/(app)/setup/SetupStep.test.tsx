// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';

import { SetupStep } from './SetupStep';

afterEach(cleanup);

const markerOf = (title: string) => screen.getByRole('group', { name: title }).querySelector('span[aria-hidden]')!;

it('has a plain tick for a done step, and a sign for a row that needs attention', () => {
  render(
    <>
      <SetupStep title="Done" state="done" />
      <SetupStep title="Ready" state="done">
        Open
      </SetupStep>
      <SetupStep title="Zernio" state="current" />
      <SetupStep title="Claude Code" state="waiting" />
    </>,
  );
  // A done step is one line.
  expect(screen.getByRole('group', { name: 'Done' }).querySelector('svg')).not.toBeNull();
  for (const title of ['Zernio', 'Claude Code']) {
    expect(markerOf(title).querySelector('svg'), title).not.toBeNull();
    expect(markerOf(title).innerHTML).not.toBe(markerOf('Ready').innerHTML);
    expect(markerOf(title).className).not.toMatch(/warning|success/);
  }
});
