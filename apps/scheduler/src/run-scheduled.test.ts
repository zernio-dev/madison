import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

/** The scheduler of a new install: its settings name no ad account. */
describe('runScheduled with no ad account', () => {
  it('says once that there is nothing to sweep, and does not fail or open the database', async () => {
    vi.resetModules();
    // An empty folder, so that a `company/` of this clone does not answer for the settings.
    vi.stubEnv('MADISON_COMPANY_DIR', mkdtempSync(join(tmpdir(), 'madison-company-')));
    vi.stubEnv('MADISON_COMPANY_CONFIG', JSON.stringify({ workspace: { id: 'acme' }, accounts: [] }));
    const { runScheduled, enabledAccounts } = await import('./run-scheduled');
    expect(enabledAccounts()).toEqual([]);
    const info = vi.fn();
    const withDb = vi.fn();
    const flush = vi.fn(async () => undefined);
    const runtime = { env: {}, createLogger: () => ({ info, warn: vi.fn(), error: vi.fn(), flush }), withDb, waitUntil: vi.fn() };
    for (const job of ['hourly', 'daily', 'weekly'] as const) {
      await expect(
        runScheduled({ runtime: runtime as never, client: {} as never, job, now: new Date('2026-12-15T10:00:00Z') }),
      ).resolves.toBeUndefined();
    }
    expect(info).toHaveBeenCalledTimes(3);
    expect(info.mock.calls[0][0]).toContain('No ad account is chosen, or none is switched on');
    expect(withDb).not.toHaveBeenCalled();
  });
});

/** The classifier's key reaches the sweep. */
describe('sweep and the classifier key', () => {
  async function keyOfSweep(env: Record<string, string>) {
    vi.resetModules();
    // An empty folder, so that a `company/` of this clone does not answer for the settings.
    vi.stubEnv('MADISON_COMPANY_DIR', mkdtempSync(join(tmpdir(), 'madison-company-')));
    vi.stubEnv('MADISON_COMPANY_CONFIG', JSON.stringify({ workspace: { id: 'acme' }, accounts: [] }));
    const runSweep = vi.fn(async () => ({ sweepId: 's1', status: 'completed', counts: null }));
    vi.doMock('./run-sweep', () => ({ runSweep }));
    const { sweep } = await import('./run-scheduled');
    const info = vi.fn();
    const logger = { info, warn: vi.fn(), error: vi.fn(), flush: vi.fn(async () => undefined) };
    const runtime = { env, createLogger: () => logger, withDb: (run: (db: unknown) => unknown) => run({}), waitUntil: vi.fn() };
    const config = { customerId: '1', platform: 'google', workspaceId: 'acme' };
    try {
      await sweep({
        runtime: runtime as never,
        client: {} as never,
        kind: 'weekly',
        trigger: 'cron',
        now: new Date(),
        accounts: [config as never],
      });
    } finally {
      vi.doUnmock('./run-sweep');
    }
    const [[call]] = runSweep.mock.calls as unknown as [[{ classifier: { apiKey: string | undefined } }]];
    return call.classifier.apiKey;
  }

  it('reads CLASSIFIER_API_KEY', async () => {
    expect(await keyOfSweep({ CLASSIFIER_API_KEY: 'new' })).toBe('new');
  });

  it('passes no key without one', async () => {
    expect(await keyOfSweep({})).toBeUndefined();
    expect(await keyOfSweep({ CLASSIFIER_API_KEY: '' })).toBeUndefined();
  });
});

describe('sweep with an end of its time', () => {
  it('gives the end to each run, and to each call of its Zernio client', async () => {
    vi.resetModules();
    const runSweep = vi.fn(async ({ client }: { client: { get: (path: string, query: object, schema: unknown) => Promise<unknown> } }) => {
      await client.get('/api/v1/x', {}, 'schema');
      return { sweepId: 's1', status: 'ok', counts: null };
    });
    vi.doMock('./run-sweep', () => ({ runSweep }));
    const { sweep } = await import('./run-scheduled');
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), flush: vi.fn(async () => undefined) };
    const request = vi.fn(async () => ({}));
    const { signal: stop } = new AbortController();
    const slowReadsEnd = new Date('2026-12-21T06:10:00Z');
    try {
      await sweep({
        runtime: { env: {}, createLogger: () => logger, withDb: (run: (db: unknown) => unknown) => run('db'), waitUntil: vi.fn() } as never,
        client: { request } as never,
        kind: 'daily',
        trigger: 'cron',
        now: new Date('2026-12-21T06:00:00Z'),
        accounts: [{ customerId: '1', platform: 'google', workspaceId: 'acme' } as never],
        stop,
        slowReadsEnd,
      });
    } finally {
      vi.doUnmock('./run-sweep');
    }
    expect(runSweep).toHaveBeenCalledWith(expect.objectContaining({ stop, slowReadsEnd }));
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ path: '/api/v1/x', stop }));
  });
});

/** The cloud hands a sweep's jobs to a Workflow (cloud/jobs.ts) in place of madison-agentd. */
describe('sweep with a job hand-off', () => {
  async function jobsOfSweep(settings: Record<string, string>) {
    vi.resetModules();
    vi.stubEnv('MADISON_COMPANY_DIR', mkdtempSync(join(tmpdir(), 'madison-company-')));
    vi.stubEnv('MADISON_COMPANY_CONFIG', JSON.stringify({ workspace: { id: 'acme' }, accounts: [] }));
    const request = { kind: 'hourly-triage', params: {}, sweepId: 's1', reason: 'opened', candidates: [] };
    const runSweep = vi.fn(async ({ requestJob }: { requestJob?: (request: unknown) => Promise<void> }) => {
      await requestJob?.(request);
      return { sweepId: 's1', status: 'ok', counts: null };
    });
    const fetchAgent = vi.fn();
    vi.doMock('./run-sweep', () => ({ runSweep }));
    vi.stubGlobal('fetch', fetchAgent);
    const { sweep } = await import('./run-scheduled');
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), flush: vi.fn(async () => undefined) };
    const runtime = { env: settings, createLogger: () => logger, withDb: (run: (db: unknown) => unknown) => run('db'), waitUntil: vi.fn() };
    const config = { customerId: '1', platform: 'google', workspaceId: 'acme' };
    const handOff = vi.fn(async () => undefined);
    const now = new Date('2026-12-21T06:08:00Z');
    try {
      await sweep({
        runtime: runtime as never,
        client: {} as never,
        kind: 'hourly',
        trigger: 'cron',
        now,
        accounts: [config as never],
        handOff,
      });
    } finally {
      vi.doUnmock('./run-sweep');
      vi.unstubAllGlobals();
    }
    return { handOff, fetchAgent, request, config, now, logger };
  }

  it('gives each job to the hand-off and never asks madison-agentd', async () => {
    const { handOff, fetchAgent, request, config, now, logger } = await jobsOfSweep({
      MADISON_SHADOW: 'off',
      MADISON_AGENT_URL: 'http://agent.invalid',
      MADISON_AGENT_TOKEN: 'x'.repeat(40),
    });
    expect(handOff).toHaveBeenCalledWith({ db: 'db', request, config, now, logger });
    expect(fetchAgent).not.toHaveBeenCalled();
  });

  it('hands nothing on in shadow mode', async () => {
    const { handOff, fetchAgent } = await jobsOfSweep({});
    expect(handOff).not.toHaveBeenCalled();
    expect(fetchAgent).not.toHaveBeenCalled();
  });
});

/** Self-hosted: what a sweep asks madison-agentd for, by the state of its model. */
describe('sweep and the model of a self-hosted Madison', () => {
  async function asked(state: string) {
    vi.resetModules();
    vi.stubEnv('MADISON_COMPANY_DIR', mkdtempSync(join(tmpdir(), 'madison-company-')));
    vi.stubEnv('MADISON_COMPANY_CONFIG', JSON.stringify({ workspace: { id: 'acme' }, accounts: [] }));
    const reasons = ['opened', 'moved', 'stale', 'scheduled'];
    const runSweep = vi.fn(async ({ requestJob }: { requestJob?: (request: unknown) => Promise<void> }) => {
      for (const reason of reasons)
        await requestJob?.({
          kind: reason === 'scheduled' ? 'daily-review' : 'hourly-triage',
          params: {},
          sweepId: 's1',
          reason,
          candidates: [],
        });
      return { sweepId: 's1', status: 'ok', counts: null };
    });
    const requestAgentJob = vi.fn(async (_input: { request: { reason: string } }) => undefined);
    const readModelState = vi.fn(async () => state);
    vi.doMock('./run-sweep', () => ({ runSweep }));
    vi.doMock('./request-agent-job', async (original) => ({ ...(await original<object>()), requestAgentJob }));
    vi.doMock('@madison/core/madison/setup/model-state', () => ({ readModelState }));
    const { sweep } = await import('./run-scheduled');
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), flush: vi.fn(async () => undefined) };
    const env = { MADISON_SHADOW: 'off', MADISON_AGENT_URL: 'http://agent.invalid', MADISON_AGENT_TOKEN: 'x'.repeat(40) };
    try {
      await sweep({
        runtime: { env, createLogger: () => logger, withDb: (run: (db: unknown) => unknown) => run('db'), waitUntil: vi.fn() } as never,
        client: {} as never,
        kind: 'hourly',
        trigger: 'cron',
        now: new Date('2026-12-21T06:08:00Z'),
        accounts: ['1', '2'].map((customerId) => ({ customerId, platform: 'google', workspaceId: 'acme' }) as never),
      });
    } finally {
      for (const path of ['./run-sweep', './request-agent-job', '@madison/core/madison/setup/model-state']) vi.doUnmock(path);
    }
    const said = (level: 'info' | 'warn', words: RegExp) => logger[level].mock.calls.filter(([line]) => words.test(String(line))).length;
    return {
      reasons: requestAgentJob.mock.calls.map(([{ request }]) => request.reason),
      reads: readModelState.mock.calls.length,
      quiet: said('info', /no model yet/),
      warned: said('warn', /needs its login/),
    };
  }

  it('asks for no job without a model, for all accounts with one read and one line, and warns of nothing', async () => {
    expect(await asked('none')).toEqual({ reasons: [], reads: 1, quiet: 1, warned: 0 });
  });

  it('holds back only what a later sweep asks again when the login is lost, and nothing when the state is not known', async () => {
    const all = ['opened', 'moved', 'stale', 'scheduled'];
    const kept = ['opened', 'scheduled'];
    expect(await asked('lost')).toEqual({ reasons: [...kept, ...kept], reads: 1, quiet: 0, warned: 4 });
    for (const state of ['unknown', 'ready'])
      expect(await asked(state)).toEqual({ reasons: [...all, ...all], reads: 1, quiet: 0, warned: 0 });
  });
});
