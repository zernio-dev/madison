// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { keepAskedPage, takeAskedPage } from '../after-setup';

afterEach(() => {
  vi.restoreAllMocks();
  window.sessionStorage.clear();
});

describe('the page after the last step', () => {
  it('is the page that the person asked for, once, with its query; else Monitoring', () => {
    expect(takeAskedPage()).toBe('/');
    keepAskedPage('/chat?conversation=1');
    // A login at Zernio or at an ad platform comes back to the set-up with no page asked for.
    keepAskedPage(null);
    expect(takeAskedPage()).toBe('/chat?conversation=1');
    expect(takeAskedPage()).toBe('/');
  });

  it.each([
    'https://evil.example/',
    '//evil.example/rules',
    '/\\\\evil.example',
    'javascript:alert(1)',
    '/api/auth/sign-out',
    '/setup?step=rules',
    '/setup',
    '/setup/your-data',
    ['/rules'],
    undefined,
  ])('is never %s', (asked) => {
    keepAskedPage(asked);
    expect(takeAskedPage()).toBe('/');
    // Also not when something else wrote it in the store of this tab.
    window.sessionStorage.setItem('madison.setup.next', String(asked));
    if (!Array.isArray(asked)) expect(takeAskedPage()).toBe('/');
  });

  it('is Monitoring in a browser with no storage', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    keepAskedPage('/rules');
    expect(takeAskedPage()).toBe('/');
  });
});
