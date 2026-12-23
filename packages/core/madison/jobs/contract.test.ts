import { describe, expect, it } from 'vitest';
import { jobResultSchema } from './contract';

const brief = { kind: 'brief', title: 'A steady week', actions: [], importance: 'normal' };

describe('daily review result', () => {
  it('fills an empty write-up when the agent sent none, and a brief without a body', () => {
    const parsed = jobResultSchema.parse({ kind: 'daily-review', result: { findings: [], feedItems: [brief], notes: [] } });

    expect(parsed.kind === 'daily-review' && parsed.result.report).toEqual({
      noticing: [],
      fyi: [],
      watchlist: [],
      campaigns: [],
      changes: [],
    });
    expect(parsed.kind === 'daily-review' && parsed.result.feedItems[0]).toMatchObject({ body: '', findingIds: [], campaignId: null });
  });

  it('keeps at most five changes of 140 characters', () => {
    const report = (changes: string[]) => ({
      kind: 'daily-review',
      result: { findings: [], feedItems: [], notes: [], report: { changes } },
    });

    expect(jobResultSchema.safeParse(report(['a', 'b', 'c', 'd', 'e'])).success).toBe(true);
    expect(jobResultSchema.safeParse(report(['a', 'b', 'c', 'd', 'e', 'f'])).success).toBe(false);
    expect(jobResultSchema.safeParse(report(['x'.repeat(141)])).success).toBe(false);
  });

  it('no longer takes a digest', () => {
    const digest = { ...brief, kind: 'digest' };

    expect(jobResultSchema.safeParse({ kind: 'daily-review', result: { findings: [], feedItems: [digest], notes: [] } }).success).toBe(
      false,
    );
  });
});

describe('weekly review result', () => {
  it('takes the weekly item with the same write-up', () => {
    const parsed = jobResultSchema.safeParse({
      kind: 'weekly-review',
      result: {
        feedItem: { ...brief, kind: 'weekly' },
        notes: [],
        report: { noticing: ['CPA is up'], campaigns: [{ campaignId: 'c1', read: 'Holding.' }] },
      },
    });

    expect(parsed.success).toBe(true);
  });
});

describe('keyword audit result', () => {
  const audit = (lost: Record<string, unknown>, itemLost: Record<string, unknown>) => ({
    kind: 'keyword-audit',
    result: {
      summary: 's',
      ...lost,
      campaigns: [],
      items: [{ itemId: '0123456789abcdef01234567', verdict: 'mistake', reason: 'r', ...itemLost, action: null }],
      proposals: [],
      notes: [],
    },
  });

  it('reads the amount lost as `lostAmount`', () => {
    const parsed = jobResultSchema.parse(audit({ lostAmount: 120 }, { lostAmount: 42.5 }));
    expect(parsed.kind === 'keyword-audit' && [parsed.result.lostAmount, parsed.result.items[0].lostAmount]).toEqual([120, 42.5]);
  });

  it('still reads `lostEur`, which an agent service that has not restarted yet answers with', () => {
    const parsed = jobResultSchema.parse(audit({ lostEur: 120 }, { lostEur: 42.5 }));
    expect(parsed.kind === 'keyword-audit' && [parsed.result.lostAmount, parsed.result.items[0].lostAmount]).toEqual([120, 42.5]);
  });

  it('prefers `lostAmount` when both are there, and refuses a result with neither', () => {
    const both = jobResultSchema.parse(audit({ lostAmount: 1, lostEur: 2 }, { lostAmount: null, lostEur: 3 }));
    expect(both.kind === 'keyword-audit' && [both.result.lostAmount, both.result.items[0].lostAmount]).toEqual([1, null]);
    expect(jobResultSchema.safeParse(audit({}, { lostAmount: null })).success).toBe(false);
    expect(jobResultSchema.safeParse(audit({ lostEur: -1 }, { lostAmount: null })).success).toBe(false);
  });
});
