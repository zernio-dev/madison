import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LimitAnswer } from '@madison/core/limits/workspace-rpc';
import { runInWorkspaceContext } from '@madison/core/madison/workspace-context-store';

const h = vi.hoisted(() => ({
  withMadisonWorkspace: vi.fn(),
  madisonWorkspace: vi.fn(),
  sourcesClient: vi.fn(),
  dispatchSweeps: vi.fn(),
  applyAgentJobOutcome: vi.fn(),
  prepareJobPrompt: vi.fn(),
  readJobInput: vi.fn(),
  getStaffDb: vi.fn(),
  hourlyKillSwitch: vi.fn(),
  runCloudRoutines: vi.fn(),
  purgeDeleted: vi.fn(),
  removeOldUploads: vi.fn(),
  readAdChangeEnds: vi.fn(),
  queueFirstDaily: vi.fn(),
}));
vi.mock('@madison/core/madison/services/sweep-queue', async (original) => ({
  ...(await original<object>()),
  queueFirstDaily: h.queueFirstDaily,
}));
vi.mock('@madison/core/madison/workspaces', () => ({ withMadisonWorkspace: h.withMadisonWorkspace, madisonWorkspace: h.madisonWorkspace }));
vi.mock('../run-scheduled', () => ({ sourcesClient: h.sourcesClient }));
vi.mock('./dispatch', () => ({ dispatchSweeps: h.dispatchSweeps }));
vi.mock('@madison/core/madison/services/apply-agent-job-result', () => ({ applyAgentJobOutcome: h.applyAgentJobOutcome }));
vi.mock('./job-prompt', () => ({ prepareJobPrompt: h.prepareJobPrompt, readJobInput: h.readJobInput }));
vi.mock('./routines', () => ({ runCloudRoutines: h.runCloudRoutines }));
vi.mock('./purge-deleted', async (original) => ({ ...(await original<object>()), purgeDeleted: h.purgeDeleted }));
vi.mock('./old-uploads', async (original) => ({ ...(await original<object>()), removeOldUploads: h.removeOldUploads }));
vi.mock('./ad-change-ends', () => ({ readAdChangeEnds: h.readAdChangeEnds }));
vi.mock('./kill-switch', () => ({ hourlyKillSwitch: h.hourlyKillSwitch }));
vi.mock('@madison/core/limits/pg', () => ({
  getStaffDb: h.getStaffDb,
  PgSpendLedger: class {
    constructor(readonly db: unknown) {}
  },
  PgAuditLog: class {
    constructor(readonly db: unknown) {}
  },
}));

const {
  brainFileReader,
  cloudJobPorts,
  cloudSweepDeps,
  durableObjectLimiter,
  inWorkspaceContext,
  limitAnswerOf,
  resolveInContext,
  runCron,
  ROUTINES_CRON,
  runHourly,
  runRoutineCron,
  settingsOf,
} = await import('./entry');

const CLOUD = { MADISON_MODE: 'cloud', ZERNIO_URL: 'https://zernio.test' };
// A made-up key of the right shape: 64 hex characters.
const SECRET = 'ab'.repeat(32);
const OLDER = 'cd'.repeat(32);
const context = (workspaceId: string, zernioKey: string | null = 'zk') => ({ workspaceId, company: {} as never, zernioKey });
const allowed = async (): Promise<LimitAnswer> => ({ allowed: true });
/** A bucket with the brain files `files` of the workspace acme, by key. */
const bucket = (files: Record<string, string> = {}) => ({
  get: vi.fn(async (key: string) =>
    key in files
      ? {
          size: files[key]!.length,
          body: new Blob([files[key]!]).stream(),
          arrayBuffer: async () => new TextEncoder().encode(files[key]).buffer,
        }
      : null,
  ),
  head: vi.fn(),
  put: vi.fn(),
  delete: vi.fn(),
  list: vi.fn(),
});
const purgeChat = vi.fn(async () => ({ ok: true as const }));
const runJob = vi.fn(async () => ({ status: 'done' as const, result: {} }));
const bindings = (startSweep = vi.fn(allowed), check = vi.fn(allowed)) => ({
  HYPERDRIVE: { connectionString: 'postgres://h' },
  SWEEPS: { sendBatch: vi.fn() },
  WORKSPACE: {
    getByName: vi.fn(() => ({
      startSweep,
      check,
      runJob,
      brainRun: vi.fn(),
      chatRuntime: vi.fn(async () => ({ runtime: null, newChats: 'claude' as const })),
      sendMessage: vi.fn(),
      adChangeResults: vi.fn(),
      purgeChat,
      savedHomes: vi.fn(),
      deleteOldHomes: vi.fn(),
    })),
  },
  JOBS: { create: vi.fn(async () => ({})), get: vi.fn(async () => ({ status: async () => ({ status: 'running' }) })) },
  BRAIN: bucket() as never,
  ...CLOUD,
  MADISON_SECRET_KEY: SECRET,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('the scheduler Worker entry', () => {
  it('needs MADISON_MODE=cloud, and passes only its vars on as settings', () => {
    expect(settingsOf(bindings())).toEqual(CLOUD);
    expect(() => settingsOf({ ...bindings(), MADISON_MODE: undefined })).toThrow('MADISON_MODE=cloud');
    expect(() => settingsOf({ ...bindings(), MADISON_MODE: 'self-hosted' })).toThrow('MADISON_MODE=cloud');
  });

  it("reads the Durable Object's answer: allowed, a time to wait for, or none, and refuses another shape", () => {
    const at = new Date('2026-12-21T15:00:00Z');
    expect(limitAnswerOf({ allowed: true })).toEqual({ allowed: true });
    expect(limitAnswerOf({ allowed: false, reason: 'Limit reached', retryAt: at })).toEqual({
      allowed: false,
      reason: 'Limit reached',
      retryAt: at,
    });
    // A time as text (an answer serialised on the way) is read; a time that is not one is left out: the message is dropped.
    expect(limitAnswerOf({ allowed: false, reason: 'r', retryAt: at.toISOString() })).toEqual({ allowed: false, reason: 'r', retryAt: at });
    expect(limitAnswerOf({ allowed: false, reason: 'Paused' })).toEqual({ allowed: false, reason: 'Paused' });
    expect(limitAnswerOf({ allowed: false, reason: 'r', retryAt: 'not a date' })).toEqual({ allowed: false, reason: 'r' });
    expect(limitAnswerOf({ allowed: false, reason: 'r', retryAt: 5 })).toEqual({ allowed: false, reason: 'r' });
    // Another shape (the old verdict, nothing, a truthy word): it throws, so the consumer retries and runs no sweep.
    for (const odd of [{ ok: true }, undefined, null, 'yes', { allowed: 'true' }, { allowed: false }])
      expect(() => limitAnswerOf(odd)).toThrow('another shape');
  });

  it("asks the workspace's own Durable Object to count the hour's sweep and to check a job", async () => {
    const startSweep = vi.fn(allowed);
    const check = vi.fn(async (): Promise<LimitAnswer> => ({ allowed: false, reason: 'Paused' }));
    const b = bindings(startSweep, check);
    const limiter = durableObjectLimiter(b);
    const hour = new Date('2026-12-21T14:00:00Z');
    expect(await limiter.startSweep({ workspaceId: 'acme', hour })).toEqual({ allowed: true });
    expect(b.WORKSPACE.getByName).toHaveBeenCalledWith('acme');
    expect(startSweep).toHaveBeenCalledWith({ workspaceId: 'acme', hour });
    const now = new Date('2026-12-21T14:05:00Z');
    expect(await limiter.check({ workspaceId: 'acme', action: 'job', now })).toEqual({ allowed: false, reason: 'Paused' });
    expect(check).toHaveBeenCalledWith({ workspaceId: 'acme', action: 'job', now });
    // An object without the RPC, or an answer of another shape: the call throws, so the consumer retries and no sweep runs.
    const missing = durableObjectLimiter({ WORKSPACE: { getByName: () => ({}) as never } });
    await expect(missing.startSweep({ workspaceId: 'acme', hour })).rejects.toThrow();
    startSweep.mockResolvedValueOnce({ ok: true } as never);
    await expect(limiter.startSweep({ workspaceId: 'acme', hour })).rejects.toThrow('another shape');
  });

  it("runs the work in the workspace's context, read in one short transaction of that workspace", async () => {
    h.withMadisonWorkspace.mockImplementation(async (id: string, run: () => Promise<unknown>) => runInWorkspaceContext(context(id), run));
    const { workspaceContext } = await import('@madison/core/madison/workspace-context');
    const keys = { MADISON_SECRET_KEY: SECRET, MADISON_SECRET_KEY_V1: OLDER };
    const seen = await inWorkspaceContext(CLOUD, keys)('acme', async () => workspaceContext()?.workspaceId);
    expect(seen).toBe('acme');
    // The read of the settings gets the keys that open the stored Zernio key.
    expect(h.withMadisonWorkspace).toHaveBeenCalledWith(
      'acme',
      expect.any(Function),
      { ...CLOUD, ...keys },
      { renewal: expect.any(Function) },
    );
  });

  it("runs a workspace's routines in its context, and reads that with no key that opens a Zernio key", async () => {
    const { workspaceContext } = await import('@madison/core/madison/workspace-context');
    h.withMadisonWorkspace.mockImplementation(async (workspaceId: string, run: () => Promise<unknown>) =>
      runInWorkspaceContext(context(workspaceId, null), run),
    );
    let seen: string | undefined;
    h.runCloudRoutines.mockImplementation(async ({ inWorkspace }) =>
      inWorkspace('acme', async () => {
        seen = workspaceContext()?.workspaceId;
      }),
    );
    await runRoutineCron(bindings() as never, new Date('2026-12-21T14:01:00Z'));
    expect(seen).toBe('acme');
    expect(h.withMadisonWorkspace).toHaveBeenCalledWith('acme', expect.any(Function), CLOUD, { renewal: expect.any(Function) });
  });

  it("resolves the account in the workspace's context, with a Zernio client of the workspace's key", async () => {
    const account = { workspaceId: 'acme', customerId: '111', enabled: true };
    h.madisonWorkspace.mockReturnValue({ accounts: [account] });
    h.sourcesClient.mockReturnValue({ get: vi.fn(), post: vi.fn(), request: vi.fn() });
    const warn = vi.fn();
    const resolve = resolveInContext(CLOUD, { warn });
    const schedules = { timeZone: 'UTC', hourly: '7 * * * *', daily: '20 6 * * *', weekly: null };
    const planned = { ...context('acme'), company: { schedules } as never };
    expect(await runInWorkspaceContext(planned, () => resolve({ workspaceId: 'acme', customerId: '111' }))).toEqual({
      config: account,
      client: expect.anything(),
      schedules,
    });
    expect(h.sourcesClient).toHaveBeenCalledWith({ ZERNIO_STAFF_API_KEY: 'zk', ZERNIO_URL: 'https://zernio.test' });
    // An account the workspace does not have, or no Zernio key yet: nothing to sweep.
    expect(await runInWorkspaceContext(context('acme'), () => resolve({ workspaceId: 'acme', customerId: '999' }))).toBeNull();
    expect(await runInWorkspaceContext(context('acme', null), () => resolve({ workspaceId: 'acme', customerId: '111' }))).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    // A login that ended is the same. One that gives no token now is an error: the queue brings the message again.
    const ended = { ...context('acme', null), zernioLogin: 'reconnect' as const };
    expect(await runInWorkspaceContext(ended, () => resolve({ workspaceId: 'acme', customerId: '111' }))).toBeNull();
    const waits = { ...context('acme', null), zernioLogin: 'unavailable' as const };
    await expect(runInWorkspaceContext(waits, () => resolve({ workspaceId: 'acme', customerId: '111' }))).rejects.toThrow('no token now');
    // Outside the context, or in another workspace's: an error, never another workspace's account.
    await expect(resolve({ workspaceId: 'acme', customerId: '111' })).rejects.toThrow('outside the context');
    await expect(runInWorkspaceContext(context('other'), () => resolve({ workspaceId: 'acme', customerId: '111' }))).rejects.toThrow(
      'outside the context',
    );
  });

  it("gives the consumer the workspace's database, its context and the Durable Object's caps, and no shared database", async () => {
    const waitUntil = vi.fn();
    const deps = cloudSweepDeps(bindings(), waitUntil);
    // Shadow mode off, with the Workflow's hand-off: a sweep's job request starts a Workflow, never a call to madison-agentd.
    expect(deps.runtime.env.MADISON_SHADOW).toBe('off');
    expect(deps.handOff).toEqual(expect.any(Function));
    // Nothing happens to a rule at Zernio without the secret.
    expect(deps.lateRules).toBeUndefined();
    const withLate = { ...bindings(), LATE_RULES: 'count:all', HYPERDRIVE_STAFF: { connectionString: 'postgres://staff' } };
    const { lateRules, isElsewhere } = cloudSweepDeps(withLate as never, waitUntil);
    // Without the staff login nobody can say whose an alert is.
    expect(deps.isElsewhere).toBeUndefined();
    expect(lateRules?.setting).toBe('count:all');
    // Another workspace's rows are read with the staff login alone. Without an answer it throws: that is not a no.
    const { requestStaffDatabase } = await import('@madison/core/db/request-database');
    const asStaffOnly = async () => {
      expect(requestStaffDatabase((connectionString) => connectionString as never)?.connectionString).toBe('postgres://staff');
      throw new Error('no staff database');
    };
    h.getStaffDb.mockImplementationOnce(asStaffOnly).mockImplementationOnce(asStaffOnly);
    await expect(lateRules?.anotherWorkspaceHas({ workspaceId: 'acme', customerId: '1', checks: ['a'] })).rejects.toThrow(
      'no staff database',
    );
    await expect(isElsewhere?.({ workspaceId: 'acme', customerId: '1', ruleId: 'r', check: 'a', createdAt: '' })).rejects.toThrow(
      'no staff database',
    );
    await expect(deps.runtime.withDb(async () => 1)).rejects.toThrow('database of their workspace');
    // The secret stays out of the runtime's settings.
    expect(JSON.stringify(deps.runtime.env)).not.toContain(SECRET);
    // Missing or of the wrong shape: refused at once, without the value in the message.
    expect(() => cloudSweepDeps({ ...bindings(), MADISON_SECRET_KEY: undefined }, waitUntil)).toThrow('MADISON_SECRET_KEY');
    expect(() => cloudSweepDeps({ ...bindings(), MADISON_SECRET_KEY: '"quoted-key"' }, waitUntil)).toThrow(/^(?!.*quoted-key).*$/);
    expect(() => cloudSweepDeps({ ...bindings(), MADISON_SECRET_KEY: '"quoted-key"' }, waitUntil)).toThrow('MADISON_SECRET_KEY');
    // The older keys of a rotation go to the read of the workspace too, and only there.
    h.withMadisonWorkspace.mockImplementation(async (id: string, run: () => Promise<unknown>) => runInWorkspaceContext(context(id), run));
    const notAKey: Record<string, string> = { MADISON_SECRET_KEY_X: 'not a key' };
    const rotating = cloudSweepDeps({ ...bindings(), ...notAKey, MADISON_SECRET_KEY_V1: OLDER }, waitUntil);
    await rotating.inWorkspace?.('acme', async () => undefined);
    expect(h.withMadisonWorkspace).toHaveBeenLastCalledWith(
      'acme',
      expect.any(Function),
      { ...CLOUD, MADISON_SECRET_KEY: SECRET, MADISON_SECRET_KEY_V1: OLDER },
      { renewal: expect.any(Function) },
    );
    expect(JSON.stringify(rotating.runtime.env)).not.toContain(OLDER);
    expect(typeof deps.workspaceDb('acme')).toBe('function');
    expect(deps.inWorkspace).toBeTypeOf('function');
    deps.runtime.waitUntil(Promise.resolve());
    expect(waitUntil).toHaveBeenCalled();
  });

  it('starts the first daily check of an ad account with what says if there is a model and if staff stopped Madison', async () => {
    h.queueFirstDaily.mockResolvedValue(true);
    const deps = cloudSweepDeps({ ...bindings(), MADISON_SERVICE_STOPPED: '1' }, vi.fn());
    const db = { workspace: 'acme' } as never;
    const account = { workspaceId: 'acme', customerId: '111', now: new Date('2026-12-21T14:20:00Z'), hasNumbers: async () => true };
    expect(await deps.startFirstDaily?.(db, account)).toBe(true);
    expect(h.queueFirstDaily).toHaveBeenCalledWith(db, {
      ...account,
      settings: { ...CLOUD, MADISON_SERVICE_STOPPED: '1', MADISON_SECRET_KEY: SECRET },
    });
  });

  it("dispatches the cron's hour from the workspaces' settings to the queue", async () => {
    h.dispatchSweeps.mockResolvedValue({ sent: 2, failed: 0 });
    const b = bindings();
    const now = new Date('2026-12-21T14:00:03Z');
    expect(await runCron(b, now)).toEqual({ sent: 2, failed: 0 });
    expect(() => runCron({ ...b, MADISON_SECRET_KEY: undefined }, now)).toThrow('MADISON_SECRET_KEY');
    expect(() => runCron({ ...b, MADISON_SECRET_KEY: 'short' }, now)).toThrow('MADISON_SECRET_KEY');
    // An older key of the wrong form: named in a warning, never its value; the run goes on.
    const spies = (['warn', 'log', 'error', 'info'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => undefined));
    try {
      expect(await runCron({ ...b, MADISON_SECRET_KEY_V1: 'bad-older-value' }, now)).toEqual({ sent: 2, failed: 0 });
      const printed = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
      expect(printed).toContain('MADISON_SECRET_KEY_V1');
      expect(printed).not.toContain('bad-older-value');
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(h.dispatchSweeps).toHaveBeenCalledWith(
      expect.objectContaining({ now, listIds: expect.any(Function), readPage: expect.any(Function), queue: expect.anything() }),
    );
  });

  it('each hour: the kill switch with the staff login and the install caps, then the sweeps; each also when the other one fails', async () => {
    h.dispatchSweeps.mockImplementation(async () => {
      expect(h.hourlyKillSwitch).toHaveBeenCalled();
      return { sent: 2, failed: 0 };
    });
    h.hourlyKillSwitch.mockResolvedValue({ on: false, paged: false });
    h.getStaffDb.mockResolvedValue('staff-db');
    const now = new Date('2026-12-21T14:00:03Z');
    const b = { ...bindings(), MADISON_CAP_INFRA_USD_PER_DAY_TOTAL: '250' } as never;
    expect(await runHourly(b, now)).toEqual({ sent: 2, failed: 0 });
    const args = h.hourlyKillSwitch.mock.calls.at(-1)![0] as {
      ports: () => Promise<{ ledger: { db: unknown }; audit: { db: unknown } }>;
      caps: () => { infraUsdPerDayTotal: number };
      now: Date;
    };
    expect(args.now).toBe(now);
    expect(args.caps().infraUsdPerDayTotal).toBe(250);
    const p = await args.ports();
    expect([p.ledger.db, p.audit.db]).toEqual(['staff-db', 'staff-db']);
    // No secret key: the sweeps throw, the kill switch still runs, and the sweeps' error comes at the end.
    h.hourlyKillSwitch.mockClear();
    await expect(runHourly({ ...bindings(), MADISON_SECRET_KEY: undefined }, now)).rejects.toThrow('MADISON_SECRET_KEY');
    expect(h.hourlyKillSwitch).toHaveBeenCalledTimes(1);
    // No staff login: the sweeps still go out, and the error comes after them.
    h.dispatchSweeps.mockClear();
    h.readAdChangeEnds.mockClear();
    h.hourlyKillSwitch.mockRejectedValueOnce(new Error('no staff login'));
    await expect(runHourly(b, now)).rejects.toThrow('no staff login');
    expect(h.dispatchSweeps).toHaveBeenCalledTimes(1);
    expect(h.readAdChangeEnds).toHaveBeenCalled();
    // Two parts fail: the first error is thrown, and the other one is in the log.
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.hourlyKillSwitch.mockRejectedValueOnce(new Error('no staff login'));
    h.dispatchSweeps.mockRejectedValueOnce(new Error('the queue is away'));
    await expect(runHourly(b, now)).rejects.toThrow('no staff login');
    expect(JSON.stringify(logged.mock.calls)).toContain('the queue is away');
    logged.mockRestore();
    // The results of confirmed ad changes are read each hour, and a failure of that is the run's own.
    h.readAdChangeEnds.mockClear().mockRejectedValueOnce(new Error('no results'));
    await expect(runHourly(b, now)).rejects.toThrow('no results');
    expect(h.readAdChangeEnds).toHaveBeenCalledTimes(1);
    // The 00:00 run checks the day that just ended first, then the new day.
    h.hourlyKillSwitch.mockClear();
    const midnight = new Date('2026-12-22T00:00:01Z');
    await runHourly(b, midnight);
    expect(
      h.hourlyKillSwitch.mock.calls.map(([a]) => {
        const args = a as { now: Date; dayEnded: boolean };
        return [args.now.toISOString(), args.dayEnded];
      }),
    ).toEqual([
      ['2026-12-21T23:00:01.000Z', true],
      [midnight.toISOString(), false],
    ]);
  });

  it('once a day the purge of deleted chats runs, on the objects of the workspaces', async () => {
    h.dispatchSweeps.mockResolvedValue({ sent: 0, failed: 0 });
    const b = bindings();
    await runHourly(b, new Date('2026-12-21T03:00:01Z'));
    await runHourly(b, new Date('2026-12-21T05:00:01Z'));
    expect(h.purgeDeleted).not.toHaveBeenCalled();
    const now = new Date('2026-12-21T04:00:01Z');
    h.readAdChangeEnds.mockClear();
    await runHourly(b, now);
    // The results of ad changes come last: the reads can take some minutes.
    expect(h.readAdChangeEnds.mock.invocationCallOrder[0]).toBeGreaterThan(h.purgeDeleted.mock.invocationCallOrder[0]!);
    expect(h.purgeDeleted).toHaveBeenCalledExactlyOnceWith(expect.anything(), false, Date.now, false);
    const ports = h.purgeDeleted.mock.calls[0]![0] as { purgeChat(workspaceId: string, chatId: string): Promise<unknown> };
    expect(await ports.purgeChat('acme', 'chat-1')).toEqual({ ok: true });
    expect(b.WORKSPACE.getByName).toHaveBeenCalledWith('acme');
    expect(purgeChat).toHaveBeenCalledWith('acme', 'chat-1');
    // Only the exact word lets it delete.
    for (const value of ['', 'off', 'On', 'on ', 'true', '1']) await runHourly({ ...b, PURGE_DELETED_CHATS: value }, now);
    expect(h.purgeDeleted.mock.calls.every(([, deletes]) => deletes === false)).toBe(true);
    expect(h.removeOldUploads).not.toHaveBeenCalled();
    await runHourly({ ...b, PURGE_DELETED_CHATS: 'on' }, now);
    expect(h.purgeDeleted).toHaveBeenLastCalledWith(expect.anything(), true, Date.now, false);
    await runHourly({ ...b, PURGE_DELETED_CHATS: 'on', PURGE_PAST_FAILED_CHATS: 'on' }, now);
    expect(h.purgeDeleted).toHaveBeenLastCalledWith(expect.anything(), true, Date.now, true);
    expect(h.removeOldUploads).toHaveBeenCalledTimes(2);
    expect(h.removeOldUploads).toHaveBeenLastCalledWith(expect.objectContaining({ bucket: b.BRAIN }), now);
  });

  it('the cron of the routines is one of the crons of the Worker', async () => {
    const { readFileSync } = await import('node:fs');
    const config = readFileSync(new URL('../../wrangler.jsonc', import.meta.url), 'utf8');
    const crons = JSON.parse(/"crons": (\[[^\]]*\])/.exec(config)![1]!) as string[];
    expect(crons).toEqual(['0 * * * *', ROUTINES_CRON]);
  });

  it('only the kill switch runs with the staff login: the sweeps never see it', async () => {
    const { requestStaffDatabase } = await import('@madison/core/db/request-database');
    const requestScopeHasStaff = () => requestStaffDatabase(() => 'opened') !== null;
    const seen: { sweeps?: boolean; killSwitch?: boolean } = {};
    h.dispatchSweeps.mockImplementation(async () => {
      seen.sweeps = requestScopeHasStaff();
      return { sent: 0, failed: 0 };
    });
    h.hourlyKillSwitch.mockImplementation(async () => {
      seen.killSwitch = requestScopeHasStaff();
      return null;
    });
    const { withRequestDatabase } = await import('@madison/core/db/request-database');
    const b = { ...bindings(), HYPERDRIVE_STAFF: { connectionString: 'postgres://staff' } } as never;
    await withRequestDatabase('postgres://h', () => runHourly(b, new Date('2026-12-21T14:00:00Z')));
    expect(seen).toEqual({ sweeps: false, killSwitch: true });
  });

  it('reads a brain file of the workspace as text, and a missing file or a path the brain cannot hold as none', async () => {
    const read = brainFileReader(bucket({ 'ws/acme/brain/knowledge/logs.md': 'the logs' }) as never, 'acme');
    expect(await read('knowledge/logs.md')).toBe('the logs');
    expect(await read('knowledge/other.md')).toBeNull();
    expect(await read('../other-workspace/brain/x.md')).toBeNull();
    // Of a very large file only the start is read: the prompt names the files that are there.
    const large = brainFileReader(bucket({ 'ws/acme/brain/large.md': 'x'.repeat(300 * 1024) }) as never, 'acme');
    expect(await large('large.md')).toHaveLength(256 * 1024);
  });

  it('reads the search words of the workspace of the sweep, and refuses a file that is too big', async () => {
    const { runtime } = cloudSweepDeps(
      {
        ...bindings(),
        BRAIN: bucket({ 'ws/acme/brain/knowledge/business/icp.md': 'words', 'ws/acme/brain/big.md': 'x'.repeat(256 * 1024 + 1) }),
      } as never,
      () => undefined,
    );
    expect(await runtime.readBrainFile!('acme', 'knowledge/business/icp.md')).toBe('words');
    expect(await runtime.readBrainFile!('other', 'knowledge/business/icp.md')).toBeNull();
    await expect(runtime.readBrainFile!('acme', 'big.md')).rejects.toThrow('too big');
  });

  it("runs a job's reads and writes in its workspace, without the secret keys, each with a database of its own", async () => {
    h.withMadisonWorkspace.mockImplementation(async (_id: string, run: (db: unknown) => Promise<unknown>) => run('workspace-db'));
    h.prepareJobPrompt.mockResolvedValue({ prompt: 'p', input: {} });
    h.applyAgentJobOutcome.mockResolvedValue({ applied: false, reason: 'already-applied' });
    const opened = vi.fn();
    const withDatabase = async <T>(run: () => Promise<T>): Promise<T> => (opened(), run());
    const b = bindings();
    const ports = cloudJobPorts(b, withDatabase);
    const job = { workspaceId: 'acme', customerId: '111', jobId: 'job000000000000000000001', kind: 'hourly-triage' as const, params: {} };

    expect(await ports.prepare(job)).toEqual({ prompt: 'p', input: {} });
    expect(h.prepareJobPrompt).toHaveBeenCalledWith({
      job,
      readInput: expect.any(Function),
      readFile: expect.any(Function),
      logger: expect.anything(),
    });
    // The input is read in the workspace; the prompt is built after its transaction.
    expect(h.withMadisonWorkspace).not.toHaveBeenCalled();
    h.readJobInput.mockResolvedValue({ findings: [] });
    await h.prepareJobPrompt.mock.calls[0][0].readInput();
    expect(h.readJobInput).toHaveBeenCalledWith(job);
    expect(h.withMadisonWorkspace).toHaveBeenCalledWith('acme', expect.any(Function), CLOUD);
    const agentJob = {
      id: job.jobId,
      kind: 'hourly-triage',
      params: {},
      status: 'failed' as const,
      result: null,
      error: null,
      costUsd: null,
      finishedAt: null,
    };
    await ports.store(job, agentJob);
    expect(h.applyAgentJobOutcome).toHaveBeenCalledWith({ jobId: job.jobId, agentJob, workspaceId: 'acme' });
    await ports.close(job, { status: 'not-accepted', error: 'e' }).catch(() => undefined);
    expect(opened).toHaveBeenCalledTimes(3);
    for (const call of h.withMadisonWorkspace.mock.calls) expect(JSON.stringify(call[2])).not.toContain(SECRET);

    // The workspace is deleted meanwhile: each step ends with an answer that ends the job, so the platform does not run it again.
    const { WorkspaceDeletedError } = await import('@madison/core/db/workspace-deleted');
    h.withMadisonWorkspace.mockRejectedValue(new WorkspaceDeletedError());
    h.prepareJobPrompt.mockImplementation(async ({ readInput }: { readInput: () => Promise<unknown> }) => readInput());
    expect(await ports.prepare(job)).toBeNull();
    expect(await ports.store(job, agentJob)).toEqual({ applied: false, reason: 'unknown-job' });
    expect(await ports.close(job, { status: 'failed', error: 'e' })).toBeUndefined();
    h.withMadisonWorkspace.mockRejectedValue(new Error('connection lost'));
    await expect(ports.store(job, agentJob)).rejects.toThrow('connection lost');

    await ports.runner.runJob('acme', job.jobId, 'p', { type: 'object' });
    expect(b.WORKSPACE.getByName).toHaveBeenCalledWith('acme');
    expect(runJob).toHaveBeenLastCalledWith('acme', job.jobId, 'p', { type: 'object' });
    // The second run of a job: without the model the object takes it for the first one, and gives that one's answer again.
    const model = { provider: 'gemini' as const, model: null };
    await ports.runner.runJob('acme', job.jobId, 'p', { type: 'object' }, model);
    expect(runJob).toHaveBeenLastCalledWith('acme', job.jobId, 'p', { type: 'object' }, model);
  });
});
