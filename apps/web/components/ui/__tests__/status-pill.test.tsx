// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';

import { StatusDot } from '../status-dot';
import { StatusPill } from '../status-pill';

afterEach(cleanup);

it('a label says its state without a colour: a dark edge with a mark needs a person, a check works, the rest is plain', () => {
  render(
    <>
      <StatusPill label="Connected" variant="success" />
      <StatusPill label="Not monitored" variant="warning" />
      <StatusPill label="Login ended" variant="danger" />
      <StatusPill label="Create" variant="info" />
      <StatusPill label="Off" variant="neutral" />
      <StatusDot tone="danger" />
    </>,
  );
  const look = (label: string) => {
    const pill = screen.getByText(label);
    return [pill.className.includes('border-foreground'), pill.querySelectorAll('svg').length];
  };
  expect(['Connected', 'Not monitored', 'Login ended', 'Create', 'Off'].map(look)).toEqual([
    [false, 1],
    [true, 1],
    [true, 1],
    [false, 0],
    [false, 0],
  ]);
  const marks = ['Connected', 'Not monitored', 'Login ended'].map((label) => screen.getByText(label).querySelector('svg')!.innerHTML);
  expect(new Set(marks).size).toBe(3);
  expect(document.body.innerHTML).not.toMatch(/(text|bg|border)-(success|warning|danger|info)/);
});
