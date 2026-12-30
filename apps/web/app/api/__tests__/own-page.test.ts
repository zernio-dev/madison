import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';

import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';

/**
 * A change that the session cookie allows comes from a page of this app: its `Origin` is exactly the app's own host. This walks every
 * route of the app folder, so a new one is here from its first day. One that does not look at the page is on the list below, with the reason.
 */

vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
const h = vi.hoisted(() => ({ asked: 0, headers: new Headers() }));
vi.mock('next/headers', () => ({
  headers: async () => h.headers,
  cookies: async () => ({ get: () => undefined, has: () => false, getAll: () => [], set: () => {} }),
}));
const nobody = async () => {
  h.asked += 1;
  throw new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in first' });
};
vi.mock('@/libs/auth', async (original) => ({
  ...(await original<typeof import('@/libs/auth')>()),
  requireStaffApi: nobody,
  requireDeleteCaller: nobody,
  personOfRequest: nobody,
}));
vi.mock('@/libs/auth/cloud-staff', async (original) => ({
  ...(await original<typeof import('@/libs/auth/cloud-staff')>()),
  requireCloudStaff: nobody,
}));

/** Routes that change something and do not look at the page, and what they check in its place. */
const OWN_CHECK: Record<string, string> = {
  'api/auth/[...all]/route.ts':
    'the login library: it refuses a request with a cookie whose origin, or referer when there is none, is not the app’s own',
  'api/internal/madison/agent-actions/route.ts': 'the agent service, with the callback token',
  'api/internal/madison/agent-events/route.ts': 'the agent service, with the callback token',
  'api/internal/madison/agent-result/route.ts': 'the agent service, with the callback token',
  'api/internal/madison/purge-deleted-chats/route.ts': 'the agent service, with the callback token',
  'api/staff/workspace-actions/route.ts': 'the server of Zernio, with a signature of the body: a cookie never counts (libs/staff-actions)',
  'mcp/route.ts':
    'a program with a key of Settings, only as a bearer token: a cookie never counts, and the origin is Madison’s own or none (libs/mcp)',
  'api/internal/setup/earlier-data/route.ts': 'scripts/setup on the same computer, with the token of that run',
};

const APP = join(__dirname, '../..');
const CHANGES = ['POST', 'PUT', 'PATCH', 'DELETE'] as const;
type Route = Partial<Record<(typeof CHANGES)[number], (request: Request, context: unknown) => Promise<Response>>>;
const files = readdirSync(APP, { recursive: true, encoding: 'utf8' })
  .map((file) => file.split(sep).join('/'))
  .filter((file) => /(^|\/)route\.[jt]sx?$/.test(file))
  .sort();
const source = (file: string) => readFileSync(join(APP, file), 'utf8');
/** Any way to write it: a route that this misses would still be found by its export, below. */
const changing = files.filter((file) => CHANGES.some((method) => new RegExp(`\\b${method}\\b`).test(source(file))));

const HOST = 'madison.example.com';
const ORIGINS: Record<string, string | null> = {
  'no origin': null,
  'the origin null': 'null',
  'another name of the domain': 'https://status.example.com',
  'the domain itself': 'https://example.com',
  'a name that ends the same': `https://x${HOST}`,
  'another port': `https://${HOST}:8443`,
  'text that is no address': HOST,
};
const params = Promise.resolve({ id: '652f1c2e9b1e8a0012345678', kind: 'daily-review', name: 'openai', messageId: 'm', index: '0' });

async function answer(route: Route, method: (typeof CHANGES)[number], file: string, origin: string | null) {
  const headers = { host: HOST, cookie: 'session=1', 'content-type': 'text/plain', ...(origin === null ? {} : { origin }) };
  const request = new NextRequest(`https://${HOST}/${file.replace(/\/route\.[jt]sx?$/, '')}`, { method, headers, body: '{}' });
  const response = await route[method]!(request, { params });
  const body = (await response.json().catch(() => null)) as { error?: string | { message?: string } } | null;
  return { status: response.status, words: JSON.stringify(body) };
}
const PAGE = 'Make this change from a page of Madison';

it('finds the routes, and the list names only routes that change something', () => {
  expect(changing.length).toBeGreaterThan(55);
  for (const file of Object.keys(OWN_CHECK)) expect(changing).toContain(file);
});

it('only the listed routes have the wrapper that does not look at the page, and each asks for its secret first', () => {
  const service = files.filter((file) => source(file).includes('withServiceErrors'));
  expect(service.filter((file) => !file.startsWith('api/internal/'))).toEqual([]);
  expect(service.filter((file) => changing.includes(file) && !(file in OWN_CHECK))).toEqual([]);
  for (const file of service) expect(source(file)).toMatch(/requireBearerSecret\(request, /);
});

it.each(Object.keys(OWN_CHECK).filter((file) => file.startsWith('api/internal/')))('%s changes nothing without its token', async (file) => {
  vi.stubEnv('MADISON_MODE', '');
  vi.stubEnv('MADISON_AUTH', '');
  const route = (await import(join(APP, file))) as Route;
  const methods = CHANGES.filter((method) => method in route);
  expect(methods.length).toBeGreaterThan(0);
  for (const method of methods) expect([method, (await answer(route, method, file, `https://${HOST}`)).status]).toEqual([method, 401]);
  vi.unstubAllEnvs();
});

it('the only file of server actions is the one of the staff page, below', () => {
  const web = join(APP, '..');
  const actions = ['app', 'components', 'libs'].flatMap((folder) =>
    readdirSync(join(web, folder), { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.[jt]sx?$/.test(file) && !file.includes('__tests__'))
      .map((file) => `${folder}/${file.split(sep).join('/')}`)
      .filter((file) => /^\s*['"]use server['"]/m.test(readFileSync(join(web, file), 'utf8'))),
  );
  expect(actions).toEqual(['app/admin/actions.ts']);
});

it('the login library keeps its own check of the origin', () => {
  const settings = readdirSync(join(APP, '../libs/auth')).filter((name) => name.endsWith('.ts'));
  for (const name of settings)
    expect(readFileSync(join(APP, '../libs/auth', name), 'utf8')).not.toMatch(/disableCSRFCheck|disableOriginCheck/);
});

describe.each(['cloud', 'hosted for one company'])('%s', (mode) => {
  beforeEach(() => {
    vi.stubEnv('MADISON_MODE', mode === 'cloud' ? 'cloud' : '');
    vi.stubEnv('MADISON_AUTH', '');
    vi.stubGlobal('fetch', async () => {
      throw new Error('no network here');
    });
    h.asked = 0;
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each(changing.filter((file) => !(file in OWN_CHECK)))('%s takes a change from a page of the app only', async (file) => {
    const route = (await import(join(APP, file))) as Route;
    const methods = CHANGES.filter((method) => method in route);
    expect(methods.length).toBeGreaterThan(0);
    for (const method of methods) {
      for (const [name, origin] of Object.entries(ORIGINS)) {
        const refused = await answer(route, method, file, origin);
        expect([method, name, refused.status, refused.words.includes(PAGE)]).toEqual([method, name, 403, true]);
      }
      // Nobody was asked who they are, and nothing was read.
      expect(h.asked).toBe(0);
      expect((await answer(route, method, file, `https://${HOST}`)).words).not.toContain(PAGE);
      h.asked = 0;
    }
  });

  it.each(files.filter((file) => !changing.includes(file)))('%s only reads', async (file) => {
    const route = (await import(join(APP, file))) as Route;
    expect(CHANGES.filter((method) => method in route)).toEqual([]);
  });

  it('a form of the staff page comes from a page of the app', async () => {
    const actions = Object.values(await import('../../admin/actions')) as ((form: FormData) => Promise<void>)[];
    expect(actions.length).toBeGreaterThan(5);
    for (const action of actions) {
      for (const origin of [null, 'https://status.example.com']) {
        h.headers = new Headers({ host: HOST, ...(origin ? { origin } : {}) });
        await expect(action(new FormData())).rejects.toThrow(PAGE);
      }
      expect(h.asked).toBe(0);
      h.headers = new Headers({ host: HOST, origin: `https://${HOST}` });
      await expect(action(new FormData())).rejects.toThrow('Log in first');
      h.asked = 0;
    }
  });
});

it('on a computer of one’s own, the rule of the address stays the one that decides', async () => {
  vi.stubEnv('MADISON_AUTH', 'local');
  vi.stubEnv('MADISON_MODE', '');
  const route = (await import('../findings/clear/route')) as unknown as Route;
  expect((await answer(route, 'POST', 'api/findings/clear/route.ts', null)).words).not.toContain(PAGE);
  vi.unstubAllEnvs();
});
