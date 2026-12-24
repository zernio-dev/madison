import { readdirSync } from 'node:fs';
import { join, sep } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  firstSetupAddress,
  isAppPage,
  joinAddress,
  loginAddress,
  newAddressOf,
  returnAddress,
  setupAddress,
  setupAfterLogin,
} from '../addresses';

const REPORT = '652f1c2e9b1e8a0012345678';

/** The addresses of the pages in the app's own folder, with a report's id for `[id]`. */
const pages = readdirSync(join(__dirname, '../../app/(app)'), { recursive: true, encoding: 'utf8' })
  .map((file) => `/${file.split(sep).join('/')}`)
  .filter((file) => /\/page\.[jt]sx?$/.test(file))
  .map((file) => file.replace(/\/page\.[jt]sx?$/, '').replace(/\[[^\]]+\]/g, REPORT) || '/');

/** What a browser opens for the address, on a page of this Madison. */
const opened = (address: string) => new URL(address, 'https://madison.test');

/** Addresses of another site, and what a browser or a server could read as one. */
const ELSEWHERE = [
  'https://other.site',
  'https://other.site/chat',
  '//other.site',
  '//other.site/chat',
  '/\\other.site',
  '\\\\other.site',
  '/%2F%2Fother.site',
  '/%5Cother.site',
  '%2F%2Fother.site',
  '/\\\\other.site',
  '///other.site',
  '/chat\n',
  '/chat\u0000',
  `//${'x'.repeat(5000)}.site`,
  `https://other.site/${'x'.repeat(100_000)}`,
  '/\t/other.site',
  '/\n/other.site',
  '/app//other.site',
  '/app/\\other.site',
  '/app/%2F%2Fother.site',
  '/app/https://other.site',
  '/chat\r\nLocation: https://other.site',
  '/chat/../../..//other.site',
  '/chat@other.site',
  '/chat#//other.site',
  ' /chat',
  'javascript:alert(1)',
  'app/chat',
  '@other.site',
  '.other.site',
];

describe('returnAddress', () => {
  it.each(pages)('knows the page %s, with and without a query', (page) => {
    expect(isAppPage(page)).toBe(true);
    expect(returnAddress(page)).toBe(page);
    expect(returnAddress(`${page}?tab=x&tab=y`)).toBe(`${page}?tab=x&tab=y`);
  });

  it.each(ELSEWHERE)('takes nothing from %j', (address) => {
    expect(returnAddress(address)).toBeNull();
    expect(loginAddress({ next: address })).toBe('/');
    expect(joinAddress({ next: address })).toBe('/join');
  });

  it('takes the old address of a page, from a login that began before the addresses changed', () => {
    expect(returnAddress('/app')).toBe('/');
    expect(returnAddress('/app/settings?tab=x')).toBe('/settings?tab=x');
    expect(returnAddress(`/app/reports/${REPORT}`)).toBe(`/reports/${REPORT}`);
    expect(returnAddress('/app?view=chat')).toBe('/?view=chat');
    for (const address of ['/app/no-such-page', '/app/admin', '/app/app/chat', '/apple']) expect(returnAddress(address)).toBeNull();
  });

  it('takes no page outside the app, no route, no address that is too long, and nothing that is not one text', () => {
    for (const address of ['/admin', '/join', '/delete-workspace', '/api/workspace/export', '/api/auth/sign-out', '/_next/x', '', '?x=1'])
      expect(returnAddress(address)).toBeNull();
    expect(returnAddress(`/chat?ask=${'x'.repeat(2000)}`)).toBeNull();
    for (const value of [undefined, null, 1, ['/chat', '/rules'], {}]) expect(returnAddress(value)).toBeNull();
  });

  it('keeps the values of the query, whatever they hold, and stays on this host', () => {
    const value = 'https://other.site/?a=1&b=2#c \\ "ü"\r\nx';
    const address = returnAddress(`/chat?ask=${encodeURIComponent(value)}&_rsc=1a2b`)!;
    expect(address).toMatch(/^\/chat\?ask=[\w.%+*-]+$/);
    expect(opened(address).origin).toBe('https://madison.test');
    expect(opened(address).searchParams.get('ask')).toBe(value);
    expect([...opened(address).searchParams.keys()]).toEqual(['ask']);
  });
});

describe('the login page and where it leads', () => {
  it('is the first page of the site, with what the person brings', () => {
    expect(loginAddress()).toBe('/');
    expect(loginAddress({ error: 'signed_out' })).toBe('/?error=signed_out');
    const all = opened(loginAddress({ error: 'signed_out', invite: 'token', next: '/settings?tab=x' }));
    expect(all.pathname).toBe('/');
    expect(Object.fromEntries(all.searchParams)).toEqual({ error: 'signed_out', invite: 'token', next: '/settings?tab=x' });
  });

  it('names no page when the login leads there anyway', () => {
    expect(loginAddress({ next: '/' })).toBe('/');
    expect(joinAddress({ next: '/' })).toBe('/join');
    expect(opened(loginAddress({ next: '/?demo=1' })).searchParams.get('next')).toBe('/?demo=1');
  });

  it('keeps that a workspace is new when the page that the person asked for is too long', () => {
    expect(setupAfterLogin('/setup?next=%2Frules&welcome=new', 'no-ads')).toBe('/setup?next=%2Frules&welcome=new&zernio=no-ads');
    expect(setupAfterLogin(`/setup?next=%2Frules%3Fa%3D${'a'.repeat(2000)}&welcome=new`, 'no-ads')).toBe(
      '/setup?welcome=new&zernio=no-ads',
    );
  });

  it('goes over the offer of an invite in a hosted Madison', () => {
    const over = opened(joinAddress({ invite: 'token', next: '/settings' }));
    expect([over.pathname, Object.fromEntries(over.searchParams)]).toEqual(['/join', { invite: 'token', next: '/settings' }]);
  });
});

describe('newAddressOf, for a link from before the pages lost their /app', () => {
  it.each([['/app', '/'], ['/app/', '/'], ['/app/chat/', '/chat'], ...pages.map((page) => [`/app${page}`, page])])(
    '%s is %s now',
    (old, now) => {
      expect(newAddressOf(old)).toBe(now);
    },
  );

  it.each([
    '/app//other.site',
    '/app/%2F%2Fother.site',
    '/app/%5C%5Cother.site',
    '/app/\\other.site',
    '/app/\\\\other.site',
    '/app/https://other.site',
    '/app/https:/other.site',
    '/app/\n/other.site',
    '/app/chat\r\nLocation: https://other.site',
    '/app/%0d%0aLocation:%20https://other.site',
    '/app/../../other.site',
    '/app/@other.site',
    '/app/reports///other.site',
    '/app/no-such-page',
    '/app/api/workspace/export',
    '/app/admin',
    '/app/app',
  ])('%j opens the first page, and no other host', (old) => {
    expect(newAddressOf(old)).toBe('/');
  });

  it.each(['/', '/chat', '/apple', '/app-store', '/application/chat', '/api/app', '/admin', '//app', '/APP'])(
    '%s is no old address',
    (path) => {
      expect(newAddressOf(path)).toBeNull();
    },
  );
});

describe('the set-up for a person who asked for a page', () => {
  it.each([
    // The page that they asked for, for a person who has a workspace, and for one who logs in for the first time.
    [null, '/setup', '/setup'],
    ['/', '/setup', '/setup'],
    ['//other.site', '/setup', '/setup'],
    ['/rules', '/setup?next=%2Frules', '/setup?next=%2Frules'],
    ['/chat?conversation=1', '/setup?next=%2Fchat%3Fconversation%3D1', '/setup?next=%2Fchat%3Fconversation%3D1'],
    ['/setup', '/setup', '/setup'],
    ['/setup?step=rules', '/setup?step=rules', '/setup'],
    // What a login brings back is for the set-up. Nothing came of a login yet for a new person: the address cannot say so.
    ['/?zernio=stored', '/setup?zernio=stored', '/setup'],
    ['/setup?zernio=stored', '/setup?zernio=stored', '/setup'],
    ['/rules?error=x&welcome=new', '/setup?error=x&welcome=new', '/setup?next=%2Frules'],
  ])('%s', (asked, address, first) => {
    expect(setupAddress(asked)).toBe(address);
    expect(firstSetupAddress(asked)).toBe(first);
  });
});
