import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { endOfQueued } from './queued-check';

const QUEUED = '2026-12-21T14:20:00.000Z';
const OLD = { status: 'ok', startedAt: '2026-12-21T13:00:00.000Z', finishedAt: '2026-12-21T13:01:00.000Z' };
const STARTED = { status: 'running', startedAt: '2026-12-21T14:20:30.000Z', finishedAt: null };
const ended = (at: string) => ({ ...STARTED, status: 'ok', finishedAt: at });
const GOOGLE_END = '2026-12-21T14:21:10.000Z';
const META_END = '2026-12-21T14:23:10.000Z';
/** What each platform's feed says, look after look; the last one stays. */
let looks: Record<string, Array<object | null>>;
let asked: string[];

beforeEach(() => {
  vi.useFakeTimers();
  asked = [];
  vi.stubGlobal('fetch', async (url: string) => {
    const platform = new URL(url, 'http://madison.test').searchParams.get('platform') ?? 'none';
    asked.push(platform);
    const mine = looks[platform]!;
    const last = mine.length > 1 ? mine.shift() : mine[0];
    if (last === null) return Response.json({ error: 'busy' }, { status: 503 });
    return Response.json({ status: { kinds: { hourly: { last } } } });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const wait = async (platforms: ('google' | 'meta')[]) => {
  const end = endOfQueued('hourly', { queuedAt: QUEUED, platforms }).catch((error: Error) => error.message);
  await vi.advanceTimersByTimeAsync(6 * 60 * 1000);
  return end;
};

it('waits for the run that started after the press, past the one before it and a look with no answer', async () => {
  looks = { google: [OLD, null, STARTED, ended(GOOGLE_END)] };
  expect(await wait(['google'])).toBe(GOOGLE_END);
});

it('ends with the last platform, and looks only at those that got an order', async () => {
  looks = { google: [ended(GOOGLE_END)], meta: [OLD, STARTED, ended(META_END)] };
  expect(await wait(['google', 'meta'])).toBe(META_END);
  // Google ran in this hour already: only Meta is on the queue, and Google's feed says nothing about it.
  asked = [];
  looks = { google: [OLD], meta: [ended(META_END)] };
  expect(await wait(['meta'])).toBe(META_END);
  expect(new Set(asked)).toEqual(new Set(['meta']));
});

it('names the platform whose run failed, or still waits for its turn', async () => {
  looks = { google: [{ ...ended(GOOGLE_END), status: 'failed' }], meta: [ended(META_END)] };
  expect(await wait(['google', 'meta'])).toBe('The hourly check of Google Ads did not finish. The next one runs by itself.');
  looks = { google: [ended(GOOGLE_END)], meta: [OLD] };
  expect(await wait(['google', 'meta'])).toBe('The hourly check of Meta Ads still waits for its turn. Look again in a few minutes.');
});
