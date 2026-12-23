// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { ServiceStopPanel } from './ServiceStopPanel';

afterEach(cleanup);

const actions = { stopAction: async () => {}, startAction: async () => {} };
const staffStop = { at: new Date('2026-12-22T01:02:03Z'), reason: 'a leak' };

describe('ServiceStopPanel', () => {
  it('while Madison runs, offers the stop only, which needs a reason and the word STOP', () => {
    render(<ServiceStopPanel byDeploy={false} staffStop={null} {...actions} />);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Start Madison again')).toBeNull();
    const word = screen.getByLabelText<HTMLInputElement>('Type STOP to confirm');
    expect([word.required, screen.getByLabelText<HTMLInputElement>('Why stop').required]).toEqual([true, true]);
    expect(new RegExp(`^(?:${word.pattern})$`).test('STOP')).toBe(true);
    expect(new RegExp(`^(?:${word.pattern})$`).test('stop')).toBe(false);
  });

  it('says since when and why staff stopped it, and offers the start', () => {
    render(<ServiceStopPanel byDeploy={false} staffStop={staffStop} {...actions} />);
    expect(screen.getByRole('alert').textContent).toContain('Stopped here at 2026-12-22 01:02 UTC: a leak');
    expect(screen.getByRole('button', { name: 'Start Madison again' })).toBeTruthy();
    expect(screen.queryByLabelText('Type STOP to confirm')).toBeNull();
  });

  it('says that only the workflow ends a stop of the workflow', () => {
    render(<ServiceStopPanel byDeploy staffStop={null} {...actions} />);
    expect(screen.getByRole('alert').textContent).toContain('Run it with "start" to end that stop.');
    expect(screen.queryByText('Start Madison again')).toBeNull();
  });
});
