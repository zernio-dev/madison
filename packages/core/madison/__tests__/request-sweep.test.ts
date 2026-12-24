import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_SECRETS, fakeProviderError, fakeSecretsIn, leaksIn } from '@madison/errors/leaks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const GOOGLE = {
  platform: 'google',
  customerId: '1234567890',
  socialAccountId: 'a1',
  profileId: 'p1',
  currency: 'USD',
  timeZone: 'America/New_York',
};
const META = { ...GOOGLE, platform: 'meta', customerId: 'act_99', socialAccountId: 'a2' };

const fetchMock = vi.fn<typeof fetch>();
const latest: Record<string, object> = {};
vi.mock('@madison/core/db', () => ({ getDb: () => ({}) }));
const requireModel = vi.fn(async () => {});
vi.mock('../services/require-model', () => ({ requireModel: () => requireModel() }));
vi.mock('../repositories/sweeps.repository', () => ({
  findLatestSweepsPerKind: async (_db: unknown, { customerId }: { customerId: string }) => ({ latest: latest[customerId] ?? {} }),
}));

/** A fresh process with these settings: they are read once, when the modules load. */
async function requestSweepOf(settings: unknown) {
  vi.resetModules();
  // An empty folder, so that a `company/` of this clone does not answer for the settings.
  vi.stubEnv('MADISON_COMPANY_DIR', mkdtempSync(join(tmpdir(), 'madison-company-')));
  vi.stubEnv('MADISON_COMPANY_CONFIG', JSON.stringify(settings));
  return (await import('../services/request-sweep')).requestSweep;
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('MADISON_SCHEDULER_URL', 'https://scheduler.test');
  vi.stubEnv('CRON_SECRET', 'secret');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('the log of a refused check', () => {
  it('has the kind and the reason in fixed words, and nothing else', async () => {
    const lines: unknown[][] = [];
    const requestSweep = await requestSweepOf({ workspace: { id: 'acme' }, accounts: [GOOGLE] });
    const { logger } = await import('@madison/core/logger');
    vi.spyOn(logger, 'info').mockImplementation((...line) => void lines.push(line));
    const { ApiError } = await import('../../api/errors');
    requireModel.mockRejectedValueOnce(
      new ApiError({ code: 'invalid_resource_state', status: 409, message: 'No model.', details: { reason: 'model_needed' } } as never),
    );
    await expect(requestSweep({ kind: 'daily' })).rejects.toMatchObject({ status: 409 });
    await expect(requestSweep({ kind: 'hourly', platform: 'meta' })).rejects.toMatchObject({ status: 409 });
    const text = '[sweep] a check by hand was refused';
    expect(lines).toEqual([
      [text, { kind: 'daily', reason: 'no-model' }],
      [text, { kind: 'hourly', reason: 'no-account' }],
    ]);
  });
});

describe('requestSweep with no ad account', () => {
  it.each([[undefined], ['google'], ['meta']] as const)(
    'answers 409 with what to do for %s, and asks the scheduler for nothing',
    async (platform) => {
      const requestSweep = await requestSweepOf({ workspace: { id: 'acme' }, accounts: [] });
      await expect(requestSweep({ kind: 'hourly', platform })).rejects.toMatchObject({
        status: 409,
        message: `Madison has no ${platform ? { google: 'Google Ads', meta: 'Meta Ads' }[platform] : 'ad'} account to check. Choose one.`,
        details: { reason: 'no-account' },
      });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('answers the same when the settings have no list at all', async () => {
    const requestSweep = await requestSweepOf({});
    await expect(requestSweep({ kind: 'daily' })).rejects.toMatchObject({
      status: 409,
      message: 'Madison has no ad account to check. Choose one.',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('asks for the sweep of the platform that has an account, and refuses the one that has none', async () => {
    const requestSweep = await requestSweepOf({ workspace: { id: 'acme' }, accounts: [META] });
    fetchMock.mockResolvedValue(Response.json({ sweepId: 's1', status: 'ok', counts: null }));
    await expect(requestSweep({ kind: 'hourly', platform: 'meta' })).resolves.toMatchObject({ sweepId: 's1' });
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ kind: 'hourly', customerId: 'act_99' });
    await expect(requestSweep({ kind: 'hourly', platform: 'google' })).rejects.toMatchObject({
      status: 409,
      message: 'Madison has no Google Ads account to check. Choose one.',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('asks for every account with one account chosen', async () => {
    const requestSweep = await requestSweepOf({ workspace: { id: 'acme' }, accounts: [GOOGLE] });
    fetchMock.mockResolvedValue(Response.json({ sweepId: 's2', status: 'ok', counts: null }));
    await requestSweep({ kind: 'daily' });
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ kind: 'daily' });
  });

  it('asks for no daily or weekly check with no model, which writes their review; the hourly one goes', async () => {
    const requestSweep = await requestSweepOf({ workspace: { id: 'acme' }, accounts: [GOOGLE] });
    fetchMock.mockImplementation(async () => Response.json({ sweepId: 's2', status: 'ok', counts: null }));
    requireModel.mockRejectedValue(new Error('Madison needs a model first.'));
    try {
      for (const kind of ['daily', 'weekly'] as const) await expect(requestSweep({ kind })).rejects.toThrow('Madison needs a model first.');
      expect(fetchMock).not.toHaveBeenCalled();
      await requestSweep({ kind: 'hourly' });
      expect(fetchMock).toHaveBeenCalledOnce();
    } finally {
      requireModel.mockResolvedValue(undefined);
    }
  });

  it('sweeps a chosen account that is switched off, as the scheduler lets it', async () => {
    const requestSweep = await requestSweepOf({ workspace: { id: 'acme' }, accounts: [{ ...GOOGLE, enabled: false }] });
    fetchMock.mockImplementation(async () => Response.json({ sweepId: 's3', status: 'ok', counts: null }));
    await expect(requestSweep({ kind: 'hourly', platform: 'google' })).resolves.toMatchObject({ sweepId: 's3' });
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ kind: 'hourly', customerId: '1234567890' });
    await expect(requestSweep({ kind: 'hourly', platform: 'meta' })).rejects.toMatchObject({ status: 409 });
    // "Every account" is the switched-on ones: the scheduler would answer 400 for none.
    await expect(requestSweep({ kind: 'daily' })).rejects.toMatchObject({
      status: 409,
      message: 'All your ad accounts are switched off in Madison. Switch one on in madison.yaml.',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("names each platform's own account when both are chosen, and still needs the scheduler URL", async () => {
    const requestSweep = await requestSweepOf({ workspace: { id: 'acme' }, accounts: [META, GOOGLE] });
    fetchMock.mockImplementation(async () => Response.json({ sweepId: 's4', status: 'ok', counts: null }));
    await requestSweep({ kind: 'hourly', platform: 'google' });
    await requestSweep({ kind: 'hourly', platform: 'meta' });
    expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      { kind: 'hourly', customerId: '1234567890' },
      { kind: 'hourly', customerId: 'act_99' },
    ]);
    vi.stubEnv('MADISON_SCHEDULER_URL', '');
    await expect(requestSweep({ kind: 'hourly' })).rejects.toMatchObject({ status: 503 });
  });
});

describe('requestSweep while a check of that kind runs', () => {
  it('answers with the run of each account asked for, and with the refusal only when there is none', async () => {
    const requestSweep = await requestSweepOf({ workspace: { id: 'acme' }, accounts: [GOOGLE, { ...META, enabled: false }] });
    fetchMock.mockImplementation(async () => Response.json({ error: 'A hourly sweep is already running' }, { status: 409 }));
    await expect(requestSweep({ kind: 'hourly' })).rejects.toMatchObject({
      status: 409,
      message: 'The hourly check is running.',
      details: { reason: 'runs' },
    });
    const run = (time: string) => ({ hourly: { status: 'running', startedAt: new Date(time) } });
    latest[GOOGLE.customerId] = run('2026-12-21T14:07:00Z');
    latest[META.customerId] = run('2026-12-21T14:08:00Z');
    try {
      expect(await requestSweep({ kind: 'hourly' })).toEqual({ since: { google: '2026-12-21T14:07:00.000Z' } });
      expect(await requestSweep({ kind: 'hourly', platform: 'meta' })).toEqual({ since: { meta: '2026-12-21T14:08:00.000Z' } });
      await expect(requestSweep({ kind: 'daily' })).rejects.toMatchObject({ status: 409 });
    } finally {
      for (const id of [GOOGLE.customerId, META.customerId]) delete latest[id];
    }
  });
});

describe('requestSweep when the scheduler fails', () => {
  const failing = async () => {
    const requestSweep = await requestSweepOf({ workspace: { id: 'acme' }, accounts: [GOOGLE] });
    return requestSweep({ kind: 'hourly' }).then(
      () => '',
      (error: Error) => error.message,
    );
  };

  it('does not say to try again when the scheduler refuses the app: only its settings help', async () => {
    for (const status of [401, 503]) {
      fetchMock.mockResolvedValueOnce(Response.json({ error: 'CRON_SECRET is too short' }, { status }));
      expect(await failing()).toMatch(/^No check can start by hand here: .+ \(Error ID: [A-Z0-9]{8}\)$/);
    }
    fetchMock.mockResolvedValueOnce(Response.json({ error: 'Internal error' }, { status: 500 }));
    expect(await failing()).toMatch(/Try again in a minute\. \(Error ID/);
  });

  it("shows the scheduler's own words with their id, and never a raw answer, address or setting", async () => {
    const own = 'Zernio did not answer as it should. (Error ID: ABCD2345)';
    fetchMock.mockResolvedValueOnce(Response.json({ error: own }, { status: 500 }));
    expect(await failing()).toBe(own);
    fetchMock.mockResolvedValueOnce(Response.json({ error: fakeProviderError() }, { status: 500 }));
    const raw = await failing();
    fetchMock.mockRejectedValueOnce(new Error(`connect ECONNREFUSED ${FAKE_SECRETS.host}`));
    const silent = await failing();
    expect(silent).toMatch(/^Madison's scheduler does not answer\. Check that it runs\. \(Error ID/);
    vi.stubEnv('MADISON_SCHEDULER_URL', '');
    const unset = await failing();
    for (const text of [raw, silent, unset]) {
      expect(text).toMatch(/ \(Error ID: [A-Z0-9]{8}\)$/);
      expect([...leaksIn(text), ...fakeSecretsIn(text)]).toEqual([]);
      expect(text).not.toMatch(/MADISON_|CRON_|ECONN|500/);
    }
  });
});
