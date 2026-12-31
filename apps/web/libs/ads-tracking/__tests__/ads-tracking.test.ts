import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { adsTracking } from '../config';
import { firstConnection, reportSignUp } from '../report';
import { ASK_FIRST, visitorOf } from '../visitor';

// What the ads bring: who is reported, what goes out, and that a self-hosted Madison has no way to send. Every request goes to a stub.

const SET = { ZERNIO_TRACKING_KEY: 'made-up-key', ZERNIO_TRACKING_PROFILE_ID: 'made-up-profile' };
const CLOUD = { MADISON_MODE: 'cloud', ZERNIO_URL: 'https://zernio.test', ...SET };
const YES = '_zid=visitor-1; madison_ads=yes';
const from = (country: string | null, cookie = YES) => new Headers({ cookie, ...(country === null ? {} : { 'cf-ipcountry': country }) });

/** The installs that must never send, each with both settings there. */
const NOT_THE_CLOUD: [string, Record<string, string>][] = [
  ['a self-hosted install', { MADISON_AUTH: 'local', ...SET }],
  ['local login in cloud mode', { MADISON_AUTH: 'local', MADISON_MODE: 'cloud', ...SET }],
  ['the single hosted install', { ...SET }],
  ['a wrong mode', { MADISON_MODE: 'clouds', ...SET }],
];
/** The cloud, without what it needs. */
const NOT_SET: [string, Record<string, string>][] = [
  ['no setting', { MADISON_MODE: 'cloud' }],
  ['no key', { ...CLOUD, ZERNIO_TRACKING_KEY: '' }],
  ['a key that the deploy switched off', { ...CLOUD, ZERNIO_TRACKING_KEY: '-' }],
  ['no profile', { ...CLOUD, ZERNIO_TRACKING_PROFILE_ID: ' ' }],
];

const fetched = vi.fn<typeof fetch>();
const accepted = () => new Response('{}', { status: 202 });
const sent = () =>
  fetched.mock.calls.map(([url, init]) => ({
    url: String(url),
    headers: new Headers(init?.headers),
    text: String(init?.body),
    body: JSON.parse(String(init?.body)),
  }));
let logged: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2027-01-02T03:04:05Z'));
  fetched.mockReset().mockImplementation(async () => accepted());
  vi.stubGlobal('fetch', fetched);
  logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the settings', () => {
  it('are on only for the cloud with both values', () => {
    expect(adsTracking({ ...CLOUD, ZERNIO_TRACKING_KEY: ' made-up-key ' })).toEqual({ key: 'made-up-key', profileId: 'made-up-profile' });
  });

  it.each(['made-up\nkey', 'made-up\r\nkey', 'made-up key', 'made-up-k\u00e9y'])('are off with a badly pasted key: %j', (key) => {
    expect(adsTracking({ ...CLOUD, ZERNIO_TRACKING_KEY: key })).toBeNull();
  });

  it.each([...NOT_THE_CLOUD, ...NOT_SET])('%s: nothing is sent, and the database is not asked', async (_name, settings) => {
    expect(adsTracking(settings)).toBeNull();
    const isNeverConnected = vi.fn(async () => true);
    reportSignUp(from('US'), 'user-1', settings);
    (await firstConnection(from('US'), 'workspace-1', { settings, isNeverConnected }))();
    await vi.runAllTimersAsync();
    expect(fetched).not.toHaveBeenCalled();
    expect(isNeverConnected).not.toHaveBeenCalled();
  });
});

describe('who is reported', () => {
  it.each([
    ['an open country, nobody asked', from('US', '_zid=visitor-1'), { id: 'visitor-1', country: 'US', saidYes: false }],
    ['an open country, with a yes', from('us'), { id: 'visitor-1', country: 'US', saidYes: true }],
    ['Germany with a yes', from('DE'), { id: 'visitor-1', country: 'DE', saidYes: true }],
    ['a country that is not known, with a yes', from('XX'), { id: 'visitor-1', country: null, saidYes: true }],
    ['Tor, with a yes', from('T1'), { id: 'visitor-1', country: null, saidYes: true }],
    ['no country, with a yes', from(null), { id: 'visitor-1', country: null, saidYes: true }],
    ['Germany with no yes', from('DE', '_zid=visitor-1'), null],
    ['the UK with no yes', from('GB', '_zid=visitor-1'), null],
    ['Switzerland with another value', from('CH', '_zid=visitor-1; madison_ads=no'), null],
    ['a country that is not known, with no yes', from('XX', '_zid=visitor-1'), null],
    ['Tor, with no yes', from('T1', '_zid=visitor-1'), null],
    ['no country, with no yes', from(null, '_zid=visitor-1'), null],
    ['nobody who was on the website', from('US', 'other=1'), null],
    ['a yes with no visit', from('US', 'madison_ads=yes'), null],
    ['an id that is not one', from('US', '_zid=a%20b'), null],
    ['no request', null, null],
  ])('%s', (_name, headers, expected) => {
    expect(visitorOf(headers)).toEqual(expected);
  });

  it('asks in the same countries as the website', () => {
    const { rewrites } = JSON.parse(readFileSync(new URL('../../../../landing/vercel.json', import.meta.url), 'utf8')) as {
      rewrites: { destination: string; has?: { value: string }[] }[];
    };
    const asked = rewrites.find((one) => one.destination === '/region-ask.txt' && one.has)!.has![0]!.value;
    expect([...ASK_FIRST].sort()).toEqual(asked.replace(/[()]/g, '').split('|').sort());
  });
});

describe('what goes out', () => {
  it('is the event, the visitor, the country and the yes, and nothing else of the person', async () => {
    reportSignUp(from('DE', `other=person@example.org; ${YES}`), 'user-1', CLOUD);
    await vi.runAllTimersAsync();
    const [{ url, headers, text, body }] = sent() as [ReturnType<typeof sent>[number]];
    expect(url).toBe('https://zernio.test/v2/tracking/events');
    expect(headers.get('authorization')).toBe('Bearer made-up-key');
    const eventId = headers.get('idempotency-key');
    expect(eventId).toMatch(/^signUp-[0-9a-f]{32}$/);
    expect(body).toEqual({
      profileId: 'made-up-profile',
      events: [
        {
          eventName: 'MadisonSignUp',
          eventTime: Date.parse('2027-01-02T03:04:05Z') / 1000,
          eventId,
          actionSource: 'web',
          user: { visitorId: 'visitor-1', country: 'DE' },
          consent: { adStorage: 'GRANTED', adUserData: 'GRANTED', analyticsStorage: 'GRANTED' },
        },
      ],
    });
    expect(text).not.toContain('user-1');
    expect(text).not.toContain('example.org');
  });

  it('says no yes that nobody gave', async () => {
    reportSignUp(from('US', '_zid=visitor-1'), 'user-1', CLOUD);
    await vi.runAllTimersAsync();
    expect(sent()[0]!.body.events[0]).not.toHaveProperty('consent');
  });

  it('has one id for a person and for a workspace, however often it goes', async () => {
    const connected = async (workspaceId: string) =>
      (await firstConnection(from('US'), workspaceId, { settings: CLOUD, isNeverConnected: async () => true }))();
    reportSignUp(from('US'), 'one', CLOUD);
    reportSignUp(from('DE'), 'one', CLOUD);
    reportSignUp(from('US'), 'two', CLOUD);
    await connected('one');
    await connected('one');
    await vi.runAllTimersAsync();
    const ids = sent().map(({ headers }) => headers.get('idempotency-key'));
    expect(ids[1]).toBe(ids[0]);
    expect(ids[4]).toBe(ids[3]);
    expect(new Set(ids).size).toBe(3);
    expect(sent()[3]!.body.events[0].eventName).toBe('MadisonConnected');
  });
});

describe('a connection', () => {
  it('is not reported before it is stored, or when the workspace was connected before, or when that is not known', async () => {
    await firstConnection(from('US'), 'workspace-1', { settings: CLOUD, isNeverConnected: async () => true });
    (await firstConnection(from('US'), 'workspace-1', { settings: CLOUD, isNeverConnected: async () => false }))();
    const broken = async () => {
      throw new Error('the database is away');
    };
    (await firstConnection(from('US'), 'workspace-1', { settings: CLOUD, isNeverConnected: broken }))();
    await vi.runAllTimersAsync();
    expect(fetched).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledOnce();
  });
});

describe('a failure', () => {
  it.each([
    ['a network error', () => Promise.reject(new TypeError('fetch failed'))],
    ['a 409, while the first one runs', async () => new Response('', { status: 409 })],
    ['a 429', async () => new Response('', { status: 429 })],
    ['a 503', async () => new Response('', { status: 503 })],
  ])('%s is tried once more, with the same key and body', async (_name, fail) => {
    fetched.mockImplementationOnce(fail);
    reportSignUp(from('US'), 'user-1', CLOUD);
    await vi.runAllTimersAsync();
    const [first, second, ...more] = sent();
    expect(more).toEqual([]);
    expect(second!.text).toBe(first!.text);
    expect(second!.headers.get('idempotency-key')).toBe(first!.headers.get('idempotency-key'));
    expect(logged).not.toHaveBeenCalled();
  });

  it('ends after the second try, with one line in the log that has no key and no person', async () => {
    fetched.mockImplementation(async () => new Response('', { status: 503 }));
    expect(reportSignUp(from('US'), 'user-1', CLOUD)).toBeUndefined();
    await vi.runAllTimersAsync();
    expect(fetched).toHaveBeenCalledTimes(2);
    expect(logged).toHaveBeenCalledOnce();
    expect(JSON.stringify(logged.mock.calls)).not.toMatch(/made-up-key|user-1|visitor-1/);
  });

  it('is not tried again when Zernio refuses the event', async () => {
    fetched.mockImplementation(async () => new Response('', { status: 422 }));
    reportSignUp(from('US'), 'user-1', CLOUD);
    await vi.runAllTimersAsync();
    expect(fetched).toHaveBeenCalledOnce();
    expect(logged).toHaveBeenCalledOnce();
  });
});
