import { describe, expect, it } from 'vitest';

import disposableDomains from '../disposable-domains.json';
import { isDisposableEmail } from '../disposable';

describe('isDisposableEmail', () => {
  it.each(['pat@mailinator.com', 'PAT@Mailinator.COM', 'pat@inbox.mailinator.com', 'pat@mailinator.com.', 'pat@', 'pat', 'pat@a..b'])(
    'refuses %j',
    (email) => {
      expect(isDisposableEmail(email)).toBe(true);
    },
  );

  it.each(['pat@gmail.com', 'pat@example.org', 'pat@company.co.uk', 'pat@mail.example.net'])('takes %j', (email) => {
    expect(isDisposableEmail(email)).toBe(false);
  });

  it('reads a sorted list of lower-case domains, with none of the big free mail providers', () => {
    expect(disposableDomains.length).toBeGreaterThan(10_000);
    expect(disposableDomains.every((domain) => /^[a-z0-9.-]+$/.test(domain))).toBe(true);
    expect([...disposableDomains].sort()).toEqual(disposableDomains);
    for (const provider of ['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'yahoo.com', 'icloud.com', 'proton.me'])
      expect(disposableDomains).not.toContain(provider);
  });
});
