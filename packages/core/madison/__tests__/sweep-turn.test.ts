import { describe, expect, it } from 'vitest';

import { sweepTurn } from '../repositories/sweep-orders';

const at = (time: string) => new Date(`2026-12-21T${time}Z`);
const run = (time: string, status: 'ok' | 'failed' | 'running' = 'ok', error: string | null = null) => ({
  startedAt: at(time),
  status,
  error,
});
const DIED = 'abandoned: still running past the worker wall clock';
const HOUR = '2026-12-21T14:00:00.000Z';
const turn = (last: ReturnType<typeof run> | undefined, order?: string, now = '14:20:00') => sweepTurn({ last, order, now: at(now) });

describe('what a kind of check does on an ad account now', () => {
  it('is free with no run and no order, and after the run and the order of an hour before', () => {
    expect(turn(undefined)).toEqual({ state: 'free', since: at('14:00:00'), order: HOUR });
    expect(turn(run('13:08:00'), '2026-12-21T13:00:00.000Z')).toMatchObject({ state: 'free', order: HOUR });
    expect(turn(run('13:59:00'), '2026-12-21T13:00:00.000Z', '14:01:00')).toMatchObject({ state: 'free', order: HOUR });
  });

  it('is busy while one runs, also over the end of the hour', () => {
    expect(turn(run('14:19:00', 'running'))).toEqual({ state: 'busy', since: at('14:19:00') });
    expect(turn(run('13:59:00', 'running'), undefined, '14:01:00')).toEqual({ state: 'busy', since: at('13:59:00') });
  });

  it('is busy while its order waits on the queue, and for a quarter of the next hour', () => {
    expect(turn(undefined, HOUR)).toEqual({ state: 'busy', since: at('14:00:00') });
    expect(turn(run('13:08:00'), HOUR)).toEqual({ state: 'busy', since: at('14:00:00') });
    expect(turn(undefined, '2026-12-21T13:00:00.000Z', '14:14:59')).toEqual({ state: 'busy', since: at('13:00:00') });
    expect(turn(undefined, '2026-12-21T13:00:00.000Z', '14:15:00')).toMatchObject({ state: 'free', order: HOUR });
  });

  it('has ended when a run of this hour did, well or not, with its order or without', () => {
    for (const last of [run('14:08:00'), run('14:08:00', 'failed', 'Zernio 500')])
      for (const order of [undefined, HOUR]) expect(turn(last, order)).toEqual({ state: 'ended', since: at('14:08:00') });
  });

  it('is free after a run that died in this hour, and one order more waits', () => {
    const died = run('14:08:00', 'failed', DIED);
    const again = turn(died, HOUR);
    expect(again).toMatchObject({ state: 'free', since: new Date(at('14:08:00').getTime() + 1) });
    const order = again.state === 'free' ? again.order : '';
    expect(order).not.toBe(HOUR);
    expect(turn(died, order)).toMatchObject({ state: 'busy' });
    // One that died in an hour before takes nothing from this hour.
    expect(turn(run('13:08:00', 'failed', DIED), HOUR)).toEqual({ state: 'busy', since: at('14:00:00') });
  });

  it('reads nothing into an order that is no text', () => {
    for (const order of [null, 5, {}, '']) expect(sweepTurn({ last: undefined, order, now: at('14:20:00') }).state).toBe('free');
  });
});
