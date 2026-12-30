import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ recordStaffAlert: vi.fn(), workspaceCost: vi.fn(), error: vi.fn() }));
vi.mock('../pg', () => ({ recordStaffAlert: h.recordStaffAlert, workspaceCost: h.workspaceCost }));
vi.mock('../../logger', () => ({ logger: { error: h.error } }));

import { MemoryCounterStore } from '../counters';
import { pageStaff } from '../page-staff';
import { effectiveCaps, readCaps } from '../policy';
import { alertLineText, alertStage, type AlertMarks, type StaffAlert, StaffWatch, type WatchedCap } from '../staff-alert';

const NOW = new Date('2026-12-21T14:10:00.000Z');
const NOTHING_HELD = { tokens: 0, sandboxSeconds: 0 };

function setup(overrides: Record<string, number> = {}) {
  const store = new MemoryCounterStore();
  const seen = new Set<string>();
  const marks: AlertMarks = { claim: (key) => !seen.has(key) && !!seen.add(key) };
  const sent: StaffAlert[] = [];
  const failed = vi.fn();
  const watch = new StaffWatch({ store, marks, send: (alert) => void sent.push(alert), failed });
  const caps = effectiveCaps(readCaps({}), overrides);
  const look = (held = NOTHING_HELD, now = NOW) => watch.look('ws-1', caps, held, now);
  return { store, sent, failed, watch, look, said: () => sent.splice(0).map(({ stage, cap }) => `${stage} ${cap}`) };
}

describe('when staff hear of a cap', () => {
  it.each<[WatchedCap, number, number]>([
    ['modelTokensPerDay', 200_000_000, 20_000_000],
    ['sandboxHoursPerDay', 48, 4.8],
    ['turnsPerHour', 1000, 100],
    ['turnsPerDay', 10_000, 1000],
    ['jobRunsPerDay', 500, 50],
    ['webFetchesPerDay', 5000, 500],
    ['infraUsdPerMonth', 50, 5],
    ['storageMb', 1000, 500],
    ['brainFiles', 1000, 500],
  ])('%s: early, and at the cap', (cap, max, early) => {
    expect(alertStage({ cap, used: early * 0.99, max })).toBeNull();
    expect(alertStage({ cap, used: early, max })).toBe('high');
    expect(alertStage({ cap, used: max * 0.999, max })).toBe('high');
    expect(alertStage({ cap, used: max, max })).toBe('reached');
  });

  it.each<WatchedCap>(['newChatsPerDay', 'storedChatsPerDay', 'brainReadsPerDay'])('%s: only at the cap', (cap) => {
    expect(alertStage({ cap, used: 99, max: 100 })).toBeNull();
    expect(alertStage({ cap, used: 100, max: 100 })).toBe('reached');
  });

  it('of a change that found no room only the cap that it would have passed, and the line says so', () => {
    const use = { cap: 'storageMb', used: 600, max: 500, refused: true } as const;
    expect(alertStage(use)).toBe('reached');
    expect(alertStage({ ...use, used: 400 })).toBeNull();
    expect(
      alertLineText({ ...use, workspaceId: 'ws-1', stage: 'reached', window: '2026-12-21', costUsd: { today: 0, month: 1 } }),
    ).toContain('workspace ws-1: safety cap reached: a change was refused, it would have made it 600 of 500 MB of brain and images (');
  });

  it('not of a cap of 0, which staff set; of a small infra cap only when it is reached', () => {
    expect(alertStage({ cap: 'turnsPerDay', used: 3, max: 0 })).toBeNull();
    expect(alertStage({ cap: 'infraUsdPerMonth', used: 2, max: 3 })).toBeNull();
    expect(alertStage({ cap: 'infraUsdPerMonth', used: 3, max: 3 })).toBe('reached');
  });
});

describe('the watch of the counters', () => {
  it('tells once for each cap, window and stage', async () => {
    const { store, look, said } = setup();
    await store.add('ws-1', 'tokens', 19_000_000, NOW);
    await look();
    expect(said()).toEqual([]);
    await store.add('ws-1', 'tokens', 1_000_000, NOW);
    await look();
    await look();
    expect(said()).toEqual(['high modelTokensPerDay']);
    await store.add('ws-1', 'tokens', 180_000_000, NOW);
    await look();
    await look();
    expect(said()).toEqual(['reached modelTokensPerDay']);
    const tomorrow = new Date('2026-12-22T09:00:00.000Z');
    await store.add('ws-1', 'tokens', 20_000_000, tomorrow);
    await look(NOTHING_HELD, tomorrow);
    expect(said()).toEqual(['high modelTokensPerDay']);
  });

  it('tells each window of the messages by itself', async () => {
    const { store, look, said } = setup();
    await store.add('ws-1', 'turns', 1000, NOW);
    await look();
    expect(said()).toEqual(['reached turnsPerHour', 'high turnsPerDay']);
  });

  it('says only that the cap is reached when both are passed at once, also when the use goes down again', async () => {
    const { store, look, said } = setup();
    await store.add('ws-1', 'jobs', 500, NOW);
    await look();
    await store.add('ws-1', 'jobs', -100, NOW);
    await look();
    expect(said()).toEqual(['reached jobRunsPerDay']);
  });

  it('leaves out what the runs that go now only hold', async () => {
    const { store, look, said } = setup();
    await store.add('ws-1', 'sandboxSeconds', 6 * 3600, NOW);
    await store.add('ws-1', 'tokens', 21_000_000, NOW);
    await look({ tokens: 2_000_000, sandboxSeconds: 2 * 3600 });
    expect(said()).toEqual([]);
    await look();
    expect(said()).toEqual(['high modelTokensPerDay', 'high sandboxHoursPerDay']);
  });

  it("measures against the workspace's own cap", async () => {
    const { store, look, said } = setup({ webFetchesPerDay: 10, turnsPerDay: 0, turnsPerHour: 0 });
    await store.add('ws-1', 'webFetches', 1, NOW);
    await store.add('ws-1', 'turns', 5000, NOW);
    await look();
    expect(said()).toEqual(['high webFetchesPerDay']);
  });

  it('never throws', async () => {
    const { store, look, failed, watch } = setup();
    vi.spyOn(store, 'get').mockRejectedValue(new Error('disk'));
    await look();
    await watch.own('ws-1', { cap: 'storedChatsPerDay', used: 2, max: 1 }, NOW);
    expect(failed).toHaveBeenCalledTimes(2);
  });

  it('writes one line with the id, the cap, the use and our cost, and nothing of a person', async () => {
    const { store, look, sent } = setup();
    await store.add('ws-1', 'infraUsd', 6.5, NOW);
    await look();
    expect(alertLineText(sent[0]!)).toBe(
      'PAGE STAFF: workspace ws-1: high use: 6.5 of 50 dollars of infrastructure in a month (13%, infraUsdPerMonth, 2026-12 UTC). ' +
        'Estimated cost for us: $6.50 today, $6.50 this month.',
    );
  });
});

describe('the alerts of the app', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    h.workspaceCost.mockResolvedValue({ today: 0, month: 0.05 });
  });
  const full = { cap: 'storageMb', used: 1000, max: 1000 } as const;

  it('log the line only when the audit row is new', async () => {
    h.recordStaffAlert.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await pageStaff('ws-1', full, 'month', NOW);
    await pageStaff('ws-1', full, 'month', NOW);
    expect(h.recordStaffAlert).toHaveBeenCalledWith(expect.objectContaining({ stage: 'reached', window: '2026-12' }), NOW);
    expect(h.error.mock.calls).toEqual([[expect.stringMatching(/^PAGE STAFF: workspace ws-1: safety cap reached: 1,000 of 1,000 MB/)]]);
  });

  it('ask the database for nothing under the mark, and never fail the request', async () => {
    await pageStaff('ws-1', { ...full, used: 499 }, 'month', NOW);
    expect(h.workspaceCost).not.toHaveBeenCalled();
    h.recordStaffAlert.mockRejectedValue(new Error('no database'));
    await pageStaff('ws-1', full, 'month', NOW);
    expect(h.error.mock.calls[0]![0]).toBe('limits ws-1: a staff alert was not sent');
  });
});
