import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';

const h = vi.hoisted(() => ({ requireStaffApi: vi.fn() }));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/libs/auth', () => ({ requireStaffApi: h.requireStaffApi }));

import { earlierData, resetEarlierData, SETUP_WAITS_MS } from '@/libs/setup/earlier-data';

import { DELETE, GET } from '../../internal/setup/earlier-data/route';
import { POST } from '../earlier-data/route';

const SITE = 'http://127.0.0.1:3000';
const TOKEN = 'a1'.repeat(32);
const choose = (body: unknown, origin: string | null = SITE) =>
  POST(
    new Request(`${SITE}/api/setup/earlier-data`, {
      method: 'POST',
      headers: { host: '127.0.0.1:3000', 'content-type': 'application/json', ...(origin ? { origin } : {}) },
      body: JSON.stringify(body),
    }),
  );
/** What setup asks, from the terminal: with the token of its run. */
const setupAsks = async (authorization: string | null = `Bearer ${TOKEN}`) => {
  const response = await GET(
    new Request(`${SITE}/api/internal/setup/earlier-data`, { headers: authorization ? { authorization } : {} }) as never,
  );
  return { status: response.status, body: (await response.json()) as { choice?: unknown } };
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.useRealTimers();
  resetEarlierData();
  vi.stubEnv('MADISON_AUTH', 'local');
  vi.stubEnv('MADISON_SETUP_TOKEN', TOKEN);
  h.requireStaffApi.mockResolvedValue({ workspaceId: 'zernio' });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('the choice about the data of an earlier Madison', () => {
  it('is nothing to choose without the token of a run of setup, or with a token that setup does not make', async () => {
    for (const value of ['', 'short', 'A1'.repeat(32), `${TOKEN} `.repeat(2)]) {
      vi.stubEnv('MADISON_SETUP_TOKEN', value);
      expect(earlierData()).toBeNull();
      expect((await setupAsks(`Bearer ${value}`)).status).toBe(401);
      expect((await choose({ choice: 'keep' })).status).toBe(409);
    }
  });

  it('gives setup the answer only with its token, and the answer is only the choice', async () => {
    expect((await setupAsks(null)).status).toBe(401);
    expect((await setupAsks(`Bearer ${'b2'.repeat(32)}`)).status).toBe(401);
    expect(await setupAsks()).toEqual({ status: 200, body: { choice: null } });
    expect(earlierData()).toEqual({ setupWaits: true, choice: null });
  });

  it('starts fresh only after the typed confirm, and only while setup waits', async () => {
    // Setup has not asked: it does not wait, so nothing would delete the data.
    expect((await choose({ choice: 'fresh', confirm: 'delete' })).status).toBe(409);
    await setupAsks();
    for (const body of [
      { choice: 'fresh' },
      { choice: 'fresh', confirm: 'yes' },
      { choice: 'fresh', confirm: 'DELETE' },
      { choice: 'run' },
      null,
    ]) {
      expect((await choose(body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await setupAsks()).body.choice).toBeNull();
    const answer = await choose({ choice: 'fresh', confirm: 'delete' });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ earlierData: { setupWaits: true, choice: 'fresh' } });
    expect((await setupAsks()).body.choice).toBe('fresh');
    // Given once: keep after fresh changes nothing.
    expect((await choose({ choice: 'keep' })).status).toBe(409);
    expect((await setupAsks()).body.choice).toBe('fresh');
  });

  it('keeps the data at any time, and then cannot start fresh from the page', async () => {
    expect((await choose({ choice: 'keep' })).status).toBe(200);
    await setupAsks();
    expect((await choose({ choice: 'fresh', confirm: 'delete' })).status).toBe(409);
    expect((await setupAsks()).body.choice).toBe('keep');
  });

  it('says that setup does not wait any more when it stopped asking', async () => {
    vi.useFakeTimers();
    await setupAsks();
    vi.advanceTimersByTime(SETUP_WAITS_MS + 1);
    expect(earlierData()).toEqual({ setupWaits: false, choice: null });
    expect((await choose({ choice: 'fresh', confirm: 'delete' })).status).toBe(409);
  });

  it('when setup stops with no answer (Ctrl-C), a fresh that it did not take is no answer, and the page shows the command', async () => {
    const setupStops = async (authorization: string | null = `Bearer ${TOKEN}`) =>
      (
        await DELETE(
          new Request(`${SITE}/api/internal/setup/earlier-data`, {
            method: 'DELETE',
            headers: authorization ? { authorization } : {},
          }) as never,
        )
      ).status;
    await setupAsks();
    expect((await choose({ choice: 'fresh', confirm: 'delete' })).status).toBe(200);
    // Only with the token of the run.
    expect(await setupStops(null)).toBe(401);
    expect(await setupStops(`Bearer ${'b2'.repeat(32)}`)).toBe(401);
    expect(earlierData()).toEqual({ setupWaits: true, choice: 'fresh' });
    expect(await setupStops()).toBe(200);
    expect(earlierData()).toEqual({ setupWaits: false, choice: null });
    expect((await choose({ choice: 'fresh', confirm: 'delete' })).status).toBe(409);
    expect((await choose({ choice: 'keep' })).status).toBe(200);
    // A keep stays a keep.
    expect(await setupStops()).toBe(200);
    expect(earlierData()).toEqual({ setupWaits: false, choice: 'keep' });
  });

  it('takes the answer only from the logged-in owner, on a page of this app', async () => {
    await setupAsks();
    expect((await choose({ choice: 'fresh', confirm: 'delete' }, 'https://evil.example')).status).toBe(403);
    expect((await choose({ choice: 'fresh', confirm: 'delete' }, null)).status).toBe(403);
    h.requireStaffApi.mockRejectedValue(new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in first' }));
    expect((await choose({ choice: 'fresh', confirm: 'delete' })).status).toBe(401);
    expect((await setupAsks()).body.choice).toBeNull();
  });
});
