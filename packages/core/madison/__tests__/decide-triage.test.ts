import { describe, expect, it } from 'vitest';
import { madisonConfig } from '../config';
import { decideTriage } from '../decide-triage';
import type { AgentJobRow, JobCandidate } from '../types';
import { liveFinding, NOW } from './fixtures';

const HOUR_MS = 60 * 60 * 1000;
const job = (overrides: Partial<AgentJobRow> & { candidates?: JobCandidate[] } = {}): AgentJobRow => ({
  id: 'job1',
  workspaceId: 'zernio',
  customerId: madisonConfig().customerId,
  kind: 'hourly-triage',
  sweepId: 's0',
  params: { sweepId: 's0' },
  reason: 'opened',
  candidates: [],
  status: 'succeeded',
  costUsd: 0.04,
  requestedAt: new Date(NOW.getTime() - HOUR_MS),
  finishedAt: NOW,
  outcome: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});
const carrying = (findingId: string, evidence: JobCandidate['evidence'], overrides: Partial<AgentJobRow> = {}) =>
  job({ candidates: [{ findingId, severity: 'warn', evidence, why: 'opened' }], ...overrides });
const decide = (args: Partial<Parameters<typeof decideTriage>[0]>) =>
  decideTriage({ live: [], changed: [], jobs: [], now: NOW, config: madisonConfig(), ...args });
const NOTHING = { reason: null, candidates: [], leftOut: [], omitted: { count: 0, byCheck: {} } };

describe('decideTriage', () => {
  it('asks about what the sweep opened or escalated', () => {
    const live = [liveFinding({ id: 'f1' }), liveFinding({ id: 'f2', severity: 'critical' })];
    const jobs = [carrying('f1', {}), carrying('f2', {})];
    const decision = decide({
      live,
      jobs,
      changed: [
        { findingId: 'f1', type: 'opened' },
        { findingId: 'f2', type: 'escalated' },
      ],
    });
    expect(decision.reason).toBe('opened');
    expect(decision.candidates).toEqual([
      { findingId: 'f1', severity: 'warn', evidence: {}, why: 'opened' },
      { findingId: 'f2', severity: 'critical', evidence: {}, why: 'escalated' },
    ]);
  });

  it('asks about a finding never triaged, and about one whose last accepted job is older than a day', () => {
    const live = [liveFinding({ id: 'new' }), liveFinding({ id: 'old' }), liveFinding({ id: 'fresh' })];
    const jobs = [
      carrying('fresh', {}),
      carrying('old', {}, { requestedAt: new Date(NOW.getTime() - 25 * HOUR_MS) }),
      carrying('new', {}, { status: 'not-accepted' }),
    ];
    const decision = decide({ live, jobs });
    expect(decision.reason).toBe('stale');
    expect(decision.candidates.map((candidate) => candidate.findingId)).toEqual(['new', 'old']);
  });

  it("asks again when the evidence moved past the check's tolerance since the last job that carried the finding", () => {
    const live = [
      liveFinding({ id: 'pace', evidence: { ratio: 2.1, hour: 11 } }),
      liveFinding({ id: 'steady', evidence: { ratio: 1.85, hour: 11 } }),
      liveFinding({ id: 'early', evidence: { ratio: 3, hour: 4 } }),
      liveFinding({ id: 'budget-steady', checkKey: 'budget-limited', evidence: { lostToBudget: 28 } }),
      liveFinding({ id: 'budget-moved', checkKey: 'budget-limited', evidence: { lostToBudget: 35 } }),
    ];
    const jobs = [
      job({
        candidates: [
          { findingId: 'pace', severity: 'warn', evidence: { ratio: 1.7, hour: 9 }, why: 'opened' },
          { findingId: 'steady', severity: 'warn', evidence: { ratio: 1.7, hour: 9 }, why: 'opened' },
          { findingId: 'early', severity: 'warn', evidence: { ratio: 1.7, hour: 3 }, why: 'opened' },
          { findingId: 'budget-steady', severity: 'warn', evidence: { lostToBudget: 22 }, why: 'opened' },
          { findingId: 'budget-moved', severity: 'warn', evidence: { lostToBudget: 22 }, why: 'opened' },
        ],
      }),
    ];
    const decision = decide({ live, jobs });
    expect(decision.reason).toBe('moved');
    expect(decision.candidates.map((candidate) => candidate.findingId).sort()).toEqual(['budget-moved', 'pace']);
  });

  it('does not re-triage an acked finding because it went stale, only because it moved', () => {
    const old = { requestedAt: new Date(NOW.getTime() - 25 * HOUR_MS) };
    const live = [
      liveFinding({ id: 'never', state: 'acked' }),
      liveFinding({ id: 'old', state: 'acked' }),
      liveFinding({ id: 'moved', state: 'acked', evidence: { ratio: 2.5 } }),
    ];
    const jobs = [carrying('old', {}, old), carrying('moved', { ratio: 1.5 }, old)];
    expect(decide({ live, jobs }).candidates.map((candidate) => [candidate.findingId, candidate.why])).toEqual([['moved', 'moved']]);
  });

  it('reads the most recent job that carried the finding, not an older one', () => {
    const live = [liveFinding({ id: 'f1', evidence: { ratio: 2 } })];
    const jobs = [
      carrying('f1', { ratio: 1.95 }),
      carrying('f1', { ratio: 1 }, { id: 'job0', requestedAt: new Date(NOW.getTime() - 2 * HOUR_MS) }),
    ];
    expect(decide({ live, jobs })).toEqual(NOTHING);
  });

  it('never asks about a signal: a check outside the triage checks, or anything at info', () => {
    const live = [
      liveFinding({ id: 'term', checkKey: 'search-term-waste' }),
      liveFinding({ id: 'ad', checkKey: 'off-brand', severity: 'info' }),
      liveFinding({ id: 'conv', checkKey: 'conversion-health' }),
      liveFinding({ id: 'freq', checkKey: 'frequency' }),
      liveFinding({ id: 'quiet-flip', checkKey: 'status-flip', lifecycle: 'event', severity: 'info' }),
      liveFinding({ id: 'quiet-pace', severity: 'info' }),
    ];
    expect(decide({ live, changed: live.map((finding) => ({ findingId: finding.id, type: 'opened' as const })) })).toEqual(NOTHING);
  });

  it('asks about an event only when it opened or escalated, never because it moved or went stale', () => {
    const flip = (id: string, overrides: Parameters<typeof liveFinding>[0] = {}) =>
      liveFinding({ id, checkKey: 'status-flip', lifecycle: 'event', evidence: { status: 'PAUSED' }, ...overrides });
    const live = [flip('new'), flip('old'), flip('up', { severity: 'critical' })];
    const jobs = [carrying('old', { status: 'ENABLED' }, { requestedAt: new Date(NOW.getTime() - 30 * HOUR_MS) })];
    const decision = decide({
      live,
      jobs,
      changed: [
        { findingId: 'new', type: 'opened' },
        { findingId: 'up', type: 'escalated' },
      ],
    });
    expect(decision.candidates.map((candidate) => [candidate.findingId, candidate.why])).toEqual([
      ['new', 'opened'],
      ['up', 'escalated'],
    ]);
    expect(decide({ live: [flip('old')], jobs })).toEqual(NOTHING);
  });

  it('orders the candidates by reason, then severity, then how recently they were seen, and keeps the first maxCandidates', () => {
    const seen = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * HOUR_MS);
    const live = [
      liveFinding({ id: 'stale-warn-old', lastSeenAt: seen(5) }),
      liveFinding({ id: 'stale-crit', severity: 'critical', lastSeenAt: seen(9) }),
      liveFinding({ id: 'stale-warn-new', lastSeenAt: seen(1) }),
      liveFinding({ id: 'opened-warn', lastSeenAt: seen(9) }),
      liveFinding({ id: 'moved', evidence: { ratio: 2.5 }, lastSeenAt: seen(9) }),
      ...Array.from({ length: 40 }, (_, index) => liveFinding({ id: `budget-${index}`, checkKey: 'budget-limited', lastSeenAt: seen(24) })),
    ];
    const jobs = [carrying('moved', { ratio: 1.5 })];
    const decision = decide({ live, jobs, changed: [{ findingId: 'opened-warn', type: 'opened' }] });
    expect(decision.reason).toBe('opened');
    expect(decision.candidates).toHaveLength(madisonConfig().triage.maxCandidates);
    expect(decision.candidates.slice(0, 5).map((candidate) => candidate.findingId)).toEqual([
      'opened-warn',
      'moved',
      'stale-crit',
      'stale-warn-new',
      'stale-warn-old',
    ]);
    expect(decision.omitted).toEqual({ count: 5, byCheck: { 'budget-limited': 5 } });
  });

  const many = (evidence: JobCandidate['evidence'] = {}) =>
    Array.from({ length: 95 }, (_, index) => liveFinding({ id: `f${index}`, checkKey: 'budget-limited', evidence }));

  it('keeps old problems that do not fit in the first review of an account as looked at, so that no hour asks for them again', () => {
    const live = many({ lostToBudget: 20 });
    const first = decide({ live, firstReview: true });
    expect([first.candidates.length, first.leftOut.length, first.omitted.count]).toEqual([40, 55, 55]);
    expect(first.leftOut[0]).toEqual({ findingId: 'f40', severity: 'warn', evidence: { lostToBudget: 20 }, why: 'stale', leftOut: true });
    const jobs = [job({ candidates: [...first.candidates, ...first.leftOut] })];
    expect(decide({ live, jobs })).toEqual(NOTHING);
    // One of them that moves comes back.
    const moved = live.map((finding) => (finding.id === 'f90' ? { ...finding, evidence: { lostToBudget: 60 } } : finding));
    expect(decide({ live: moved, jobs }).candidates.map(({ findingId, why }) => [findingId, why])).toEqual([['f90', 'moved']]);
  });

  it('keeps nothing as looked at in a later review, nor a problem that this sweep opened', () => {
    const live = many();
    expect(decide({ live }).leftOut).toEqual([]);
    expect(
      decide({ live, firstReview: true, changed: live.map(({ id }) => ({ findingId: id, type: 'opened' as const })) }).leftOut,
    ).toEqual([]);
  });

  /** A sweep each hour, with the jobs of the last day as run-sweep.ts reads them. The hours with a review, and the problems that it showed. */
  function threeDays(everReviewed: boolean) {
    const live = many();
    const all: AgentJobRow[] = [];
    const shown = new Set<string>();
    const hours: number[] = [];
    for (let hour = 0; hour < 72; hour++) {
      const now = new Date(NOW.getTime() + hour * HOUR_MS);
      const jobs = all.filter(({ requestedAt }) => requestedAt.getTime() >= now.getTime() - madisonConfig().triage.staleAfterMs);
      const decision = decide({ live, jobs, now, firstReview: !everReviewed && all.length === 0 });
      if (!decision.reason) continue;
      hours.push(hour);
      for (const { findingId } of decision.candidates) shown.add(findingId);
      all.unshift(job({ candidates: [...decision.candidates, ...decision.leftOut], requestedAt: now }));
    }
    return { hours, shown: shown.size };
  }

  it('shows every one of 95 problems on a quiet account, one review after the first model and then in turns', () => {
    const { hours, shown } = threeDays(false);
    expect(shown).toBe(95);
    expect(hours.filter((hour) => hour < 24)).toEqual([0]);
  });

  it('asks as before on an account that had a review: the next hours take what did not fit', () => {
    const { hours, shown } = threeDays(true);
    expect(shown).toBe(95);
    expect(hours.filter((hour) => hour < 24)).toEqual([0, 1, 2]);
  });
});
