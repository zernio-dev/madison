import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { type Database, madisonSecrets } from '@madison/core/db';
import { installClientId, LOGIN_CALLBACK_PATH, RegistrationError } from '@madison/core/madison/zernio-login/install-client';
import { claimInstall, readInstallOwner } from '@madison/core/madison/zernio-login/install-owner';

import { createTestDatabase } from './sign-in-harness';

// On the real tables (PGlite), so that the primary key of madison_secrets decides a race, as it does in an install.
const settings = { MADISON_SECRET_KEY: 'ab'.repeat(32) };
const otherSettings = { MADISON_SECRET_KEY: 'cd'.repeat(32) };
const workspaceId = 'acme';
const ZERNIO = 'https://zernio.test';
const scope = 'ads:read email';

let db: Database;
beforeAll(async () => {
  db = await createTestDatabase();
});
beforeEach(async () => {
  await db.delete(madisonSecrets);
});

/** A Zernio that gives a new client id at each registration. */
function zernio(answer?: () => Response | Promise<Response>) {
  const bodies: Record<string, unknown>[] = [];
  const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return answer ? answer() : Response.json({ client_id: `client-${bodies.length}`, client_secret: 'not-used' }, { status: 201 });
  });
  return { bodies, fetchImpl: fetchImpl as unknown as typeof fetch, calls: fetchImpl };
}
const ask = (fake: ReturnType<typeof zernio>, more: { zernioUrl?: string; scope?: string; refused?: string } = {}, own = settings) =>
  installClientId(db, { workspaceId, zernioUrl: ZERNIO, scope, ...more }, { settings: own, fetchImpl: fake.fetchImpl });

describe('the registration of an install', () => {
  it('registers a public client for this computer only, with a refresh, and keeps no secret of it', async () => {
    const fake = zernio();
    expect(await ask(fake)).toBe('client-1');
    expect(fake.calls.mock.calls[0]![0]).toBe(`${ZERNIO}/api/oauth/register`);
    expect(fake.bodies[0]).toMatchObject({
      redirect_uris: ['localhost', '127.0.0.1'].map((host) => `http://${host}${LOGIN_CALLBACK_PATH}`),
      grant_types: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_method: 'none',
      scope,
    });
    const [row] = await db.select().from(madisonSecrets);
    expect(row!.sealed).not.toContain('client-1');
    expect(row!.last4).toBe('');
  });

  it('is done one time: later calls, as after a restart, ask Zernio nothing', async () => {
    const fake = zernio();
    await ask(fake);
    expect(await ask(fake)).toBe('client-1');
    expect(await ask(fake, { zernioUrl: `${ZERNIO}/` })).toBe('client-1');
    expect(fake.calls).toHaveBeenCalledTimes(1);
  });

  it('is done again for a client that Zernio does not know any more, another Zernio, other scopes, or a row that does not open', async () => {
    const fake = zernio();
    await ask(fake);
    expect(await ask(fake, { refused: 'client-1' })).toBe('client-2');
    // The old id said again: the install has a newer one already.
    expect(await ask(fake, { refused: 'client-1' })).toBe('client-2');
    expect(await ask(fake, { zernioUrl: 'https://other.test' })).toBe('client-3');
    expect(await ask(fake, { zernioUrl: 'https://other.test', scope: 'ads:read' })).toBe('client-4');
    expect(await ask(fake, { zernioUrl: 'https://other.test', scope: 'ads:read' }, otherSettings)).toBe('client-5');
    expect(await db.select().from(madisonSecrets)).toHaveLength(1);
  });

  it('ends with one client when two people press the button at the same moment', async () => {
    const fake = zernio();
    const [a, b] = await Promise.all([ask(fake), ask(fake)]);
    expect(a).toBe(b);
    expect(await ask(fake)).toBe(a);
  });

  it('stores nothing when Zernio refuses, is not there, or answers something else, and repeats nothing of the answer', async () => {
    for (const [answer, status] of [
      [() => Response.json({ error: 'a-secret-word' }, { status: 429 }), 429],
      [() => Response.json({ hello: 'a-secret-word' }, { status: 201 }), 201],
      [() => Promise.reject(new Error('a-secret-word')), null],
    ] as const) {
      const error = await ask(zernio(answer)).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(RegistrationError);
      expect((error as RegistrationError).status).toBe(status);
      expect(String(error)).not.toContain('a-secret-word');
    }
    expect(await db.select().from(madisonSecrets)).toHaveLength(0);
  });
});

describe('the owner of an install', () => {
  const claim = (zernioUserId: string, own = settings) => claimInstall(db, { workspaceId, zernioUserId }, own);

  it('is the first person who connects, and stays that one', async () => {
    expect(await readInstallOwner(db, workspaceId, settings)).toEqual({ state: 'none' });
    expect(await claim('ana')).toBe(true);
    expect(await claim('ben')).toBe(false);
    expect(await claim('ana')).toBe(true);
    expect(await readInstallOwner(db, workspaceId, settings)).toEqual({ state: 'known', zernioUserId: 'ana' });
  });

  it('is one person when two connect at the same moment', async () => {
    const people = ['ana', 'ben', 'cleo', 'dan'];
    const taken = await Promise.all(people.map((person) => claim(person)));
    expect(taken.filter(Boolean)).toHaveLength(1);
    expect(await readInstallOwner(db, workspaceId, settings)).toEqual({ state: 'known', zernioUserId: people[taken.indexOf(true)] });
  });

  it('is nobody new when the row does not open with this MADISON_SECRET_KEY', async () => {
    await claim('ana');
    expect(await readInstallOwner(db, workspaceId, otherSettings)).toEqual({ state: 'unreadable' });
    expect(await claim('ben', otherSettings)).toBe(false);
    expect(await claim('ana', otherSettings)).toBe(false);
    expect(await readInstallOwner(db, workspaceId, settings)).toEqual({ state: 'known', zernioUserId: 'ana' });
  });

  it('is of one workspace: another company folder has its own', async () => {
    await claim('ana');
    expect(await readInstallOwner(db, 'other', settings)).toEqual({ state: 'none' });
  });

  it('is never an empty id', async () => {
    await expect(claim('')).rejects.toThrow();
    expect(await readInstallOwner(db, workspaceId, settings)).toEqual({ state: 'none' });
  });
});
