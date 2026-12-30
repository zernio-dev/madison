import { readdirSync } from 'node:fs';
import { join, sep } from 'node:path';

import { unstable_doesMiddlewareMatch as runsOnNext } from 'next/experimental/testing/server';
import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';

import { loginAddress, newAddressOf } from '../libs/addresses';
import { KEY_ADDRESS, opensWithoutSession, PUBLIC_FILES, PUBLIC_FOLDERS, PUBLIC_PAGES } from '../libs/auth/gate';
import nextConfig from '../next.config';
import { config, proxy } from '../proxy';

const SITE = 'https://madison.test';
const SESSION = 'better-auth.session_token=abc';
/** The login page, as the gate opens it for an address: it goes on there after the login. */
const loginFor = (path: string) => `${SITE}${loginAddress({ error: 'signed_out', next: path })}`;
const LOGIN = `${SITE}/?error=signed_out`;

function visit(path: string, { cookie, method = 'GET' }: { cookie?: string; method?: string } = {}) {
  return proxy(new NextRequest(`${SITE}${path}`, { method, headers: cookie ? { cookie } : {} }));
}
/** Whether the gate runs for an address, as Next reads `config`. */
const gated = (path: string) => runsOnNext({ config, url: `${SITE}${path}` });
/** What the page of an address gets from the gate: whether the login page is shown there (next.config.ts), and the address to come back to. */
const told = (path: string, cookie?: string, sent: Record<string, string> = {}) => {
  const { headers } = proxy(new NextRequest(`${SITE}${path}`, { headers: { ...sent, ...(cookie ? { cookie } : {}) } }));
  // No redirect, and no rewrite of the gate's own: with `-H 127.0.0.1` Next takes its address for another site.
  expect([headers.get('x-middleware-next'), headers.get('location'), headers.get('x-middleware-rewrite')]).toEqual(['1', null, null]);
  const given = (headers.get('x-middleware-override-headers') ?? '').split(',');
  const value = (name: string) => (given.includes(name) ? headers.get(`x-middleware-request-${name}`) : null);
  return { login: value('x-madison-login') === '1', page: value('x-madison-page') };
};
/** Where the gate sends a visitor with no session; null when the address opens. */
const sentTo = (path: string) => visit(path).headers.get('location');

const WEB = join(__dirname, '..');
const listed = (folder: string) =>
  readdirSync(join(WEB, folder), { recursive: true, encoding: 'utf8', withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(join(WEB, folder).length).split(sep).join('/'))
    .sort();
/** The address of each page of the app folder: a folder in brackets is a group, which is in no address; `[id]` is any word. */
const pages = listed('app')
  .filter((file) => /\/page\.[jt]sx?$/.test(file))
  .map(
    (file) =>
      file
        .replace(/\/page\.[jt]sx?$/, '')
        .replace(/\/\([^)]+\)/g, '')
        .replace(/\[[^\]]+\]/g, 'x1') || '/',
  );
/** The pages that a person opens by their own address: the login page is at `/`. */
const opened = pages.filter((page) => page !== '/login');

describe('the gate, without a session', () => {
  it('knows the pages of the app folder', () => {
    expect(pages.length).toBeGreaterThan(12);
    expect(pages).toContain('/admin');
  });

  // The one list of what is open. A page that is not here is closed: to open one is a change of this test too.
  it('has two open pages, and the login page at /', () => {
    expect([...PUBLIC_PAGES].sort()).toEqual(['/waitlist', '/workspace-deleted']);
    expect(pages).toContain('/login');
    for (const page of PUBLIC_PAGES) expect(pages).toContain(page);
  });

  it.each(opened)('%s', (page) => {
    expect(gated(page)).toBe(true);
    if (page === '/') {
      expect(told(page)).toEqual({ login: true, page: '/' });
      return;
    }
    expect(sentTo(page)).toBe(PUBLIC_PAGES.has(page) ? null : loginFor(page));
    // Another way to write the address opens nothing.
    for (const other of [
      `${page}/`,
      `${page}/x`,
      `${page}.rsc`,
      `/%${page.charCodeAt(1).toString(16)}${page.slice(2)}`,
      page.toUpperCase(),
    ])
      expect(sentTo(other), other).toBe(LOGIN);
  });

  // A program calls it with a key, and has no session: it answers 401 or 404 itself (app/mcp).
  it('has one open route outside /api, and only at its one address', () => {
    const routes = listed('app').filter((file) => /\/route\.[jt]sx?$/.test(file) && !file.startsWith('/api/'));
    expect(routes).toEqual([`${KEY_ADDRESS}/route.ts`]);
    expect(sentTo(KEY_ADDRESS)).toBeNull();
    for (const other of ['/mcp/', '/mcp/x', '/mcp.rsc', '/MCP', '/%6dcp', '/mcpx']) expect(sentTo(other), other).toBe(LOGIN);
  });

  it('closes an address that no page has, so a new page is closed from its first day', () => {
    for (const path of ['/a-new-page', '/apiary', '/api', '/index', '/brand', '/_nextpage', '/robots.txt', '/chat.png', '/favicon.ico/x'])
      expect([path, gated(path), sentTo(path)]).toEqual([path, true, LOGIN]);
  });

  it('opens the files of public/ and of app/, and Next’s own', () => {
    const inApp = listed('app').filter((file) => /^\/[^/]+\.(ico|svg|png|jpg|webp)$/.test(file));
    expect([...PUBLIC_FILES].sort()).toEqual(inApp);
    for (const file of [...inApp, ...listed('public'), '/_next/static/chunks/main.js', '/_next/image'])
      expect([file, sentTo(file)]).toEqual([file, null]);
  });

  it('has no page and no route in a folder of files, and no open folder that is not there', () => {
    const names = readdirSync(join(WEB, 'public'), { withFileTypes: true }).map(
      (entry) => `/${entry.name}${entry.isDirectory() ? '/' : ''}`,
    );
    expect([...PUBLIC_FOLDERS].sort()).toEqual([...names, '/_next/'].sort());
    const routes = listed('app')
      .filter((file) => /\/route\.[jt]sx?$/.test(file))
      .map((file) => file.replace(/\/route\.[jt]sx?$/, '').replace(/\/\([^)]+\)/g, ''));
    expect(routes.length).toBeGreaterThan(80);
    for (const address of [...pages, ...routes])
      expect([address, PUBLIC_FOLDERS.some((folder) => `${address}/`.startsWith(folder))]).toEqual([address, false]);
  });

  it('reads an address in a folder of files in one way only', () => {
    for (const path of ['/_next/..%2fchat', '/_next/%2e%2e/chat', '/brand/..%5cchat', '/brand/%252e%252e/chat', '/brand/\\chat'])
      expect([path, opensWithoutSession(path)]).toEqual([path, false]);
  });

  it('ignores cookies that are not the session cookie', () => {
    const cookie = 'other=1; better-auth.session_data=x';
    expect(visit('/chat', { cookie }).headers.get('location')).toBe(loginFor('/chat'));
    for (const none of [cookie, 'better-auth.session_token=']) expect(told('/', none).login).toBe(true);
  });

  it('sends the browser to the login page, and never a form with it', () => {
    expect(visit('/chat?tab=1').status).toBe(307);
    expect(visit('/admin', { method: 'POST' }).status).toBe(303);
  });

  it('gives the login page the address, with its query, to come back to', () => {
    const login = new URL(sentTo('/chat?conversation=652f1c2e9b1e8a0012345678&ask=a%26b&_rsc=1x2y')!);
    expect(login.origin + login.pathname).toBe(`${SITE}/`);
    expect(login.searchParams.get('next')).toBe('/chat?conversation=652f1c2e9b1e8a0012345678&ask=a%26b');
  });

  it.each(['/setup?step=connect', '/ad-accounts'])('keeps the address that a person copied for another browser: %s', (address) => {
    const login = new URL(sentTo(address)!);
    expect([login.pathname, login.searchParams.get('next')]).toEqual(['/', address]);
  });

  it.each([
    ['the health check of a deploy and of compose', '/api/health'],
    ['the start of a login', '/api/auth/sign-in/social'],
    ['the login with a key, self-hosted', '/api/auth/sign-in/local'],
    ['the way back from Google', '/api/auth/callback/google?code=c&state=s'],
    ['the way back from Zernio, hosted', '/api/auth/callback/zernio?code=c&state=s'],
    ['the way back from Zernio, self-hosted', '/api/auth/zernio/callback?code=c&state=s'],
    ['the way back of "Connect Zernio", which sends a visitor to the login itself', '/api/settings/zernio-login/callback?code=c&state=s'],
    ['a service of Madison, which shows its own token', '/api/internal/madison/agent-events'],
    ['an upload: the route answers 401, and gets the whole body', '/api/brain/import?mode=preview'],
    ['an invite link', `/?invite=${'a'.repeat(43)}`],
    ['a button of the landing', '/?start=zernio'],
    ['a refused login', '/?error=access_denied'],
    ['the waitlist after a login', '/waitlist'],
    ['a font, a script or a style', '/_next/static/media/font.woff2'],
    ['a logo', '/brand/madison-wordmark.svg'],
  ])('leaves alone %s', (_what, path) => {
    // No gate at all, or one that opens. What the routes of /api answer to a visitor is in without-session.test.ts.
    expect(gated(path) ? sentTo(path) : null).toBeNull();
  });

  it('keeps the invite of /join, which is no page to come back to', () => {
    const invite = 'i'.repeat(43);
    expect(sentTo(`/join?invite=${invite}&next=%2Frules`)).toBe(`${LOGIN}&invite=${invite}&next=%2Frules`);
    expect(sentTo('/join?next=%2F%2Fother.site')).toBe(LOGIN);
  });

  it('is never in front of /api: Next keeps only the first 10 MB of a body that passes a proxy', () => {
    for (const file of listed('app').filter((name) => /^\/api\/.*\/route\.[jt]sx?$/.test(name)))
      expect([file, gated(file.replace(/\/route\.[jt]sx?$/, ''))]).toEqual([file, false]);
  });
});

describe('the gate, with a session', () => {
  it.each([SESSION, `__Secure-${SESSION}`])('lets %s through to the page, whose own check follows', (cookie) => {
    for (const page of opened) {
      const response = visit(page, { cookie });
      expect(response.headers.get('location')).toBeNull();
      expect(response.headers.get('x-middleware-next')).toBe('1');
      expect(response.headers.get('x-middleware-rewrite')).toBeNull();
    }
  });

  it('tells the page its address, for a session that turns out to have ended, and drops one that the browser sends', () => {
    const request = new NextRequest(`${SITE}/settings?tab=x`, { headers: { cookie: SESSION, 'x-madison-page': '//other.site' } });
    const { headers } = proxy(request);
    expect(headers.get('x-middleware-request-x-madison-page')).toBe('/settings?tab=x');
    expect(headers.get('x-middleware-request-cookie')).toBe(SESSION);
  });

  it('keeps a page of one person out of every cache, also the answer that sends a visitor away', () => {
    expect(visit('/chat', { cookie: SESSION }).headers.get('cache-control')).toBe('private, no-store');
    expect(visit('/chat').headers.get('cache-control')).toBe('private, no-store');
    // The same address for two people: Monitoring for one, the login page for the other.
    for (const cookie of [SESSION, undefined, 'better-auth.session_token=of-another-person'])
      expect(visit('/', { cookie }).headers.get('cache-control')).toBe('private, no-store');
    expect(visit('/_next/static/chunks/main.js', { cookie: SESSION }).headers.get('cache-control')).toBeNull();
  });
});

describe('/, which is Monitoring with a session and the login page without one', () => {
  it('shows the login page to a visitor at the same address, with what the login reads', () => {
    for (const query of ['?error=signed_out&next=%2Fsettings', `?invite=${'a'.repeat(43)}`, '?start=zernio', '?next=%2Frules'])
      expect(told(`/${query}`)).toEqual({ login: true, page: null });
  });

  it('goes on to the page of an old link after the login', () => {
    for (const path of ['/?view=chat&conversation=652f1c2e9b1e8a0012345678', '/?demo=1', '/?connect=s1&error=access_denied'])
      expect(told(path)).toEqual({ login: true, page: path });
  });

  it('shows a person with a session the login page only for what the login reads: else a refused session would go round', () => {
    for (const query of ['?error=signed_out', `?invite=${'a'.repeat(43)}`, '?start=zernio'])
      expect(told(`/${query}`, SESSION)).toEqual({ login: true, page: null });
    for (const path of ['/', '/?view=chat', '/?connect=s1&error=access_denied', '/?utm_source=x'])
      expect(told(path, SESSION)).toEqual({ login: false, page: path });
  });

  it('takes no word of the browser for it', () => {
    const sent = { 'x-madison-login': '1', 'x-madison-page': '//other.site' };
    expect(told('/', SESSION, sent)).toEqual({ login: false, page: '/' });
    expect(told('/?error=x', undefined, sent)).toEqual({ login: true, page: null });
  });

  it('is shown by one relative rule of next.config.ts, which reads only what the gate says', async () => {
    const { beforeFiles } = (await nextConfig.rewrites!()) as { beforeFiles: unknown[] };
    expect(beforeFiles).toEqual([{ source: '/', has: [{ type: 'header', key: 'x-madison-login', value: '1' }], destination: '/login' }]);
  });

  it('has no second address for the login page', () => {
    for (const cookie of [undefined, SESSION]) {
      const response = visit('/login?next=%2Frules', { cookie });
      expect([response.status, response.headers.get('location')]).toEqual([307, `${SITE}/?next=%2Frules`]);
    }
  });
});

describe('an address from before the pages lost their /app', () => {
  it.each([undefined, SESSION])('goes to the new one with its query, before the gate (cookie: %s)', (cookie) => {
    for (const page of opened.filter((one) => newAddressOf(`/app${one}`) === one)) {
      const response = visit(`/app${page}?conversation=x&ask=a%26b`, { cookie });
      expect([response.status, response.headers.get('location')]).toEqual([307, `${SITE}${page}?conversation=x&ask=a%26b`]);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
    }
  });

  it('keeps the method of a form', () => {
    expect(visit('/app/chat', { method: 'POST', cookie: SESSION }).status).toBe(307);
  });

  it('never leaves the host, whatever follows /app', () => {
    for (const rest of [
      '//other.site',
      '/%2F%2Fother.site',
      '/\\other.site',
      '/https://other.site',
      '/%0d%0aLocation:%20https://other.site',
      '/@other.site',
    ])
      for (const cookie of [undefined, SESSION]) {
        const to = visit(`/app${rest}?x=//other.site`, { cookie }).headers.get('location')!;
        expect([rest, new URL(to).origin]).toEqual([rest, SITE]);
        expect(new URL(to).pathname).toBe('/');
      }
  });
});
