import { describe, expect, it } from 'vitest';
import { ANTHROPIC_KEY_PATTERN, anthropicKeyProblem, anthropicKeyProblemText } from '../src/anthropic-key.ts';

// In parts, so that the secret scan does not take a made-up key for a real one.
const PREFIX = ['sk', 'ant'].join('-');
const BODY = 'made-up_KEY-0123456789';

describe('the form of an Anthropic API key', () => {
  it.each(['api03', 'usr', 'usr01', 'svc', 'a-kind-of-tomorrow'])('takes the kind %s: there is no list of kinds', (kind) => {
    expect(anthropicKeyProblem(`${PREFIX}-${kind}-${BODY}`)).toBeNull();
  });

  it('holds the length to 20 to 610 characters', () => {
    const ofLength = (length: number) => `${PREFIX}-`.padEnd(length, 'x');
    expect([19, 20, 610, 611].map((length) => ANTHROPIC_KEY_PATTERN.test(ofLength(length)))).toEqual([false, true, true, false]);
  });

  it.each([
    ['the token of a subscription', `${PREFIX}-oat01-${BODY}`, 'subscription-token', /token of a Claude subscription/],
    ['an Admin API key', `${PREFIX}-admin01-${BODY}`, 'admin-key', /Admin API key, which cannot call Claude.*Make an API key/],
    ['a space', `${PREFIX}-usr-has a space ${BODY}`, 'not-a-key', /starts with sk-ant- and has no spaces/],
    ['a line break at its end', `${PREFIX}-usr-${BODY}\n`, 'not-a-key', /no spaces/],
    ['a key of another provider', `sk-proj-${BODY}`, 'not-a-key', /not an Anthropic API key/],
    ['nothing', '', 'not-a-key', /not an Anthropic API key/],
  ] as const)('refuses %s, with a text of its own that does not repeat it', (_name, typed, problem, said) => {
    expect(anthropicKeyProblem(typed)).toBe(problem);
    for (const cloud of [true, false]) {
      const text = anthropicKeyProblemText(problem, { cloud });
      expect(text).toMatch(said);
      expect(text).not.toContain(BODY);
    }
  });

  it('gives a subscription token the next step of its install', () => {
    expect(anthropicKeyProblemText('subscription-token', { cloud: true })).toMatch(/paste an API key/);
    expect(anthropicKeyProblemText('subscription-token', { cloud: false })).toMatch(/goes in \.env: run scripts\/setup/);
  });
});
