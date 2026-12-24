import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { timed, withMessageClock } from './message-clock';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

it('counts the time of each part of a message once, also when two works of a part run together, and not that of another message', async () => {
  const said = vi.fn();
  const one = withMessageClock(async () => {
    await timed('login', () => wait(100));
    await Promise.all([timed('zernio', () => wait(300)), timed('zernio', () => wait(500)), timed('database', () => wait(50))]);
  }, said);
  const two = withMessageClock(() => timed('zernio', () => wait(40)), said);
  await vi.advanceTimersByTimeAsync(1_000);
  await Promise.all([one, two]);
  expect(said.mock.calls).toEqual([[{ zernio: 40, all: 40 }], [{ login: 100, zernio: 500, database: 50, all: 600 }]]);
});

it('counts work that still goes on when the message ends', async () => {
  const said = vi.fn();
  const message = withMessageClock(async () => {
    void timed('zernio', () => wait(9_000));
    await timed('start', () => wait(200));
  }, said);
  await vi.advanceTimersByTimeAsync(200);
  await message;
  expect(said).toHaveBeenCalledExactlyOnceWith({ zernio: 200, start: 200, all: 200 });
});

it('says the times of a message that failed too, and outside a message it only runs the work', async () => {
  const said = vi.fn();
  const failed = withMessageClock(
    () =>
      timed('start', async () => {
        await wait(20);
        throw new Error('no');
      }),
    said,
  );
  const result = expect(failed).rejects.toThrow('no');
  await vi.advanceTimersByTimeAsync(20);
  await result;
  expect(said).toHaveBeenCalledExactlyOnceWith({ start: 20, all: 20 });
  expect(await timed('zernio', async () => 7)).toBe(7);
});
