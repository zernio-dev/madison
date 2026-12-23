import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The update notice of a self-hosted Madison, with the real statements on the real migrations. A server on this computer stands in for
// GitHub: no request leaves.

const h = vi.hoisted(() => ({ db: null as unknown, signedIn: true }));
vi.mock('@madison/core/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@madison/core/db', async (original) => ({
  ...(await original<object>()),
  getDb: () => h.db,
}));
vi.mock('@madison/core/madison/active-workspace', () => ({
  activeWorkspaceId: () => 'w1',
}));
vi.mock('@madison/core/madison/version', () => ({ MADISON_VERSION: '0.1.9' }));
vi.mock('@/libs/auth', async () => {
  const { ApiError } = await vi.importActual<typeof import('@madison/core/api/errors')>('@madison/core/api/errors');
  return {
    requireStaffApi: async () => {
      if (!h.signedIn)
        throw new ApiError({
          code: 'authentication_required' as never,
          status: 401,
          message: 'Log in',
        });
      return {
        userId: 'user-1',
        email: 'person@a.example',
        name: 'Person',
        image: null,
        workspaceId: 'w1',
      };
    },
    staffWorkspaceId: () => 'w1',
  };
});
vi.mock('@madison/core/madison/workspaces', async (original) => ({
  ...(await original<object>()),
  withMadisonRequest: (_workspaceId: string, run: () => Promise<unknown>) => run(),
}));
vi.mock('@/libs/setup/setup-gate', () => ({
  requireSetupDone: async () => undefined,
  waitsForSetup: async () => false,
}));

import { checkForUpdate, readUpdates, switchUpdates, type Updates } from '@madison/core/madison/updates/updates';

import { POST as check } from '../check/route';
import { GET, POST as turn } from '../route';

const pg = drizzle(new PGlite(), { casing: 'snake_case' });
const asked: { url: string; init?: RequestInit; request?: IncomingMessage }[] = [];
const realFetch = globalThis.fetch;
const TAG = 'https://github.com/zernio-dev/madison/releases/tag/';
/** What the stand-in answers: a redirect to this address, or no answer at all. */
let location: string | null = null;
let github: Server;

const ORIGIN = 'http://localhost:3000';
const press = (body: unknown = {}, headers: Record<string, string> = {}) =>
  new Request(`${ORIGIN}/api/updates`, {
    method: 'POST',
    headers: {
      host: 'localhost:3000',
      origin: ORIGIN,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
      ...headers,
    },
    body: JSON.stringify(body),
  });
const rowMap = async () =>
  (
    (await pg.execute(sql`select customer_id, pending_findings from madison_state`)).rows as {
      customer_id: string;
      pending_findings: object;
    }[]
  )[0];

beforeAll(async () => {
  await migrate(pg, {
    migrationsFolder: fileURLToPath(new URL('../../../../../../packages/core/drizzle', import.meta.url)),
  });
  h.db = pg;
  github = createServer((request, response) => {
    asked.at(-1)!.request = request;
    if (location) response.setHeader('location', location);
    response.writeHead(location ? 302 : 404).end();
  });
  await new Promise<void>((listens) => github.listen(0, '127.0.0.1', listens));
}, 60_000);
afterAll(() => new Promise((closed) => github.close(closed)));
beforeEach(async () => {
  await pg.execute(sql`delete from madison_state`);
  asked.length = 0;
  location = `${TAG}v0.1.10`;
  Object.assign(h, { signedIn: true });
  vi.stubEnv('MADISON_AUTH', 'local');
  vi.stubEnv('MADISON_MODE', '');
  vi.stubEnv('MADISON_UPDATE_COMMAND', 'npx @zernio/madison@latest update');
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    asked.push({ url, init });
    return realFetch(`http://127.0.0.1:${(github.address() as AddressInfo).port}${new URL(url).pathname}`, init);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const NOW = new Date('2026-12-23T12:00:00Z');
const later = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000);

describe('the request', () => {
  it('asks GitHub for the page of the newest release, and says nothing about the install', async () => {
    await checkForUpdate(NOW);
    expect(asked).toHaveLength(1);
    const [{ url, init, request }] = asked;
    expect(url).toBe('https://github.com/zernio-dev/madison/releases/latest');
    expect(init).toMatchObject({
      method: 'HEAD',
      redirect: 'manual',
      credentials: 'omit',
    });
    expect(init?.body).toBeUndefined();
    // What really arrives: fetch adds four headers of its own, the same in every program that uses it.
    const { host: _host, connection: _connection, ...headers } = request!.headers;
    expect(request!.method).toBe('HEAD');
    expect(request!.url).toBe('/zernio-dev/madison/releases/latest');
    expect(headers).toEqual({
      'user-agent': 'Madison',
      accept: '*/*',
      'accept-language': '*',
      'sec-fetch-mode': 'cors',
      'accept-encoding': expect.stringMatching(/^[a-z, ]+$/),
    });
  });

  it('gives the newer release with the command of the install, and nothing for the same or an older one', async () => {
    await checkForUpdate(NOW);
    expect(await readUpdates(NOW)).toEqual({
      version: '0.1.9',
      on: true,
      due: false,
      update: {
        version: '0.1.10',
        command: 'npx @zernio/madison@latest update',
      },
    });
    vi.stubEnv('MADISON_UPDATE_COMMAND', '');
    expect((await readUpdates(NOW)).update).toEqual({
      version: '0.1.10',
      command: null,
    });
    for (const tag of ['v0.1.9', 'v0.1.8']) {
      await pg.execute(sql`delete from madison_state`);
      location = TAG + tag;
      await checkForUpdate(NOW);
      expect((await readUpdates(NOW)).update).toBeNull();
    }
  });

  it('is silent when GitHub gives another answer or none, and keeps the release that it knows', async () => {
    await checkForUpdate(NOW);
    location = 'https://example.com/zernio-dev/madison/releases/tag/v9.9.9';
    await checkForUpdate(later(25));
    location = null;
    await checkForUpdate(later(50));
    vi.stubGlobal('fetch', async () => {
      asked.push({ url: 'none' });
      throw new TypeError('fetch failed');
    });
    await expect(checkForUpdate(later(75))).resolves.toBeUndefined();
    expect(asked).toHaveLength(4);
    expect((await readUpdates(later(75))).update?.version).toBe('0.1.10');
  });
});

describe('once a day', () => {
  it('lets one of many pages ask, and the next one after 24 hours', async () => {
    await Promise.all([checkForUpdate(NOW), checkForUpdate(NOW), checkForUpdate(NOW)]);
    // A page that read its clock a moment before the one that was first.
    await checkForUpdate(new Date(NOW.getTime() - 5));
    expect((await readUpdates(new Date(NOW.getTime() - 5))).due).toBe(false);
    await checkForUpdate(later(23.9));
    expect(asked).toHaveLength(1);
    expect((await readUpdates(later(23.9))).due).toBe(false);
    expect((await readUpdates(later(24))).due).toBe(true);
    await checkForUpdate(later(24));
    expect(asked).toHaveLength(2);
  });

  it('counts a request that did not end, because its time is stored before', async () => {
    vi.stubGlobal('fetch', async () => {
      expect(await rowMap()).toMatchObject({
        customer_id: 'install:updates',
        pending_findings: { checkedAt: NOW.toISOString() },
      });
      asked.push({ url: 'cut off' });
      throw new Error('cut off');
    });
    await checkForUpdate(NOW);
    await checkForUpdate(later(1));
    expect(asked).toHaveLength(1);
  });

  it('asks again when the clock was wrong and the last time is after now', async () => {
    await checkForUpdate(later(24 * 365));
    expect((await readUpdates(NOW)).due).toBe(true);
    await checkForUpdate(NOW);
    expect(asked).toHaveLength(2);
  });
});

describe('the routes', () => {
  it('reads without a request, and the check is a press of its own', async () => {
    expect(await (await GET()).json()).toEqual({ version: '0.1.9', on: true, due: true, update: null });
    expect(asked).toHaveLength(0);
    const answer = (await (await check(press())).json()) as Updates;
    expect(answer).toMatchObject({ due: false, update: { version: '0.1.10' } });
    expect(asked).toHaveLength(1);
  });

  it('off: no button, and no request, also from a page that was open before', async () => {
    await check(press());
    expect(await (await turn(press({ on: false }))).json()).toEqual({
      version: '0.1.9',
      on: false,
      due: false,
      update: null,
    });
    await checkForUpdate(new Date(Date.now() + 48 * 3_600_000));
    expect(await (await check(press())).json()).toMatchObject({
      on: false,
      update: null,
    });
    expect(asked).toHaveLength(1);
    // On again: what was known shows at once.
    expect(await (await turn(press({ on: true }))).json()).toMatchObject({
      on: true,
      update: { version: '0.1.10' },
    });
    expect(asked).toHaveLength(1);
  });

  it('off before the first check: nothing was ever asked', async () => {
    await switchUpdates(false);
    await check(press());
    expect(asked).toHaveLength(0);
  });

  it('refuses a body that is no switch, a page of another site, and a person who is not logged in', async () => {
    expect((await turn(press({ on: 'no' }))).status).toBe(400);
    for (const route of [turn, check])
      expect(
        (
          await route(
            press(
              { on: false },
              {
                origin: 'https://other.example',
                'sec-fetch-site': 'cross-site',
              },
            ),
          )
        ).status,
      ).toBe(403);
    h.signedIn = false;
    for (const answer of [await GET(), await turn(press({ on: false })), await check(press())]) expect(answer.status).toBe(401);
    expect(asked).toHaveLength(0);
    expect(await rowMap()).toBeUndefined();
  });

  it.each([
    ['the hosted Madison with many workspaces', 'google', 'cloud'],
    ['the single hosted Madison', 'zernio', ''],
  ])('%s has no such routes, and asks nobody', async (_name, auth, mode) => {
    vi.stubEnv('MADISON_AUTH', auth);
    vi.stubEnv('MADISON_MODE', mode);
    for (const answer of [await GET(), await turn(press({ on: true })), await check(press())]) expect(answer.status).toBe(404);
    expect(asked).toHaveLength(0);
    expect(await rowMap()).toBeUndefined();
  });
});
