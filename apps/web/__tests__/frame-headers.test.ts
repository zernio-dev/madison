import { buildCustomRoute } from 'next/dist/lib/build-custom-route';
import { describe, expect, it } from 'vitest';

import nextConfig from '../next.config';
import { withSecurityHeaders } from '../worker/security-headers';
// The part of the cloud's server that puts the headers of next.config.ts on an answer.
import { applyConfigHeadersToResponse } from '../node_modules/vinext/dist/server/config-headers.js';

const NO_FRAME = "frame-ancestors 'none'";
const PAGES = ['/', '/login', '/rules', '/chat/abc', '/settings/connections', '/apiary'];
const OWN = "default-src 'none'; sandbox";
/** The two routes that send a file with a policy of their own. */
const FILES = ['/api/brain/asset', '/api/chat/sessions/65f0/images/m1/0'];

const rules = async () => (await nextConfig.headers?.()) ?? [];

/** What a self-hosted Madison sets for a path. Next keeps it when the route has the same header. */
async function selfHosted(path: string): Promise<Record<string, string>> {
  const matching = (await rules()).filter((rule) => new RegExp(buildCustomRoute('header', rule).regex).test(path));
  const all = matching.flatMap(({ headers }) => headers);
  const names = all.map(({ key }) => key.toLowerCase());
  expect(new Set(names).size).toBe(names.length);
  return Object.fromEntries(all.map(({ key, value }) => [key.toLowerCase(), value]));
}

/** What the browser gets from the hosted Madison, whose Worker adds what is missing. */
async function hosted(path: string, own: Record<string, string> = {}): Promise<Headers> {
  const headers = new Headers(own);
  applyConfigHeadersToResponse(headers, {
    // None of the rules has a condition, which the two servers type differently.
    configHeaders: (await rules()).map(({ source, headers: set }) => ({ source, headers: set })),
    pathname: path,
    requestContext: { headers: new Headers(), cookies: {}, query: new URLSearchParams(), host: 'app.example' },
    basePathState: { basePath: '', hadBasePath: true },
    recordCacheability: false,
    routeHandlerRuntime: path.startsWith('/api/') ? 'node' : undefined,
  });
  return withSecurityHeaders(new Response('', { headers })).headers;
}

describe('a page of another site that shows Madison in a frame', () => {
  it.each(PAGES)('gets no page of a self-hosted Madison: %s', async (path) => {
    expect(await selfHosted(path)).toEqual({
      'x-frame-options': 'DENY',
      'content-security-policy': NO_FRAME,
      'referrer-policy': 'same-origin',
    });
  });

  it.each(['/api/rules', ...FILES])('gets no answer of %s, and the route keeps its own policy', async (path) => {
    expect(await selfHosted(path)).toEqual({ 'x-frame-options': 'DENY', 'referrer-policy': 'same-origin' });
  });

  it.each([...PAGES, '/api/rules'])('gets each header one time from the hosted Madison: %s', async (path) => {
    const headers = await hosted(path);
    expect([headers.get('x-frame-options'), headers.get('content-security-policy')]).toEqual(['DENY', NO_FRAME]);
  });

  it.each(FILES)('gets the policy of the route itself from the hosted Madison: %s', async (path) => {
    const headers = await hosted(path, { 'Content-Security-Policy': OWN });
    expect([headers.get('x-frame-options'), headers.get('content-security-policy')]).toEqual(['DENY', OWN]);
  });
});

describe('another site that a page loads something from, or has a link to', () => {
  it.each([...PAGES, ...FILES])('never hears the address of a self-hosted Madison: %s', async (path) => {
    expect((await selfHosted(path))['referrer-policy']).toBe('same-origin');
  });

  it.each([...PAGES, ...FILES])('hears only the host of the hosted Madison: %s', async (path) => {
    expect((await hosted(path)).get('referrer-policy')).toBe('strict-origin');
  });
});
