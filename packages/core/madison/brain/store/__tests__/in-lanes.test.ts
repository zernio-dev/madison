import { expect, it } from 'vitest';
import { inLanes } from '../in-lanes';

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

it('runs as many at a time as it may, and gives the results in the order of the items', async () => {
  let now = 0;
  let most = 0;
  const results = await inLanes([5, 1, 4, 2, 3, 0, 6], 3, async (ms) => {
    most = Math.max(most, ++now);
    await pause(ms);
    now -= 1;
    return ms * 10;
  });
  expect(results).toEqual([50, 10, 40, 20, 30, 0, 60]);
  expect(most).toBe(3);
  expect(await inLanes([], 3, async () => 1)).toEqual([]);
});

it('starts nothing after a failure, and throws it when the ones that run have ended', async () => {
  const ended: number[] = [];
  const run = inLanes([1, 2, 3, 4, 5, 6], 3, async (item) => {
    if (item === 2) throw new Error('two');
    await pause(5);
    ended.push(item);
  });
  await expect(run).rejects.toThrow('two');
  expect(ended).toEqual([1, 3]);
});
