import { describe, expect, it } from 'vitest';

import { publicSiteOf } from '../site-links';

describe('publicSiteOf', () => {
  it('drops the app. of the app address', () => {
    expect(publicSiteOf('https://app.example.org')).toBe('https://example.org');
    expect(publicSiteOf('https://app.cloud.example.org/')).toBe('https://cloud.example.org');
  });

  it('is the login page for any other address', () => {
    for (const url of [
      undefined,
      '',
      'not a url',
      'http://app.example.org',
      'https://example.org',
      'https://app.org',
      'https://apps.example.org',
    ])
      expect(publicSiteOf(url)).toBe('/');
  });
});
