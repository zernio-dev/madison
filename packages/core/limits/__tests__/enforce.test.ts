import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryCounterStore, type UsageEvent } from '../counters';
import { canSignUp, type Verdict, type WorkspaceLimitsOptions, WorkspaceLimits, type WorkspaceStatus } from '../enforce';
import { infraCostUsd } from '../cost';
import { type Caps, readCaps } from '../policy';
import { SERVICE_STOPPED_MESSAGE, stoppedByDeploy } from '../service-stop';

const WS = 'acme';
// 14:20 UTC on a Monday in December.
const NOW = new Date('2026-12-21T14:20:00.000Z');

let store: MemoryCounterStore;
let clock: Date;

function limits({
  caps,
  ...options
}: Partial<Omit<WorkspaceLimitsOptions, 'caps'>> & { caps?: Partial<Caps>; status?: WorkspaceStatus } = {}) {
  return new WorkspaceLimits({
    workspaceId: WS,
    store,
    status: 'active',
    now: () => clock,
    ...options,
    caps: { ...readCaps({}), ...caps },
  });
}

const refused = (verdict: Verdict) => (verdict.ok ? null : verdict);

beforeEach(() => {
  store = new MemoryCounterStore();
  clock = NOW;
});

async function fill(metric: Parameters<MemoryCounterStore['add']>[1], amount: number, at = NOW) {
  await store.add(WS, metric, amount, at);
}

describe('chat turns', () => {
  it('60 per hour: the 60th starts, the 61st is refused until the next hour', async () => {
    const workspace = limits();
    await fill('turns', 59);
    expect(await workspace.startTurn()).toEqual({ ok: true });
    const over = refused(await workspace.startTurn());
    expect(over).toMatchObject({ reason: 'turnsPerHour', queue: false, retryAt: new Date('2026-12-21T15:00:00.000Z') });
    expect(over?.message).toBe('This workspace reached its limit of 60 messages an hour. It starts again at 2026-12-21 15:00 UTC.');
    // The refused turn is not counted.
    expect(await store.get(WS, 'turns', 'hour', NOW)).toBe(60);
    clock = new Date('2026-12-21T15:00:00.000Z');
    expect((await workspace.startTurn()).ok).toBe(true);
  });

  it('300 per day: at 300 the next is refused until 00:00 UTC, and the message names that moment', async () => {
    // 299 turns spread over earlier hours of the day.
    for (let hour = 0; hour < 10; hour++) await fill('turns', hour < 9 ? 30 : 29, new Date(Date.UTC(2026, 11, 21, hour)));
    const workspace = limits();
    expect((await workspace.startTurn()).ok).toBe(true);
    const over = refused(await workspace.startTurn());
    expect(over).toMatchObject({ reason: 'turnsPerDay', retryAt: new Date('2026-12-22T00:00:00.000Z') });
    expect(over?.message).toBe('This workspace reached its limit of 300 messages a day. It starts again at 2026-12-22 00:00 UTC.');
  });

  it('a raised cap for the workspace counts', async () => {
    await fill('turns', 60);
    expect((await limits().canStartTurn()).ok).toBe(false);
    expect((await limits({ caps: { turnsPerHour: 61 } }).canStartTurn()).ok).toBe(true);
  });

  it('a suspended or deleting workspace starts no turn, job, sweep, email or model call', async () => {
    for (const status of ['suspended', 'deleting'] as const) {
      const workspace = limits({ status });
      for (const verdict of [
        await workspace.startTurn(),
        await workspace.startJob(),
        await workspace.startSweep(),
        await workspace.sendEmail(),
        await workspace.fetchWeb(),
        await workspace.canCallModel(),
        await workspace.canWakeSandbox(0),
      ])
        expect(refused(verdict)?.reason).toBe('suspended');
    }
    expect(await store.get(WS, 'turns', 'day', NOW)).toBe(0);
  });
});

describe('the monthly infra spend ($2)', () => {
  it('under 80%: ok, no warning', async () => {
    await fill('infraUsd', 1.59);
    const workspace = limits();
    expect((await workspace.spend()).state).toBe('ok');
    expect(await workspace.takeSpendWarning()).toBe(false);
  });

  it('at 80%: banner state, and the warning email once a month', async () => {
    await fill('infraUsd', 1.6);
    const workspace = limits();
    expect(await workspace.spend()).toEqual({ usd: 1.6, capUsd: 2, state: 'warning', resetsAt: new Date('2027-01-01T00:00:00.000Z') });
    expect(await workspace.takeSpendWarning()).toBe(true);
    expect(await workspace.takeSpendWarning()).toBe(false);
    // Chat and jobs still run.
    expect((await workspace.startTurn()).ok).toBe(true);
    expect((await workspace.startJob()).ok).toBe(true);
    // A new month warns again.
    clock = new Date('2027-01-05T10:00:00.000Z');
    await store.add(WS, 'infraUsd', 1.7, clock);
    expect(await workspace.takeSpendWarning()).toBe(true);
  });

  it('just under 100%: chat and jobs run; at 100%: they pause until next month, and sweeps and email stay', async () => {
    await fill('infraUsd', 1.999);
    const workspace = limits();
    expect((await workspace.canStartTurn()).ok).toBe(true);
    await fill('infraUsd', 0.001);
    const turn = refused(await workspace.startTurn());
    expect(turn).toMatchObject({ reason: 'infraUsdPerMonth', retryAt: new Date('2027-01-01T00:00:00.000Z'), queue: false });
    expect(turn?.message).toBe(
      'This workspace reached its limit of $2 of use a month. Chat and jobs are paused until 2027-01-01 00:00 UTC; the brain and data stay readable.',
    );
    expect(refused(await workspace.startJob())?.reason).toBe('infraUsdPerMonth');
    expect(refused(await workspace.canWakeSandbox(0))?.reason).toBe('infraUsdPerMonth');
    expect((await workspace.startSweep()).ok).toBe(true);
    expect((await workspace.sendEmail()).ok).toBe(true);
    expect(await workspace.takeSpendWarning()).toBe(true);
  });

  it('sandbox use is priced and counted toward it', async () => {
    const workspace = limits();
    await workspace.recordUsage({ sandboxSeconds: 3600, cpuSeconds: 225 });
    expect(await store.get(WS, 'sandboxSeconds', 'day', NOW)).toBe(3600);
    expect(await store.get(WS, 'cpuSeconds', 'month', NOW)).toBe(225);
    expect((await workspace.spend()).usd).toBeCloseTo(infraCostUsd({ sandboxSeconds: 3600, cpuSeconds: 225 }), 10);
  });
});

describe('sandbox time', () => {
  it('2 hours awake per day: one second left still wakes; none left refuses until 00:00', async () => {
    const workspace = limits();
    await fill('sandboxSeconds', 7199);
    expect((await workspace.canWakeSandbox(0)).ok).toBe(true);
    expect((await workspace.canStartTurn()).ok).toBe(true);
    await fill('sandboxSeconds', 1);
    const wake = refused(await workspace.canWakeSandbox(0));
    expect(wake).toMatchObject({ reason: 'sandboxHoursPerDay', retryAt: new Date('2026-12-22T00:00:00.000Z') });
    expect(wake?.message).toBe('This workspace reached its limit of 2 hours of agent time a day. It starts again at 2026-12-22 00:00 UTC.');
    expect(refused(await workspace.canStartTurn())?.reason).toBe('sandboxHoursPerDay');
    // A job waits in its queue instead.
    expect(refused(await workspace.canStartJob())).toMatchObject({ reason: 'sandboxHoursPerDay', queue: true });
  });

  it('4 sandboxes per workspace: beside three a fourth wakes, beside four no fifth does', async () => {
    const workspace = limits();
    expect(workspace.places).toBe(4);
    expect((await workspace.canWakeSandbox(0)).ok).toBe(true);
    expect((await workspace.canWakeSandbox(3)).ok).toBe(true);
    const fifth = refused(await workspace.canWakeSandbox(4));
    expect(fifth).toMatchObject({ reason: 'sandboxes', retryAt: null });
    expect(fifth?.message).toBe('This workspace can run 4 chats and jobs at a time. Try again when one of them ends.');
    const of = async (sandboxes: number) => refused(await limits({ caps: { ...readCaps({}), sandboxes } }).canWakeSandbox(1))?.message;
    expect(await of(1)).toBe('This workspace can run 1 chat or job at a time. Try again when it ends.');
    expect(await of(0)).toBe('This workspace has a limit of 0 chats and jobs at a time.');
  });

  it('what the runs that go now can still use counts for the room in the spend of the month', async () => {
    const workspace = limits();
    const hour = { sandboxSeconds: 3600, cpuSeconds: 900 };
    expect(await workspace.roomInSpend(hour)).toBe(true);
    // Nearly 2 dollars.
    while ((await workspace.spend()).usd + infraCostUsd(hour) < 2) await workspace.recordUsage(hour);
    expect((await workspace.spend()).state).not.toBe('paused');
    expect(await workspace.roomInSpend(hour)).toBe(false);
    expect(await workspace.roomInSpend({})).toBe(true);
  });

  it('a turn stops at 10 minutes, a job at 15, or sooner when the day runs out of sandbox time', async () => {
    const workspace = limits();
    expect(await workspace.turnDeadline(NOW)).toEqual({ at: new Date(NOW.getTime() + 10 * 60_000), reason: 'turnMinutes' });
    expect(await workspace.jobDeadline(NOW)).toEqual({ at: new Date(NOW.getTime() + 15 * 60_000), reason: 'jobMinutes' });
    // 10 minutes of sandbox time left exactly: the turn's own limit is not later, so it stays the reason.
    await fill('sandboxSeconds', 7200 - 600);
    expect((await workspace.turnDeadline(NOW)).reason).toBe('turnMinutes');
    // 9 minutes left: the day ends first.
    await fill('sandboxSeconds', 60);
    expect(await workspace.turnDeadline(NOW)).toEqual({ at: new Date(NOW.getTime() + 9 * 60_000), reason: 'sandboxHoursPerDay' });
    expect(workspace.stopMessage('turnMinutes')).toBe('This answer was stopped after 10 minutes. Ask for less in one message.');
    expect(workspace.stopMessage('jobMinutes')).toBe('This job was stopped after 15 minutes.');
    expect(workspace.stopMessage('sandboxHoursPerDay')).toBe(
      'Stopped: this workspace reached its limit of 2 hours of agent time a day. It starts again at 2026-12-22 00:00 UTC.',
    );
  });
});

describe('jobs and sweeps', () => {
  it('20 job runs per day: the 20th starts, the 21st waits in its queue until the next day', async () => {
    const workspace = limits();
    await fill('jobs', 19);
    expect((await workspace.startJob()).ok).toBe(true);
    expect(refused(await workspace.startJob())).toMatchObject({
      reason: 'jobRunsPerDay',
      queue: true,
      retryAt: new Date('2026-12-22T00:00:00.000Z'),
    });
  });

  it('1 sweep per hour: the first runs, the second waits for the next hour', async () => {
    const workspace = limits();
    expect((await workspace.startSweep()).ok).toBe(true);
    expect(refused(await workspace.startSweep())).toMatchObject({
      reason: 'sweepsPerHour',
      queue: true,
      retryAt: new Date('2026-12-21T15:00:00.000Z'),
    });
  });

  it('with the kill switch on, a job waits in its queue and chat keeps working', async () => {
    const workspace = limits({ killSwitchOn: async () => true });
    expect(refused(await workspace.startJob())).toMatchObject({ reason: 'killSwitch', queue: true });
    expect(await store.get(WS, 'jobs', 'day', NOW)).toBe(0);
    expect((await workspace.startTurn()).ok).toBe(true);
  });
});

describe('email', () => {
  it('20 per day: the 20th goes and costs, the 21st is dropped with a message', async () => {
    const workspace = limits();
    await fill('emails', 19);
    expect((await workspace.sendEmail()).ok).toBe(true);
    expect(await store.get(WS, 'infraUsd', 'month', NOW)).toBeCloseTo(0.00035, 10);
    expect(refused(await workspace.sendEmail())).toMatchObject({ reason: 'emailsPerDay', queue: false });
    expect(await store.get(WS, 'emails', 'day', NOW)).toBe(20);
  });
});

describe('web fetches', () => {
  it('200 per day: each one counted, the 201st refused until the next day', async () => {
    const workspace = limits();
    await fill('webFetches', 199);
    expect((await workspace.fetchWeb()).ok).toBe(true);
    expect(await store.get(WS, 'webFetches', 'day', NOW)).toBe(200);
    expect(refused(await workspace.fetchWeb())).toMatchObject({ reason: 'webFetchesPerDay', queue: false });
    expect(await store.get(WS, 'webFetches', 'day', NOW)).toBe(200);
    expect((await limits({ now: () => new Date('2026-12-22T00:00:01.000Z') }).fetchWeb()).ok).toBe(true);
  });
});

describe('a limit of 0, which staff can set', () => {
  it('names no moment: nothing starts again tomorrow', async () => {
    const message = async (cap: keyof Caps, ask: (workspace: WorkspaceLimits) => Promise<Verdict>) =>
      refused(await ask(limits({ caps: { [cap]: 0 } })))?.message;
    expect(await message('turnsPerDay', (workspace) => workspace.startTurn())).toBe('This workspace has a limit of 0 messages a day.');
    expect(await message('turnsPerHour', (workspace) => workspace.startTurn())).toBe('This workspace has a limit of 0 messages an hour.');
    expect(await message('sandboxHoursPerDay', (workspace) => workspace.startTurn())).toBe(
      'This workspace has a limit of 0 hours of agent time a day.',
    );
    expect(await message('jobRunsPerDay', (workspace) => workspace.startJob())).toBe('This workspace has a limit of 0 jobs a day.');
    expect(await message('modelTokensPerDay', (workspace) => workspace.canCallModel())).toBe(
      'This workspace has a limit of 0 of AI use a day. Your key is fine.',
    );
    expect(await message('infraUsdPerMonth', (workspace) => workspace.startTurn())).toBe(
      'This workspace has a limit of $0 of use a month. Chat and jobs are paused; the brain and data stay readable.',
    );
  });
});

describe('model tokens', () => {
  it('2M per day: one token under still calls; at 2M the call is refused until the next day', async () => {
    const workspace = limits();
    await workspace.recordTokens(1_999_999);
    expect((await workspace.canCallModel()).ok).toBe(true);
    await workspace.recordTokens(1);
    expect(refused(await workspace.canCallModel())).toMatchObject({
      reason: 'modelTokensPerDay',
      message:
        'This workspace reached the most AI use that Madison allows in a day. It starts again at 2026-12-22 00:00 UTC. Your key is fine.',
    });
  });

  it('a reservation taken back counts in the windows of its own time, not today', async () => {
    const workspace = limits();
    await workspace.recordTokens(2_000_000);
    expect((await workspace.canCallModel()).ok).toBe(false);
    await workspace.releaseTokens(1_500_000, NOW);
    expect((await workspace.canCallModel()).ok).toBe(true);
    await workspace.releaseTokens(-5, NOW);
    await workspace.releaseTokens(Number.NaN, NOW);
    const yesterday = new Date(NOW.getTime() - 86_400_000);
    await workspace.releaseTokens(500_000, yesterday);
    expect(await store.get(WS, 'tokens', 'day', NOW)).toBe(500_000);
  });

  it("the workspace's own higher value counts", async () => {
    await fill('tokens', 2_000_000);
    expect((await limits({ caps: { modelTokensPerDay: 3_000_000 } }).canCallModel()).ok).toBe(true);
  });
});

describe('sign-ups', () => {
  const caps = readCaps({});

  it('200 per day: the 200th signs up, the 201st joins the waitlist', () => {
    expect(canSignUp({ caps, signUpsToday: 199, killSwitchOn: false, now: NOW })).toEqual({ ok: true });
    expect(canSignUp({ caps, signUpsToday: 200, killSwitchOn: false, now: NOW })).toMatchObject({
      ok: false,
      reason: 'signUpsPerDay',
      retryAt: new Date('2026-12-22T00:00:00.000Z'),
    });
  });

  it('a cap of 0 closes sign-ups: the first new person joins the waitlist, with no day to try again', () => {
    const closed = readCaps({ MADISON_CAP_SIGNUPS_PER_DAY: '0' });
    expect(closed.signUpsPerDay).toBe(0);
    expect(canSignUp({ caps: closed, signUpsToday: 0, killSwitchOn: false, now: NOW })).toEqual({
      ok: false,
      reason: 'signUpsPerDay',
      message: 'Sign-ups are closed for now. Join the waitlist.',
      retryAt: null,
      queue: false,
    });
  });

  it('pause while the kill switch is on', () => {
    expect(canSignUp({ caps, signUpsToday: 0, killSwitchOn: true, now: NOW })).toMatchObject({ ok: false, reason: 'killSwitch' });
  });
});

describe('the mirrors', () => {
  it('get every amount; a failing mirror does not stop the count', async () => {
    const seen: UsageEvent[] = [];
    const errors: unknown[] = [];
    const workspace = limits({
      sinks: [{ record: (event) => void seen.push(event) }, { record: () => Promise.reject(new Error('down')) }],
      onSinkError: (error) => errors.push(error),
    });
    expect((await workspace.startTurn()).ok).toBe(true);
    await workspace.recordTokens(0);
    expect(seen).toEqual([{ workspaceId: WS, metric: 'turns', amount: 1, at: NOW }]);
    expect(errors).toHaveLength(1);
    expect(await store.get(WS, 'turns', 'hour', NOW)).toBe(1);
  });
});

describe('inputs that are not numbers', () => {
  it('refuse a wake with an unknown count', async () => {
    const workspace = limits();
    expect(refused(await workspace.canWakeSandbox(Number.NaN))?.reason).toBe('sandboxes');
    expect(refused(await workspace.canWakeSandbox(-1))?.reason).toBe('sandboxes');
  });
});

describe('a stop of the whole service', () => {
  it('starts nothing in an active workspace, and says so in plain words', async () => {
    const workspace = limits({ status: 'stopped' });
    for (const verdict of [
      await workspace.startTurn(),
      await workspace.startJob(),
      await workspace.canStartJob(),
      await workspace.startSweep(),
      await workspace.canWakeSandbox(0),
      await workspace.canCallModel(),
      workspace.active(),
    ])
      expect(refused(verdict)).toMatchObject({ reason: 'suspended', queue: false, message: SERVICE_STOPPED_MESSAGE });
    expect(await store.get(WS, 'turns', 'hour', NOW)).toBe(0);
  });

  it('of the deploy: only an empty value, 0, false or off is no stop', () => {
    expect([undefined, '', ' ', '0', 'false', 'OFF'].map(stoppedByDeploy)).toEqual([false, false, false, false, false, false]);
    expect(['1', 'true', 'on', 'yes', 'flase'].map(stoppedByDeploy)).toEqual([true, true, true, true, true]);
  });
});
