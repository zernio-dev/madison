import { describe, expect, it } from 'vitest';

import { hasErrorId, relayedReason, relayedText, relayedWords } from '../src/index.ts';
import { FAKE_SECRETS, fakeProviderError, leaksIn } from '../src/leaks.ts';

describe('the words of another service', () => {
  it.each([
    'Budget below the minimum of $1.00',
    'The amount must be > 0 and <= 500.',
    'Campaign "Brand (NL)" was removed: customers/123/campaigns/456',
    'rate_limited',
    'Google Ads API error: The bid is below the minimum.',
    'Google Ads API Error: The bid is too low.',
    'An ad set in learning can only change by 20%. See https://zernio.com/docs/rules',
  ])('pass when they are a plain sentence: %s', (said) => {
    expect(relayedWords(` ${said} `)).toBe(said);
  });

  it.each([
    ...Object.entries(FAKE_SECRETS),
    ['a provider body', fakeProviderError()],
    ['a page', '<html><head><title>502 Bad Gateway</title></head></html>'],
    ['lines', 'Failed\nat step 2'],
    ["a program's error", "TypeError: Cannot read properties of undefined (reading 'id')"],
    ['an internal id', `automation ${'65f0'.repeat(6)} has no owner`],
    ['a UUID', 'job 5f0c6a52-3a2e-4d0b-9d0c-0d8b4f1f2a10 is gone'],
    ['an access token of Meta', `Malformed access token ${['EA', 'AB'].join('')}${'x1Yz'.repeat(30)}`],
    ['a token in an address', `https://ads.example/v1?access_token=${'fake0'.repeat(6)}`],
    ['a system error', 'connect EHOSTUNREACH'],
    ['an error of a program', 'Cannot read properties of undefined (reading "id")'],
    ['an error inside a text', 'It failed: Error: undefined'],
    ['a bare status', 'API Error: 502 Bad Gateway'],
    ['a column', 'column "foo" does not exist'],
    ['an IP address', 'no route to 10.0.0.7'],
    ['a database', 'password authentication failed for user "app"'],
    ['a table', 'relation "automations" does not exist'],
    ['a source file', 'at /srv/app/index.js:3:4'],
    ['a long text', 'word '.repeat(200)],
    ['nothing', '  '],
    ['no text', undefined],
    ['an object', { message: 'x' }],
  ])('do not pass: %s', (_name, said) => {
    expect(relayedWords(typeof said === 'string' && said.trim() ? `Refused: ${said}` : said)).toBeNull();
  });

  it("give way to Madison's own words with an error id, and the log has what the service said", () => {
    const lines: string[] = [];
    const text = relayedText({
      where: 'Zernio rules, answer 400',
      said: `boom at ${FAKE_SECRETS.host}`,
      text: 'Zernio did not accept these values.',
      log: (line) => lines.push(line),
    });
    expect(text).toMatch(/^Zernio did not accept these values\. \(Error ID: [A-Z0-9]{8}\)$/);
    expect(hasErrorId(text)).toBe(true);
    expect(leaksIn(text)).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('Zernio rules, answer 400: boom at');
  });

  it('inside a longer text: null, with a line in the log for a reason that is dropped', () => {
    const lines: string[] = [];
    const log = (line: string) => lines.push(line);
    expect(relayedReason({ where: 'job 1', said: 'Expired', log })).toBe('Expired');
    expect(relayedReason({ where: 'job 1', said: undefined, log })).toBeNull();
    expect(lines).toEqual([]);
    expect(relayedReason({ where: 'job 1', said: fakeProviderError(), log })).toBeNull();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^job 1, a reason that is not shown: /);
    expect(lines[0]).not.toContain(FAKE_SECRETS.providerKey);
  });
});
