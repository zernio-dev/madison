import { describe, expect, it } from 'vitest';
import { FAKE_SECRETS, fakeProviderError, fakeSecretsIn, leaksIn } from '../src/leaks.ts';

describe('leaksIn', () => {
  it('finds each made-up private value (a workspace id has no shape of its own: fakeSecretsIn finds it)', () => {
    for (const [name, value] of Object.entries(FAKE_SECRETS)) if (name !== 'workspace') expect(leaksIn(value), name).not.toEqual([]);
    expect(fakeSecretsIn(Object.values(FAKE_SECRETS).join(' '))).toEqual(Object.keys(FAKE_SECRETS));
    expect(leaksIn(fakeProviderError())).not.toEqual([]);
  });

  it.each([
    'connect ECONNREFUSED 127.0.0.1:8787',
    `API key not valid: AQ.Ab${'F4ke_-'.repeat(8)}`,
    'http://agent:8787/sessions',
    '{"type":"error","error":{}}',
    'Error: undefined',
    '[object Object]',
    'Set MADISON_SECRET_KEY first.',
    'no table madison_own_rules',
    'delete from "x"',
  ])('finds %s', (text) => {
    expect(leaksIn(text)).not.toEqual([]);
  });

  it.each([
    'Zernio did not answer. Try again in a minute. (Error ID: 7K2QF9MA)',
    'Select a campaign from the list, or update the rule set.',
    'The key that ends with 1234 is saved.',
    'Read https://docs.zernio.com/ads and open /settings.',
    'Next run at 3:40 pm. The rate was 12:30.',
    'Add a bearer token in Settings.',
    'See the FAQ.md file, and the answer in the FAQ.',
  ])('passes %s', (text) => {
    expect(leaksIn(text)).toEqual([]);
  });
});
