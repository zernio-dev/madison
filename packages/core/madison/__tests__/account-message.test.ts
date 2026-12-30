import { describe, expect, it } from 'vitest';
import { type AccountMessage, firstMessage, firstReview, messageWords, type NoReview } from '../feed/account-message';

const NOW = new Date('2026-12-25T07:10:00Z');
const MADRID = 'Europe/Madrid';
const noReport = (over: object = {}): AccountMessage => ({
  kind: 'no-report',
  since: '2026-12-25T05:00:00.000Z',
  nextAt: '2026-12-26T05:00:00.000Z',
  tooMuch: true,
  ...over,
});
const notActive: AccountMessage = { kind: 'not-active' };
const part: AccountMessage = { kind: 'missing-days', missing: { from: '2026-08-28', to: '2026-10-05' } };
const stopped: AccountMessage = { kind: 'stopped', nextAt: '2026-12-25T08:07:00.000Z' };
const words = (message: AccountMessage, platform: 'google' | 'meta' = 'meta', timeZone = MADRID) => {
  const { title, text } = messageWords(message, { platform, now: NOW, timeZone });
  return [title, text];
};

describe('the words of a message', () => {
  it('say that there is no daily report today, why, and when Madison tries again in the time of the reader', () => {
    expect(words(noReport())).toEqual([
      'No daily report of Meta Ads today',
      'Meta has too much data to send at once. Madison tries again tomorrow at 06:00.',
    ]);
    expect(words(noReport(), 'meta', 'America/New_York')[1]).toBe(
      'Meta has too much data to send at once. Madison tries again tomorrow at 00:00.',
    );
  });

  it('name the first day without a report from the second one on', () => {
    expect(words(noReport({ since: '2026-12-23T05:00:00.000Z' }))[0]).toBe('No daily report of Meta Ads since 23 Dec');
  });

  it('say another reason in their own words, the second try of the same day, and no time when none is planned', () => {
    const other = (nextAt: string | null) => words(noReport({ tooMuch: false, nextAt }), 'google')[1];
    expect(other('2026-12-25T10:00:00.000Z')).toBe('Madison could not read the numbers of Google Ads. Madison tries again at 11:00.');
    expect(other('2026-12-25T07:00:00.000Z')).toBe('Madison could not read the numbers of Google Ads. Madison tries again soon.');
    expect(other(null)).toBe('Madison could not read the numbers of Google Ads.');
  });

  it('say that the ad account is not active at Google, and which days are missing', () => {
    expect(words(notActive, 'google')).toEqual([
      'Google says that this ad account is not active',
      'Madison gets no new numbers until it is active again in Google Ads.',
    ]);
    expect(words(part)).toEqual(['The numbers of 28 Aug to 5 Oct are missing: Meta had too much data to send.', null]);
  });
});

describe('the words of the stopped checks', () => {
  const say = (over: object) => {
    const { title, text } = messageWords(stopped, { platform: 'meta', now: NOW, timeZone: MADRID, ...over });
    return [title, text];
  };
  it('say why and what to do, and to a person who may not connect whom to ask', () => {
    expect(say({})).toEqual([
      'Madison stopped the checks of Meta Ads, because it no longer finds this connection in Zernio.',
      'Connect it again to start the checks.',
    ]);
    expect(say({ mayConnect: false })[1]).toBe('Ask the owner to connect it again.');
    expect(say({ mayConnect: null })[1]).toBeNull();
  });
  it('say when the checks start, once the connection is back', () => {
    expect(say({ isBack: true })).toEqual(['Meta Ads is connected again', 'The checks start at 09:07.']);
    expect(say({ isBack: true, now: new Date('2026-12-25T08:08:00Z') })[1]).toBe('The checks start soon.');
  });
});

describe('the words of a failed review', () => {
  const TOMORROW = ' The next one comes tomorrow at 06:00.';
  const failed = (over: object) =>
    ({
      kind: 'no-review',
      reason: 'other',
      provider: 'gemini',
      since: NOW.toISOString(),
      nextAt: '2026-12-26T05:00:00.000Z',
      ...over,
    }) as NoReview;
  const say = (over: object, more: object = {}) => {
    const { title, text } = messageWords(failed(over), { platform: 'google', isOnly: true, now: NOW, timeZone: MADRID, ...more });
    expect(text).toBeNull();
    return title.replace(/^No daily report today: /, '');
  };

  it.each([
    ['credit', 'claude', `add credit at Anthropic.${TOMORROW}`, `the owner must add credit at Anthropic.${TOMORROW}`],
    [
      'limit',
      'claude',
      `check your key and billing at Anthropic.${TOMORROW}`,
      `the owner must check the key and billing at Anthropic.${TOMORROW}`,
    ],
    ['no-key', 'codex', 'add your OpenAI key.', 'the owner must add the OpenAI key.'],
    ['key', 'claude', 'Anthropic refused your key.', 'the owner must change the Anthropic key.'],
    ['login', 'claude', 'log in to Anthropic again.', 'the owner must log in to Anthropic again.'],
    ['plan', 'claude', 'your Claude plan reached its limit.', 'the Claude plan reached its limit.'],
    ['no-quota', 'gemini', 'your Google key has no quota for this model.', 'the owner must choose another model.'],
    ['day', 'gemini', 'your Google key used all its calls for the day.', 'the Google key used all its calls for the day.'],
    ['model', 'claude', 'your key cannot use the chosen model.', 'the owner must choose another model.'],
    [
      'feature',
      'claude',
      'your Anthropic organization does not allow a feature that Madison needs.',
      'the owner must choose another provider.',
    ],
    ['place', 'claude', 'Anthropic does not offer its API here.', 'the owner must choose another provider.'],
  ])('tell an owner what to do, and a member that an owner does it: %s', (reason, provider, owner, member) => {
    expect(say({ reason, provider })).toBe(owner);
    expect(say({ reason, provider }, { mayConnect: false })).toBe(member);
  });

  it.each([
    ['overloaded', `Google was busy.${TOMORROW}`],
    ['down', `Google did not answer.${TOMORROW}`],
    ['busy', `Google got too many calls from your key.${TOMORROW}`],
    ['time', `Madison ran out of time.${TOMORROW}`],
    ['answer', `Madison's answer had a mistake.${TOMORROW}`],
    ['other', `the review did not finish.${TOMORROW}`],
    ['request', 'this is a fault in Madison.'],
    ['too-long', 'there was more data than the model reads at once.'],
  ])('say when the next one comes where nobody has to do anything: %s', (reason, words) => {
    expect(say({ reason })).toBe(words);
    expect(say({ reason }, { mayConnect: false })).toBe(words);
    expect(say({ reason, nextAt: null })).not.toMatch(/next one/);
  });

  it('say that the next one comes soon while it waits for its turn', () => {
    expect(say({ reason: 'down', nextAt: '2026-12-25T07:00:00.000Z' })).toBe('Google did not answer. The next one comes soon.');
  });

  it('say that the workspace is paused, and its end when that is after the next check', () => {
    const limit = { reason: 'own-limit', provider: null };
    const paused = 'Madison is paused for this workspace because of unusually high use.';
    expect(say({ ...limit, startsAgain: '2026-12-26T00:00:00.000Z' })).toBe(`${paused}${TOMORROW}`);
    expect(say({ ...limit, startsAgain: '2027-01-01T00:00:00.000Z' })).toMatch(/ high use\. It starts again on Fri,? 1 Jan at 01:00\.$/);
    expect(say({ ...limit, startsAgain: null })).toBe('Madison is paused for this workspace.');
  });

  it('name the ad account that has none when another one has a report, and the first day without one', () => {
    const { title } = messageWords(failed({ reason: 'credit', provider: 'claude', since: '2026-12-23T05:00:00.000Z' }), {
      platform: 'google',
      now: NOW,
      timeZone: MADRID,
    });
    expect(title).toBe('No daily report of Google Ads since 23 Dec: add credit at Anthropic. The next one comes tomorrow at 06:00.');
  });

  it('are one message for all: first what a person can end, then the limit, then the rest, since the day that is true for each', () => {
    const early = '2026-12-23T05:00:00.000Z';
    const first = (...reasons: string[]) => firstReview(reasons.map((reason) => failed({ reason })))?.reason;
    expect(first('other', 'down', 'own-limit', 'day', 'credit')).toBe('credit');
    expect(first('other', 'down', 'own-limit')).toBe('own-limit');
    expect(first('other', 'down')).toBe('down');
    expect(first('down', 'request', 'own-limit')).toBe('own-limit');
    expect(first('down', 'request')).toBe('request');
    expect(firstReview([failed({ reason: 'credit', since: early }), failed({ reason: 'down' })])).toMatchObject({
      reason: 'credit',
      since: NOW.toISOString(),
    });
    expect(firstReview([])).toBeNull();
  });
});

describe('the one message of an ad account', () => {
  const noReview: AccountMessage = { kind: 'no-review', reason: 'credit', provider: 'claude', since: NOW.toISOString(), nextAt: null };
  it.each([
    ['stopped before not active', [notActive, stopped], stopped],
    ['stopped before no report', [noReport(), stopped], stopped],
    ['stopped before missing days', [part, stopped], stopped],
    ['not active before no report', [noReport(), notActive], notActive],
    ['not active before missing days', [part, notActive], notActive],
    ['no report before missing days', [part, noReport()], noReport()],
    ['all three', [part, noReport(), notActive], notActive],
    ['no report before a failed review', [noReview, noReport()], noReport()],
    ['a failed review before missing days', [part, noReview], noReview],
    ['one alone', [null, part], part],
    ['none', [null, null], null],
  ])('is the first in the order: %s', (_, all, first) => {
    expect(firstMessage(all)).toEqual(first);
  });
});
