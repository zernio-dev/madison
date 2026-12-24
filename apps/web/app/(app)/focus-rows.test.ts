import { describe, expect, it } from 'vitest';
import type { Problem, StreamEntry } from '@madison/core/madison';
import { age, focusRows, withoutSubject } from './focus-rows';

const problem = (overrides: Partial<Problem>): Problem =>
  ({
    platform: 'google',
    id: 'a',
    state: 'open',
    severity: 'warn',
    scope: { campaignName: 'Bike bags' },
    headline: 'Bike bags paid €4 a click yesterday, 3x its usual',
    detail: '€90 on 22 clicks.',
    firstSeenAt: '2026-10-12T08:00:00.000Z',
    review: null,
    ...overrides,
  }) as Problem;
const review = (verdict: 'real' | 'expected' | 'noise', { fix = true, stands = true } = {}) =>
  ({
    verdict,
    stands,
    proposedFix: fix ? { action: 'Lower the bids', target: 'Bike bags', rationale: 'A rival bids.' } : null,
  }) as Problem['review'];
const report = ({
  id = 'r',
  platform = 'google',
  dismissedAt = null as string | null,
  builtAt = '2026-10-13T06:20:00.000Z',
  targets = ['Helmets'],
} = {}) =>
  ({
    type: 'report',
    id,
    entry: {
      platform,
      builtAt,
      report: { kind: 'daily' },
      item: {
        id,
        platform,
        dismissedAt,
        publishedAt: '2026-10-13T07:00:00.000Z',
        actions: targets.map((target) => ({ label: `On ${target}`, action: `Raise ${target}`, target, rationale: 'It sells.' })),
      },
    },
  }) as unknown as StreamEntry;
const ids = (rows: ReturnType<typeof focusRows>) => rows.map((row) => row.id);

describe('focusRows', () => {
  it('lists a problem that Madison calls important, whatever she makes of it: the headline counts it too', () => {
    const problems = [
      problem({ id: 'important', review: { ...review('expected')!, important: true } }),
      problem({ id: 'not', review: review('expected') }),
    ];
    expect(ids(focusRows({ problems, reports: [] }))).toEqual(['important']);
  });

  it('lists a problem again once the verdict on it no longer stands: it got critical, or Madison last agreed over a day ago', () => {
    const problems = [
      problem({ id: 'got-critical', severity: 'critical', review: review('expected', { stands: false }) }),
      problem({ id: 'old-verdict', review: review('noise', { stands: false }) }),
    ];
    expect(ids(focusRows({ problems, reports: [] }))).toEqual(['got-critical', 'old-verdict']);
  });

  it('puts the most serious first, and one with a fix ready before one without', () => {
    const problems = [
      problem({ id: 'warn' }),
      problem({ id: 'warn-fix', review: review('real') }),
      problem({ id: 'critical', severity: 'critical' }),
    ];
    expect(ids(focusRows({ problems, reports: [] }))).toEqual(['critical', 'warn-fix', 'warn']);
  });

  it('leaves out what Madison expected or called noise, what is cleared, and information with nothing to fix', () => {
    const problems = [
      problem({ id: 'expected', review: review('expected') }),
      problem({ id: 'noise', review: review('noise') }),
      problem({ id: 'cleared', state: 'acked' }),
      problem({ id: 'info', severity: 'info' }),
      problem({ id: 'info-fix', severity: 'info', review: review('real') }),
    ];
    expect(ids(focusRows({ problems, reports: [] }))).toEqual(['info-fix']);
  });

  it('says the fix with the problem as its reason, or the problem with its numbers while there is no fix', () => {
    const [fixed] = focusRows({ problems: [problem({ review: review('real') })], reports: [] });
    expect(fixed).toMatchObject({ subject: 'Bike bags', title: 'Lower the bids', why: 'Paid €4 a click yesterday, 3x its usual' });
    const [open] = focusRows({ problems: [problem({})], reports: [] });
    expect(open).toMatchObject({ title: 'Paid €4 a click yesterday, 3x its usual', why: '€90 on 22 clicks.' });
  });

  it('adds what the newest report of each platform proposes, once per campaign, and nothing from a cleared report', () => {
    const reports = [
      report({ id: 'new', targets: ['Helmets', 'Bike bags (123)'] }),
      report({ id: 'old', builtAt: '2026-10-12T06:20:00.000Z', targets: ['Locks'] }),
    ];
    expect(ids(focusRows({ problems: [problem({})], reports }))).toEqual(['a', 'new:0']);
    // The page reads what is cleared after what is not, so the cleared report of today comes last.
    const cleared = report({ id: 'today', dismissedAt: '2026-10-13T08:00:00.000Z' });
    const yesterday = report({ id: 'yesterday', builtAt: '2026-10-12T06:20:00.000Z' });
    expect(focusRows({ problems: [], reports: [yesterday, cleared] })).toEqual([]);
  });

  it('has a row of its own for each action, also for two with the same label', () => {
    const twice = ids(focusRows({ problems: [], reports: [report({ targets: ['Helmets', 'Helmets'] })] }));
    expect(new Set(twice).size).toBe(2);
  });

  it('keeps a proposal for the same campaign name on the other platform', () => {
    const rows = focusRows({ problems: [problem({})], reports: [report({ platform: 'meta', targets: ['Bike bags'] })] });
    expect(rows).toHaveLength(2);
  });
});

describe('withoutSubject', () => {
  it('drops the name only where a whole name starts the headline', () => {
    expect(withoutSubject('Bike bags: status changed', 'Bike bags')).toBe('Status changed');
    expect(withoutSubject('Bike bagsXL paid more', 'Bike bags')).toBe('Bike bagsXL paid more');
    expect(withoutSubject('User rule "x": open alert', 'Bike bags')).toBe('User rule "x": open alert');
  });
});

describe('age', () => {
  it('goes from minutes to hours to days', () => {
    const now = '2026-10-13T08:00:00.000Z';
    expect(age({ iso: '2026-10-13T07:45:00.000Z', now })).toBe('15m');
    expect(age({ iso: '2026-10-13T03:00:00.000Z', now })).toBe('5h');
    expect(age({ iso: '2026-10-10T08:00:00.000Z', now })).toBe('3d');
  });
});
