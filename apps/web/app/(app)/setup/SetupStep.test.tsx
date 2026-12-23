// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';

import { SetupStep } from './SetupStep';

afterEach(cleanup);

const markerOf = (title: string) => screen.getByRole('group', { name: title }).querySelector('span[aria-hidden]')!;

it('never shows an empty marker: a number, the tick of a done step, or the sign of a row that needs attention', () => {
  render(
    <>
      <SetupStep title="Numbered" state="current" marker={2} />
      <SetupStep title="Done" state="done" marker={1} />
      <SetupStep title="Zernio" state="current" />
      <SetupStep title="Claude Code" state="waiting" />
    </>,
  );
  expect(markerOf('Numbered').textContent).toBe('2');
  for (const title of ['Done', 'Zernio', 'Claude Code']) expect(markerOf(title).querySelector('svg'), title).not.toBeNull();
  expect(markerOf('Zernio').className).toContain('text-warning');
  expect(markerOf('Numbered').className).not.toContain('text-warning');
});
