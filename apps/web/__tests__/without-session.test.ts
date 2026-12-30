import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';

import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * Walks every page and every route of the app as a visitor with no session. The list comes from the app folder, so a new page or
 * route is here from its first day: one that opens without a session fails, unless it is on the short lists below, each with its reason.
 * The gate itself (proxy.ts) has its own walk, in proxy.test.ts: here each page and route stands alone, as if there were no gate.
 */

// The first page of each walk loads the whole app: on a busy computer that takes longer than the usual 5 seconds.
vi.setConfig({ testTimeout: 30_000 });

const h = vi.hoisted(() => ({ mode: 'cloud' as 'cloud' | 'local' | 'staff', reads: [] as string[] }));
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' }),
  cookies: async () => ({ get: () => undefined, has: () => false, getAll: () => [], set: () => {} }),
}));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
// Of an install that is not hosted: it takes the ad accounts that the set-up in the terminal changed, before the session is looked at. The
// visitor gets none of it.
vi.mock('@/libs/setup/take-account-changes', () => ({ takeAccountChanges: async () => {} }));
vi.mock('@/libs/auth/config', async (original) => ({
  ...(await original<typeof import('@/libs/auth/config')>()),
  isCloudAuth: () => h.mode === 'cloud',
  isLocalAuth: () => h.mode === 'local',
  readAuthConfig: () => ({ mode: h.mode, signIn: 'zernio', turnstileSiteKey: 'site' }),
}));
vi.mock('@/libs/auth/local-request', async (original) => ({
  ...(await original<typeof import('@/libs/auth/local-request')>()),
  localRefusal: async () => null,
}));
const NOBODY = { api: { getSession: async () => null }, handler: async () => new Response(null, { status: 404 }) };
vi.mock('@/libs/auth/cloud-auth', async (original) => ({
  ...(await original<typeof import('@/libs/auth/cloud-auth')>()),
  createCloudAuth: () => NOBODY,
}));
vi.mock('@/libs/auth/local-auth', async (original) => ({
  ...(await original<typeof import('@/libs/auth/local-auth')>()),
  createLocalAuth: () => NOBODY,
}));
vi.mock('@/libs/auth/madison-auth', async (original) => ({
  ...(await original<typeof import('@/libs/auth/madison-auth')>()),
  createMadisonAuth: () => NOBODY,
}));
// Nothing is read for a visitor with no session: a page or route that asks the database or another service first is found here.
vi.mock('@madison/core/db/client', async (original) => {
  const refuse = (what: string) => {
    h.reads.push(what);
    throw new Error(`${what} without a session`);
  };
  const database = new Proxy({}, { get: (_target, name) => refuse(`a read (${String(name)})`) });
  return {
    ...(await original<typeof import('@madison/core/db/client')>()),
    getDb: () => database,
    withWorkspace: () => refuse('withWorkspace'),
  };
});
// PUT /api/setup/zernio-key notes who the owner is before it asks for the session (scripts/new-owner can run in between). It answers none of it.
vi.mock('@madison/core/madison/zernio-login/install-owner', async (original) => ({
  ...(await original<typeof import('@madison/core/madison/zernio-login/install-owner')>()),
  lookAtInstall: async () => ({ takeover: '' }),
}));

/** Pages that open without a session, and why. */
const OPEN_PAGES: Record<string, string> = {
  'login/page.tsx': 'the login page, which the first page shows to a visitor (proxy.ts)',
  'waitlist/page.tsx': 'a person who logs in and gets no workspace has no session',
  'workspace-deleted/page.tsx': 'the last page after a delete, which ended the session. It reads nothing',
};
/** Routes that answer without a session, and why. */
const OPEN_ROUTES: Record<string, string> = {
  'api/auth/[...all]/route.ts': 'the login itself',
  'api/health/route.ts': 'the health check of the deploy, with no data in the answer',
};

const APP = join(__dirname, '../app');
const files = readdirSync(APP, { recursive: true, encoding: 'utf8' })
  .map((file) => file.split(sep).join('/'))
  .sort();
const pages = files.filter((file) => /(^|\/)(page|layout|template|default)\.[jt]sx?$/.test(file) && file !== 'layout.tsx');
const routes = files.filter((file) => /(^|\/)route\.[jt]sx?$/.test(file));

const params = Promise.resolve({ id: '652f1c2e9b1e8a0012345678', kind: 'daily-review', name: 'openai', messageId: 'm', index: '0' });
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;
/** The three ways to run it: hosted for many workspaces, self-hosted, and for Zernio's own staff. */
const MODES = ['cloud', 'local', 'staff'] as const;

const WEB = join(__dirname, '..');
/** Every file of the web app with a server action, wherever it is: an action is a request of its own, to any address. */
const actionFiles = readdirSync(WEB, { encoding: 'utf8' })
  .filter((name) => !['node_modules', '.next', 'dist', 'public', '__tests__'].includes(name))
  .flatMap((name) =>
    statSync(join(WEB, name)).isDirectory()
      ? readdirSync(join(WEB, name), { recursive: true, encoding: 'utf8' }).map((file) => join(name, file))
      : [name],
  )
  .map((file) => file.split(sep).join('/'))
  .filter((file) => /\.[cm]?[jt]sx?$/.test(file) && !file.includes('__tests__/'))
  .filter((file) => /^\s*['"]use server['"]/m.test(readFileSync(join(WEB, file), 'utf8')))
  .sort();

/** What each method of each route answered, over the ways to run it. */
const answers = new Map<string, number[]>();

/** To the login page, or no such page (the staff page does not say that it exists). Never to a page that opens something. */
const CLOSED = /^(NEXT_REDIRECT;(replace|push);\/\?error=signed_out[^;]*;30[37];|NEXT_HTTP_ERROR_FALLBACK;404)$/;

/** How it ends for the visitor: Next's own error of `redirect` or `notFound`. Any other end is what the page or action did instead. */
async function endOf(run: () => unknown): Promise<string> {
  try {
    await run();
    return 'it opens';
  } catch (error) {
    const digest = (error as { digest?: string }).digest;
    return digest ?? `it fails: ${String(error)}`;
  }
}

it('finds the pages and the routes, and the short lists name only files that are there', () => {
  expect(pages.length).toBeGreaterThan(12);
  expect(routes.length).toBeGreaterThan(80);
  for (const file of Object.keys(OPEN_PAGES)) expect(pages).toContain(file);
  for (const file of Object.keys(OPEN_ROUTES)) expect(routes).toContain(file);
  // The gate leaves /api to its routes, so no page may be there, and no file that Next serves as one (a share image, a sitemap).
  expect(pages.filter((file) => file.startsWith('api/'))).toEqual([]);
  expect(
    files.filter((file) => /^api\/(.*\/)?(favicon|icon|apple-icon|opengraph-image|twitter-image|sitemap|robots|manifest)\d*\./.test(file)),
  ).toEqual([]);
});

describe.each(MODES)('without a session, %s', (mode) => {
  beforeAll(() => {
    // The login of the app is made once per process.
    vi.resetModules();
    h.mode = mode;
    vi.stubEnv('MADISON_MODE', mode === 'cloud' ? 'cloud' : '');
    vi.stubEnv('MADISON_AUTH', mode === 'local' ? 'local' : '');
    // Where it is on, it asks for a key. Everywhere else it is not there.
    vi.stubEnv('MADISON_MCP_ADDRESS', 'true');
    // Its routes are there only with it, and then they ask who calls.
    vi.stubEnv('MADISON_OPENROUTER', 'true');
    // The way in of Zernio’s admin is there only with its secret, and then it asks for a signature.
    vi.stubEnv('MADISON_STAFF_ACTIONS_SECRET', 'only-for-this-test-and-no-real-secret');
    vi.stubGlobal('fetch', async (input: unknown) => {
      h.reads.push(`fetch ${String(input)}`);
      throw new Error('a call to another service without a session');
    });
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each(pages.filter((file) => !(file in OPEN_PAGES)))('the page %s is closed', async (file) => {
    h.reads.length = 0;
    const { default: Page } = (await import(join(APP, file))) as { default: (props: unknown) => unknown };
    expect(await endOf(() => Page({ children: null, params, searchParams: Promise.resolve({}) }))).toMatch(CLOSED);
    expect(h.reads).toEqual([]);
  });

  it.each(routes.filter((file) => !(file in OPEN_ROUTES)))('the route %s answers nothing', async (file) => {
    const route = (await import(join(APP, file))) as Record<string, unknown>;
    const methods = METHODS.filter((method) => method in route);
    expect(methods.length).toBeGreaterThan(0);
    for (const method of methods) {
      h.reads.length = 0;
      const address = `http://127.0.0.1:3000/${file.replace(/\/route\.[jt]sx?$/, '')}`;
      const request = new NextRequest(address, { method, headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' } });
      const response = await (route[method] as (request: Request, context: unknown) => Promise<Response>)(request, { params });
      const answer = `${method} ${response.status} ${response.headers.get('location') ?? ''}`.trim();
      // 401: log in first. 404: this kind of install has no such route. The way back from Zernio is opened by a browser: the login page.
      expect(answer).toMatch(/^[A-Z]+ (401|404|303 \/\?error=signed_out&next=[\w%-]+)$/);
      expect(h.reads).toEqual([]);
      const key = `${method} ${file}`;
      answers.set(key, [...(answers.get(key) ?? []), response.status]);
    }
  });

  it.each(actionFiles)('the server actions of %s do nothing', async (file) => {
    const actions = Object.entries((await import(join(WEB, file))) as Record<string, unknown>);
    expect(actions.length).toBeGreaterThan(0);
    for (const [name, action] of actions) {
      h.reads.length = 0;
      const form = new FormData();
      form.set('workspaceId', 'w1');
      expect([name, await endOf(() => (action as (form: FormData) => unknown)(form))]).toEqual([name, expect.stringMatching(CLOSED)]);
      expect(h.reads).toEqual([]);
    }
  });
});

// A 404 can also be a route that looked for the thing first. So each one must say 401, or lead to the login, in at least one way to run it.
it('every route asks who calls, and does not only find nothing', () => {
  expect(answers.size).toBeGreaterThan(80);
  expect([...answers].filter(([, statuses]) => statuses.every((status) => status === 404)).map(([key]) => key)).toEqual([]);
});

it('knows the files with server actions: a new one is called above, and belongs here', () => {
  expect(actionFiles).toEqual(['app/admin/actions.ts']);
});
