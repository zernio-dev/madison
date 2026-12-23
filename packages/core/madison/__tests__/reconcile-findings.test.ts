import { describe, expect, it } from 'vitest';
import { reconcileFindings, type ResolvedFinding } from '../reconcile-findings';
import type { DetectedFinding } from '../types';
import { liveFinding, NOW } from './fixtures';

const TTL = 7 * 24 * 60 * 60 * 1000;
const detected = (overrides: Partial<DetectedFinding> = {}): DetectedFinding => ({
  key: 'spend-pace:campaign:c1',
  checkKey: 'spend-pace',
  lifecycle: 'condition',
  strength: 'open',
  severity: 'warn',
  title: 'Brand overpacing',
  scope: { campaignId: 'c1' },
  evidence: { ratio: 1.7 },
  baseline: null,
  ...overrides,
});
const run = (input: Partial<Parameters<typeof reconcileFindings>[0]>) =>
  reconcileFindings({ detected: [], live: [], ranChecks: ['spend-pace'], now: NOW, eventTtlMs: TTL, resolveAfterMisses: 2, ...input });
const missed = { 'miss:spend-pace:campaign:c1': '1' };

describe('reconcileFindings', () => {
  it('puts the campaign and ad group of the finding on every event it writes', () => {
    const scope = { campaignId: 'c1', adGroupId: 'g1' };
    expect(run({ detected: [detected({ scope })] }).events[0]).toMatchObject(scope);
    expect(run({ live: [liveFinding({ scope })], pending: missed }).events[0]).toMatchObject({ type: 'resolved', ...scope });
  });
  it('opens unknown keys with an opened event linked by key', () => {
    const plan = run({ detected: [detected()] });
    expect(plan.inserts).toHaveLength(1);
    expect(plan.events).toEqual([
      { findingKey: 'spend-pace:campaign:c1', type: 'opened', severity: 'warn', campaignId: 'c1', adGroupId: null, details: null },
    ]);
    expect(plan.counts).toMatchObject({ opened: 1 });
  });
  it('refreshes a repeat without an event, scope included so a name learnt later reaches a problem already open', () => {
    const plan = run({ detected: [detected()], live: [liveFinding()] });
    expect(plan.events).toEqual([]);
    expect(plan.updates).toEqual([
      {
        id: 'f1',
        set: {
          lastSeenAt: NOW,
          occurrences: 4,
          evidence: { ratio: 1.7 },
          baseline: null,
          title: 'Brand overpacing',
          scope: { campaignId: 'c1' },
        },
      },
    ]);
    expect(plan.counts).toMatchObject({ refreshed: 1, opened: 0 });
  });
  it('keeps the reading of a live finding that a hold with no reading of its own keeps alive', () => {
    const plan = run({
      detected: [detected({ strength: 'hold', keepsReading: true, evidence: {}, title: 'c1 tripped the rule' })],
      live: [liveFinding()],
    });
    expect(plan.updates).toEqual([{ id: 'f1', set: { lastSeenAt: NOW, occurrences: 4 } }]);
  });
  it('escalates on a higher severity and reopens an acked finding', () => {
    const plan = run({ detected: [detected({ severity: 'critical' })], live: [liveFinding({ state: 'acked' })] });
    expect(plan.updates[0].set).toMatchObject({ severity: 'critical', state: 'open', snoozedUntil: null });
    expect(plan.events[0]).toMatchObject({ findingId: 'f1', type: 'escalated', details: { fromSeverity: 'warn', toSeverity: 'critical' } });
    expect(plan.counts.escalated).toBe(1);
  });
  it('escalates a finding left snoozed from before snoozing was removed, whatever the new severity', () => {
    const future = new Date(NOW.getTime() + 60_000);
    const plan = run({
      detected: [detected({ severity: 'warn' })],
      live: [liveFinding({ state: 'snoozed', severity: 'info', snoozedUntil: future })],
    });
    expect(plan.updates[0].set).toMatchObject({ state: 'open', severity: 'warn', snoozedUntil: null });
    expect(plan.events[0].type).toBe('escalated');
  });
  it('does not resolve a finding whose check was skipped this sweep', () => {
    const plan = run({ ranChecks: [], live: [liveFinding()] });
    expect(plan.updates).toEqual([]);
    expect(plan.events).toEqual([]);
  });
  it('does not open a finding reported by a check that is marked skipped', () => {
    expect(run({ ranChecks: [], detected: [detected()] }).inserts).toEqual([]);
  });
  it('resolves a condition only on the second consecutive sweep the check ran without detecting it', () => {
    const first = run({ live: [liveFinding()] });
    expect(first.updates).toEqual([]);
    expect(first.events).toEqual([]);
    expect(first.pending).toEqual(missed);
    const second = run({ live: [liveFinding()], pending: first.pending });
    expect(second.updates).toEqual([{ id: 'f1', set: { state: 'resolved', resolvedAt: NOW, snoozedUntil: null } }]);
    expect(second.events[0]).toMatchObject({ findingId: 'f1', type: 'resolved', details: { reason: 'no longer detected' } });
    expect(second.pending).toEqual({});
  });
  it('forgets a miss when the condition is detected again, so only consecutive misses resolve it', () => {
    const plan = run({ detected: [detected()], live: [liveFinding()], pending: missed });
    expect(plan.pending).toEqual({});
    expect(run({ live: [liveFinding()], pending: plan.pending }).updates).toEqual([]);
  });
  it('keeps a miss while the check is skipped and never counts it', () => {
    const plan = run({ ranChecks: [], live: [liveFinding()], pending: missed });
    expect(plan.pending).toEqual(missed);
    expect(plan.updates).toEqual([]);
  });
  it('resolves at once when a single miss is enough', () => {
    expect(run({ live: [liveFinding()], resolveAfterMisses: 1 }).updates[0].set).toMatchObject({ state: 'resolved' });
  });
  it('waits the misses a check sets for itself before resolving it', () => {
    expect(run({ live: [liveFinding()], pending: missed, missesToResolve: { 'spend-pace': 4 } }).updates).toEqual([]);
    expect(
      run({ live: [liveFinding()], pending: { 'miss:spend-pace:campaign:c1': '3' }, missesToResolve: { 'spend-pace': 4 } }).updates[0].set,
    ).toMatchObject({ state: 'resolved' });
  });
  it('expires event findings after the TTL and keeps younger ones, even when their check did not run', () => {
    const old = liveFinding({
      id: 'old',
      key: 'status-flip:campaign:c1:status:PAUSED',
      checkKey: 'status-flip',
      lifecycle: 'event',
      firstSeenAt: new Date(NOW.getTime() - TTL),
    });
    const young = liveFinding({
      id: 'young',
      key: 'status-flip:campaign:c2:status:PAUSED',
      checkKey: 'status-flip',
      lifecycle: 'event',
      firstSeenAt: new Date(NOW.getTime() - TTL + 1),
    });
    const plan = run({ ranChecks: [], live: [old, young] });
    expect(plan.updates.map((u) => u.id)).toEqual(['old']);
    expect(plan.events[0]).toMatchObject({ findingId: 'old', type: 'resolved', details: { reason: 'expired' } });
  });
  it('expires an info event a day after it was last seen, so a refreshed one ages from its latest change', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const info = (overrides: Parameters<typeof liveFinding>[0]) =>
      liveFinding({
        key: 'status-flip:campaign:c1',
        checkKey: 'status-flip',
        lifecycle: 'event',
        severity: 'info',
        firstSeenAt: new Date(NOW.getTime() - 3 * DAY),
        ...overrides,
      });
    const stale = info({ id: 'stale', lastSeenAt: new Date(NOW.getTime() - DAY) });
    const refreshed = info({ id: 'refreshed', key: 'status-flip:campaign:c2', lastSeenAt: new Date(NOW.getTime() - DAY + 1) });
    const warn = info({ id: 'warn', key: 'status-flip:campaign:c3:e1', severity: 'warn', lastSeenAt: new Date(NOW.getTime() - 2 * DAY) });
    expect(run({ ranChecks: ['status-flip'], live: [stale, refreshed, warn], infoEventTtlMs: DAY }).updates.map((u) => u.id)).toEqual([
      'stale',
    ]);
    expect(run({ ranChecks: ['status-flip'], live: [stale, refreshed, warn] }).updates).toEqual([]);
  });
  it('leaves an acked or snoozed finding as it is on a repeat, and reopens it only on an escalation', () => {
    for (const state of ['snoozed', 'acked'] as const) {
      const plan = run({ detected: [detected()], live: [liveFinding({ state, snoozedUntil: new Date(NOW.getTime() + 60_000) })] });
      expect(plan.updates[0].set).not.toHaveProperty('state');
      expect(plan.updates[0].set).toMatchObject({ occurrences: 4 });
      expect(plan.events).toEqual([]);
    }
  });
  it('lowers the severity of an open detection and keeps it on a hold', () => {
    expect(run({ detected: [detected({ severity: 'warn' })], live: [liveFinding({ severity: 'critical' })] }).updates[0].set).toMatchObject(
      { severity: 'warn' },
    );
    expect(
      run({ detected: [detected({ severity: 'warn', strength: 'hold' })], live: [liveFinding({ severity: 'critical' })] }).updates[0].set,
    ).not.toHaveProperty('severity');
  });
  it('keeps the highest severity when the same key is detected twice', () => {
    const plan = run({ detected: [detected({ severity: 'info' }), detected({ severity: 'critical' })] });
    expect(plan.inserts).toHaveLength(1);
    expect(plan.inserts[0].severity).toBe('critical');
  });
});

describe('reconcileFindings hold', () => {
  it('refreshes a live finding without escalating it or reopening it', () => {
    const held = run({ detected: [detected({ strength: 'hold', severity: 'critical' })], live: [liveFinding()] });
    expect(held.events).toEqual([]);
    expect(held.updates).toEqual([
      {
        id: 'f1',
        set: {
          lastSeenAt: NOW,
          occurrences: 4,
          evidence: { ratio: 1.7 },
          baseline: null,
          title: 'Brand overpacing',
          scope: { campaignId: 'c1' },
        },
      },
    ]);
    expect(held.counts).toMatchObject({ refreshed: 1, escalated: 0 });
  });
  it('never opens a finding', () => {
    const plan = run({ detected: [detected({ strength: 'hold' })] });
    expect(plan.inserts).toEqual([]);
    expect(plan.events).toEqual([]);
    expect(plan.pending).toEqual({});
  });
});

describe('reconcileFindings pending', () => {
  const confirm = { confirmChecks: ['spend-pace' as const] };
  it('keeps a new finding of a confirmed check pending on first sight and opens it on the next consecutive sweep', () => {
    const first = run({ ...confirm, detected: [detected()] });
    expect(first.inserts).toEqual([]);
    expect(first.events).toEqual([]);
    expect(first.counts.opened).toBe(0);
    expect(first.pending).toEqual({ 'spend-pace:campaign:c1': NOW.toISOString() });
    const second = run({ ...confirm, detected: [detected()], pending: first.pending });
    expect(second.inserts).toHaveLength(1);
    expect(second.events[0]).toMatchObject({ type: 'opened', findingKey: 'spend-pace:campaign:c1' });
    expect(second.pending).toEqual({});
  });
  it('drops a pending key the next sweep no longer detects as open, and keeps it while its check is skipped', () => {
    const pending = { 'spend-pace:campaign:c1': '2026-10-08T09:07:00.000Z' };
    expect(run({ ...confirm, pending }).pending).toEqual({});
    expect(run({ ...confirm, pending, detected: [detected({ strength: 'hold' })] }).pending).toEqual({});
    expect(run({ ...confirm, pending, ranChecks: [] }).pending).toEqual(pending);
  });
  it('opens a critical finding at once and findings of checks without confirmation', () => {
    expect(run({ ...confirm, detected: [detected({ severity: 'critical' })] }).inserts).toHaveLength(1);
    expect(
      run({
        ...confirm,
        ranChecks: ['zero-delivery'],
        detected: [detected({ key: 'zero-delivery:campaign:c1', checkKey: 'zero-delivery' })],
      }).inserts,
    ).toHaveLength(1);
  });
  it('refreshes a live finding without touching pending', () => {
    const plan = run({ ...confirm, detected: [detected()], live: [liveFinding()] });
    expect(plan.counts.refreshed).toBe(1);
    expect(plan.pending).toEqual({});
  });
});

describe('reconcileFindings revive', () => {
  const resolved = (overrides: Partial<ResolvedFinding> = {}): ResolvedFinding => ({
    ...liveFinding({ state: 'resolved', occurrences: 5 }),
    resolvedAt: new Date(NOW.getTime() - 3_600_000),
    ...overrides,
  });
  it('brings a recently resolved condition back as the same row, alert key and history kept, with no new row and an opened event', () => {
    const plan = run({ detected: [detected({ severity: 'critical' })], recentlyResolved: [resolved()] });
    expect(plan.inserts).toEqual([]);
    expect(plan.events).toEqual([expect.objectContaining({ findingId: 'f1', type: 'opened', severity: 'critical' })]);
    expect(plan.updates).toEqual([
      {
        id: 'f1',
        set: expect.objectContaining({ state: 'open', resolvedAt: null, severity: 'critical', occurrences: 6, snoozedUntil: null }),
      },
    ]);
    expect(plan.counts).toMatchObject({ refreshed: 0, opened: 1 });
  });
  it('revives the most recently resolved row of the key and skips the confirmation wait', () => {
    const older = resolved({ id: 'older', resolvedAt: new Date(NOW.getTime() - 7_200_000) });
    const plan = run({ detected: [detected()], recentlyResolved: [older, resolved()], confirmChecks: ['spend-pace'] });
    expect(plan.updates.map((update) => update.id)).toEqual(['f1']);
    expect(plan.pending).toEqual({});
  });
  it('does not revive on a hold, from a skipped check or an event', () => {
    expect(run({ detected: [detected({ strength: 'hold' })], recentlyResolved: [resolved()] }).updates).toEqual([]);
    expect(run({ ranChecks: [], detected: [detected()], recentlyResolved: [resolved()] }).updates).toEqual([]);
    expect(run({ detected: [detected()], recentlyResolved: [resolved({ lifecycle: 'event' })] }).inserts).toHaveLength(1);
  });
});
