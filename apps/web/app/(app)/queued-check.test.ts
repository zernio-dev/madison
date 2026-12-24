import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { endOfChecks } from './queued-check';

const QUEUED = '2026-12-21T14:20:00.000Z';
const OLD = { status: 'ok', startedAt: '2026-12-21T13:00:00.000Z', finishedAt: '2026-12-21T13:01:00.000Z' };
const STARTED = { status: 'running', startedAt: '2026-12-21T14:20:30.000Z', finishedAt: null };
const ended = (at: string, opened = 0) => ({ ...STARTED, status: 'ok', finishedAt: at, counts: { opened } });
const GOOGLE_END = '2026-12-21T14:21:10.000Z';
const META_END = '2026-12-21T14:23:10.000Z';
/** What each platform's feed says, look after look; the last one stays. */
let looks: Record<string, Array<object | null>>;
let asked: string[];
/** The queue dropped the order. */
let gone: boolean;
let nextAt: string | null;
let cloud: boolean;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(QUEUED) });
  asked = [];
  gone = false;
  cloud = true;
  nextAt = '2026-12-21T15:07:00.000Z';
  vi.stubGlobal('fetch', async (url: string) => {
    const platform = new URL(url, 'http://madison.test').searchParams.get('platform') ?? 'none';
    asked.push(platform);
    const mine = looks[platform]!;
    const last = mine.length > 1 ? mine.shift() : mine[0];
    if (last === null) return Response.json({ error: 'busy' }, { status: 503 });
    // Before its run ended, the order waits or the check runs.
    const running = !gone && !(last as typeof OLD).finishedAt?.startsWith('2026-12-21T14');
    return Response.json({ status: { kinds: { hourly: { last, running, nextAt } } } });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const wait = async (platforms: ('google' | 'meta')[], since = QUEUED) => {
  const end = endOfChecks('hourly', Object.fromEntries(platforms.map((platform) => [platform, since])), { cloud }).catch(
    (error: Error) => error.message,
  );
  await vi.advanceTimersByTimeAsync(6 * 60 * 1000);
  return end;
};

it('waits for the run that started after the press, past the one before it and a look with no answer', async () => {
  looks = { google: [OLD, null, STARTED, ended(GOOGLE_END)] };
  expect(await wait(['google'])).toEqual({ endedAt: GOOGLE_END, opened: 0 });
});

it('ends with the last platform, and looks only at those that got an order', async () => {
  looks = { google: [ended(GOOGLE_END, 1)], meta: [OLD, STARTED, ended(META_END, 2)] };
  expect(await wait(['google', 'meta'])).toEqual({ endedAt: META_END, opened: 3 });
  // Google ran in this hour already: only Meta is on the queue, and Google's feed says nothing about it.
  asked = [];
  looks = { google: [OLD], meta: [STARTED, ended(META_END)] };
  expect(await wait(['meta'])).toEqual({ endedAt: META_END, opened: 0 });
  expect(new Set(asked)).toEqual(new Set(['meta']));
});

it('answers at the first look with a check that ended before the press', async () => {
  looks = { google: [OLD] };
  const end = endOfChecks('hourly', { google: OLD.startedAt }, { cloud });
  await vi.advanceTimersByTimeAsync(0);
  expect(await end).toEqual({ endedAt: OLD.finishedAt, opened: 0, before: true });
  expect(asked).toEqual(['google']);
});

it('names the platform whose run failed, and refuses nothing when one still waits: the page goes on saying that it runs', async () => {
  looks = { google: [STARTED, { ...ended(GOOGLE_END), status: 'failed' }], meta: [STARTED, ended(META_END)] };
  expect(await wait(['google', 'meta'])).toMatch(
    /^The hourly check of Google Ads failed .*\d\d:21\. The next one starts by itself at \d\d:07\.$/,
  );
  looks = { google: [STARTED, { ...ended(GOOGLE_END), status: 'parked' }] };
  expect(await wait(['google'])).toMatch(
    /^The hourly check of Google Ads got no data from Zernio\. The next one starts by itself at \d\d:07\.$/,
  );
  looks = { google: [ended(GOOGLE_END)], meta: [OLD] };
  expect(await wait(['google', 'meta'])).toBeNull();
});

it('says that a check has not started when its order is gone, and does not wait five minutes for it', async () => {
  gone = true;
  looks = { google: [OLD] };
  const end = endOfChecks('hourly', { google: QUEUED }, { cloud }).catch((error: Error) => error.message);
  await vi.advanceTimersByTimeAsync(6_000);
  expect(await end).toMatch(/^The hourly check of Google Ads has not started yet\. The next one starts by itself at \d\d:07\.$/);
  // Nothing is planned while the schedule is off.
  nextAt = null;
  const off = endOfChecks('hourly', { google: QUEUED }, { cloud }).catch((error: Error) => error.message);
  await vi.advanceTimersByTimeAsync(6_000);
  expect(await off).toBe('The hourly check of Google Ads has not started yet.');
  // One look without the order is no proof: the run may begin just then.
  gone = false;
  looks = {
    google: [{ ...OLD, finishedAt: '2026-12-21T14:00:00.000Z', startedAt: '2026-12-21T13:59:00.000Z' }, STARTED, ended(GOOGLE_END)],
  };
  expect(await wait(['google'])).toEqual({ endedAt: GOOGLE_END, opened: 0 });
});

it('says of a check that ended badly before the press that it ran already, and when another one can come', async () => {
  const press = async (last: object) => {
    looks = { google: [last] };
    const end = endOfChecks('hourly', { google: QUEUED }, { cloud }).catch((error: Error) => error);
    await vi.advanceTimersByTimeAsync(0);
    return (await end) as Error & { details?: { reason?: string } };
  };
  const failed = { ...ended(GOOGLE_END), status: 'failed' };
  const parked = { ...ended(GOOGLE_END), status: 'parked' };
  expect((await press(failed)).message).toMatch(
    /^The hourly check of Google Ads ran already at \d\d:21 and failed\. The next one starts by itself at \d\d:07\.$/,
  );
  nextAt = null;
  expect((await press(failed)).message).toMatch(/ran already at \d\d:21 and failed\. You can start one again at \d\d:00\.$/);
  // In the cloud another press in this hour gives the same answer. A self-hosted Madison starts a new one.
  expect((await press(parked)).details?.reason).toBeUndefined();
  cloud = false;
  const again = await press(parked);
  expect(again.message).toMatch(/ran already at \d\d:21 and got no data from Zernio\.$/);
  expect(again.details?.reason).toBe('again');
});
