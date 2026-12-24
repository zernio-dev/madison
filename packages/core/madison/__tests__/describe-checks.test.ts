import { describe, expect, it } from 'vitest';
import { madisonAccount, madisonAccountsOf } from '../config';
import { describeChecks, describeFailedSources } from '../feed/describe-checks';
import { OUT_OF_TIME, TOO_MANY_CAMPAIGNS } from '../stored-errors';
import type { SweepRow } from '../types';

const NOW = new Date('2026-10-08T17:08:05Z');
const sweep = (overrides: Partial<SweepRow>): SweepRow => ({
  id: 's',
  workspaceId: 'zernio',
  kind: 'hourly',
  trigger: 'cron',
  customerId: 'c',
  startedAt: NOW,
  finishedAt: NOW,
  status: 'ok',
  report: null,
  error: null,
  createdAt: NOW,
  updatedAt: NOW,
  summary: {
    checks: { 'spend-pace': 'ran', 'zero-delivery': 'ran', 'status-flip': 'skipped' },
    sources: {
      campaigns: { status: 'failed', error: '/api/v1/ads/insights: 400' },
      'rule-checks': { status: 'ok' },
      'change-events': { status: 'ok' },
      'status-events': { status: 'failed', error: 'No automation' },
    },
    counts: { opened: 0, escalated: 0, resolved: 0, refreshed: 0, unsnoozed: 0 },
  },
  ...overrides,
});

const checksOf = (latestFinished: Parameters<typeof describeChecks>[0]['latestFinished'], config = madisonAccount()) =>
  describeChecks({ latestFinished, config });

describe('describeChecks', () => {
  it('reports every check, ran or skipped with the unreadable source in words', () => {
    const checks = checksOf({ hourly: sweep({}) });
    expect(checks).toHaveLength(14);
    expect(checks.find((c) => c.key === 'spend-pace')).toMatchObject({
      label: 'Spend pace',
      state: 'ok',
      reason: null,
      lastRunAt: NOW.toISOString(),
    });
    expect(checks.find((c) => c.key === 'status-flip')).toMatchObject({
      state: 'skipped',
      reason: 'Could not read the campaign status changes.',
    });
    expect(checks.find((c) => c.key === 'budget-limited')).toMatchObject({ state: 'not-run', reason: 'Waiting for the first daily run.' });
  });
  it('says that a daily check that read nothing is tried once more, only while that try still comes', () => {
    const summary = { ...sweep({}).summary!, checks: {}, sources: { 'campaign-economics': { status: 'failed' as const } } };
    const second = { hour: '2026-10-08T20:00:00.000Z', of: '2026-10-08T17:00:00.000Z', why: 'answer 503' };
    const reason = (withNote: boolean, triesAgain: boolean) =>
      describeChecks({
        latestFinished: { daily: sweep({ kind: 'daily', status: 'parked', summary: { ...summary, ...(withNote && { second }) } }) },
        config: madisonAccount(),
        triesAgain,
      }).find(({ key }) => key === 'cpc-drift')?.reason;
    expect(reason(true, true)).toBe('The last daily check could not read any data. Madison tries once more today.');
    // Its day is over, the account or the daily checks are off, or the second try failed too: that check noted nothing.
    for (const [withNote, triesAgain] of [
      [true, false],
      [false, true],
      [false, false],
    ] as const)
      expect(reason(withNote, triesAgain)).toBe('The last daily run could not read any data.');
  });
  it('names a rate limit and explains failed or parked runs', () => {
    const limited = sweep({
      summary: {
        ...sweep({}).summary!,
        sources: { ...sweep({}).summary!.sources, 'status-events': { status: 'failed', error: 'rate limited' } },
      },
    });
    expect(checksOf({ hourly: limited }).find((c) => c.key === 'status-flip')?.reason).toBe(
      'Could not read the campaign status changes (rate limit).',
    );
    expect(checksOf({ hourly: sweep({ status: 'failed', error: 'db down', summary: null }) })[0].reason).toBe(
      'The last hourly run failed: The check stopped before it finished. The next one runs as planned.',
    );
    expect(checksOf({ hourly: sweep({ status: 'parked', summary: null }) })[0].reason).toBe('The last hourly run could not read any data.');
  });

  it('says that a check did not finish in time, for one source or for the whole run', () => {
    const summary = {
      ...sweep({}).summary!,
      sources: { campaigns: { status: 'ok' as const }, 'status-events': { status: 'skipped' as const, error: OUT_OF_TIME } },
    };
    expect(checksOf({ hourly: sweep({ summary }) }).find((c) => c.key === 'status-flip')?.reason).toBe(
      'Could not read the campaign status changes: the last hourly check did not finish in time.',
    );
    const parked = {
      ...summary,
      checks: { 'spend-pace': 'skipped' as const },
      sources: { campaigns: { status: 'failed' as const, error: OUT_OF_TIME } },
    };
    expect(checksOf({ hourly: sweep({ status: 'parked', summary: parked }) })[0].reason).toBe(
      'The last hourly check did not finish in time.',
    );
  });

  it('names only a source the run read, so a rule check on Meta points at the ad rules, not the frequency report', () => {
    const daily = sweep({
      kind: 'daily',
      summary: {
        checks: { frequency: 'skipped' },
        counts: sweep({}).summary!.counts,
        sources: { 'rule-checks': { status: 'failed', error: '500' } },
      },
    });
    expect(checksOf({ daily }).find((c) => c.key === 'frequency')?.reason).toBe("Could not read Madison's ad rules.");
  });

  it('says why a rule check was skipped when its rules were read: a missing rule, or a failed or late run', () => {
    const daily = sweep({
      kind: 'daily',
      summary: {
        checks: {
          'cpc-drift': 'skipped',
          'conversion-health': 'skipped',
          frequency: 'skipped',
          'budget-limited': 'skipped',
        },
        skipReasons: {
          'cpc-drift': 'rule-missing',
          'conversion-health': 'run-failed',
          frequency: 'run-stale',
        },
        counts: sweep({}).summary!.counts,
        sources: { 'rule-checks': { status: 'ok' } },
      },
    });
    const reasonOf = (key: string) => checksOf({ daily }).find((c) => c.key === key)?.reason;
    expect(checksOf({ daily }).find((c) => c.key === 'cpc-drift')).toMatchObject({
      state: 'not-set-up',
      reason: 'Not set up: what it needs in Zernio is missing or turned off.',
    });
    const hourly = sweep({
      summary: { ...sweep({}).summary!, checks: { 'zero-delivery': 'skipped' }, skipReasons: { 'zero-delivery': 'not-available' } },
    });
    expect(checksOf({ hourly }).find((c) => c.key === 'zero-delivery')).toMatchObject({
      state: 'not-available',
      reason: 'Zernio does not keep hourly numbers for this ad account yet.',
    });
    const early = sweep({
      summary: {
        ...sweep({}).summary!,
        checks: { 'zero-delivery': 'skipped', 'cpc-blowout': 'skipped' },
        skipReasons: { 'zero-delivery': 'rule-comes', 'cpc-blowout': 'not-made' },
      },
    });
    const earlyOf = (key: string) => checksOf({ hourly: early }).find((c) => c.key === key);
    expect(earlyOf('zero-delivery')).toMatchObject({ state: 'not-run', reason: 'Madison adds this alert by itself.' });
    expect(earlyOf('cpc-blowout')).toMatchObject({ state: 'not-used', reason: 'Madison does not make this alert now.' });
    expect(reasonOf('conversion-health')).toBe("Its ad rule's last run failed.");
    expect(reasonOf('frequency')).toBe('Its ad rule has not run when it was due.');
    expect(reasonOf('budget-limited')).toBe('Skipped on the last run.');
  });

  it('shows a check that the account does not use as not used, never as a check that did not run', () => {
    const [google] = madisonAccountsOf('google');
    const [meta] = madisonAccountsOf('meta');
    const notUsed = (checks: ReturnType<typeof checksOf>) => checks.filter((c) => c.state === 'not-used').map((c) => c.label);
    const daily = sweep({
      kind: 'daily',
      summary: { checks: { 'cpc-drift': 'ran' }, counts: sweep({}).summary!.counts, sources: { 'rule-checks': { status: 'ok' } } },
    });
    const weekly = sweep({ kind: 'weekly', status: 'failed', error: 'db down', summary: null });

    expect(notUsed(checksOf({ daily, weekly }, google))).toEqual([]);
    const noBudgetCheck = {
      ...google,
      ruleChecks: google.ruleChecks.filter((key) => key !== 'budget-limited'),
    };
    expect(notUsed(checksOf({ daily, weekly }, noBudgetCheck))).toEqual(['Budget limits']);
    expect(checksOf({ daily }, noBudgetCheck).find((c) => c.key === 'budget-limited')).toEqual({
      key: 'budget-limited',
      label: 'Budget limits',
      kind: 'daily',
      state: 'not-used',
      reason: 'Not used on this ad account.',
      lastRunAt: null,
    });

    const onMeta = checksOf({ hourly: sweep({}), daily, weekly }, meta);
    expect(onMeta).toHaveLength(14);
    expect(notUsed(onMeta)).toEqual(expect.arrayContaining(['Budget limits', 'Overpriced clicks', 'Off-brand keywords']));
    expect(
      onMeta
        .filter((c) => c.state !== 'not-used')
        .map((c) => c.key)
        .sort(),
    ).toEqual([...meta.enabledChecks!, 'user-rule'].sort());
  });

  it('says that the status check is not set up when its automation is not there, and calls that no failed read', () => {
    const hourly = sweep({ summary: { ...sweep({}).summary!, skipReasons: { 'status-flip': 'rule-missing' } } });

    expect(checksOf({ hourly }).find((c) => c.key === 'status-flip')).toMatchObject({
      state: 'not-set-up',
      reason: 'Not set up: what it needs in Zernio is missing or turned off.',
    });
    expect(describeFailedSources({ hourly }).map(({ source }) => source)).toEqual(['campaigns']);
  });

  it('lists every source the latest run of each kind could not read, even one no check depends on alone', () => {
    const daily = sweep({
      kind: 'daily',
      summary: {
        checks: {},
        counts: sweep({}).summary!.counts,
        sources: {
          'campaign-economics': { status: 'ok' },
          'impression-share-week': {
            status: 'failed',
            error: "Google Ads 400: The following field must be present in SELECT clause: 'segments.campaign'",
          },
          'ad-strength': { status: 'skipped', error: 'rate limited earlier in this sweep' },
        },
      },
    });

    expect(describeFailedSources({ hourly: sweep({}), daily })).toEqual([
      { kind: 'hourly', source: 'campaigns', reason: 'Could not read the campaign list.' },
      { kind: 'hourly', source: 'status-events', reason: 'Could not read the campaign status changes.' },
      { kind: 'daily', source: 'impression-share-week', reason: 'Could not read the weekly impression share.' },
      { kind: 'daily', source: 'ad-strength', reason: 'Could not read ad strength (rate limit).' },
    ]);
  });

  it('says that the ad account has too many campaigns for one check', () => {
    const daily = sweep({
      kind: 'daily',
      summary: { ...sweep({}).summary!, sources: { 'campaign-economics': { status: 'failed', error: TOO_MANY_CAMPAIGNS } } },
    });
    expect(describeFailedSources({ daily }).map(({ reason }) => reason)).toEqual([
      'Could not read the daily campaign results: this ad account has too many campaigns to read in one daily check.',
    ]);
  });

  it('lists nothing for a run that read every source, or one that failed before reading any', () => {
    const allRead = sweep({
      summary: { ...sweep({}).summary!, sources: { campaigns: { status: 'ok' }, 'rule-checks': { status: 'ok' } } },
    });

    expect(describeFailedSources({ hourly: allRead, weekly: sweep({ kind: 'weekly', status: 'failed', summary: null }) })).toEqual([]);
  });
});
