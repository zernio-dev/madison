// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RuleDraft, UserRule } from '@madison/core/madison/user-rules/contract';
import { LONG_LIMIT_MS } from '@/libs/timed-fetch';
import { createRule, updateRule } from './rules-api';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('never says that a rule was not made when its save ends by the time limit: Zernio may have made it', async () => {
  const never = (_url: string, init: RequestInit) =>
    new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
  vi.stubGlobal('fetch', vi.fn(never));
  const draft = { name: 'Spend' } as RuleDraft;
  const saves = [
    createRule({ requestId: 'r', active: false, draft }),
    updateRule({ rule: { id: '6'.repeat(24), version: 1 } as unknown as UserRule, draft }),
  ].map((save) => save.catch((error: Error) => error.message));
  await vi.advanceTimersByTimeAsync(LONG_LIMIT_MS);
  const words = 'Madison did not answer in time. It may still be done: look before you try again.';
  expect(await Promise.all(saves)).toEqual([words, words]);
});
