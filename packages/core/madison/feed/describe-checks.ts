import type { MadisonConfig } from '../config';
import { CHECK_SOURCES, CHECKS_BY_KIND, usesCheck } from '../detectors';
import type { CheckKey, CheckStatus, RuleSkipReason, SourceFailure, SourceKey, SweepKind, SweepRow } from '../types';
import { missingDaysOf, missingDaysText } from '../missing-days';
import { unreadOf } from './account-message';
import { AD_ACCOUNT_NOT_ACTIVE, checkErrorText, OUT_OF_TIME, TOO_MANY_CAMPAIGNS, TOO_MUCH_DATA } from '../stored-errors';

const CHECK_LABELS: Record<CheckKey, string> = {
  'spend-pace': 'Spend pace',
  'zero-delivery': 'Ads showing',
  'status-flip': 'Campaign status',
  'cpc-blowout': 'Click price spike',
  'cpc-drift': 'Cost per click',
  'conversion-health': 'Conversion tracking',
  'budget-limited': 'Budget limits',
  frequency: 'Ad frequency',
  'search-term-waste': 'Wasted search terms',
  'keyword-waste': 'Wasted keywords',
  'negative-conflict': 'Blocked keywords',
  'off-brand': 'Off-brand keywords',
  'term-cpc-outlier': 'Overpriced clicks',
  'user-rule': 'User rules',
};

const SOURCE_LABELS: Record<SourceKey, string> = {
  campaigns: 'the campaign list',
  'rule-checks': "Madison's ad rules",
  'user-rules': 'the ad rules that people made',
  'change-events': 'the change history',
  'status-events': 'the campaign status changes',
  'campaign-inventory': 'the campaign list',
  'campaign-economics': 'the daily campaign results',
  'impression-share-week': 'the weekly impression share',
  'ad-strength': 'ad strength',
  'search-terms': 'the search terms report',
  negatives: 'the negative keywords',
  keywords: 'the keywords',
};

function wasRead({ source, sweep }: { source: SourceKey; sweep: SweepRow }): boolean {
  const status = sweep.summary?.sources[source]?.status;
  return status === 'ok' || status === 'cached';
}

/** Why something is missing, in words. `notActive`: because the ad account is not active at Google. */
type Why = { reason: string; notActive?: true };

const whyUnread = ({ source, sweep }: { source: SourceKey; sweep: SweepRow }): Why => ({
  reason: unreadReason({ source, sweep }),
  ...(sweep.summary?.sources[source]?.error === AD_ACCOUNT_NOT_ACTIVE && { notActive: true }),
});

function unreadReason({ source, sweep }: { source: SourceKey; sweep: SweepRow }): string {
  const error = sweep.summary?.sources[source]?.error ?? '';
  if (error === OUT_OF_TIME) return `Could not read ${SOURCE_LABELS[source]}: the last ${sweep.kind} check did not finish in time.`;
  if (error === TOO_MANY_CAMPAIGNS)
    return `Could not read ${SOURCE_LABELS[source]}: this ad account has too many campaigns to read in one ${sweep.kind} check.`;
  if (error === AD_ACCOUNT_NOT_ACTIVE) return `Could not read ${SOURCE_LABELS[source]}: this ad account is not active at Google.`;
  if (error === TOO_MUCH_DATA) return `Could not read ${SOURCE_LABELS[source]}: Meta has too much data to send at once.`;
  return `Could not read ${SOURCE_LABELS[source]}${/rate limit/i.test(error) ? ' (rate limit)' : ''}.`;
}

const RULE_SKIP_REASONS: Record<RuleSkipReason, string> = {
  'read-failed': 'Could not read what its ad rules need from Zernio.',
  'rule-missing': 'Not set up: what it needs in Zernio is missing or turned off.',
  'not-available': 'Zernio does not keep hourly numbers for this ad account yet.',
  'not-made': 'Madison does not make this alert now.',
  'rule-comes': 'Madison adds this alert by itself.',
  'rule-waits': 'Madison can only view your ads. The owner can allow changes in Settings, then Madison adds this alert.',
  'first-run': 'This alert is new. Its first run is still to come.',
  'run-failed': "Its ad rule's last run failed.",
  'run-stale': 'Its ad rule has not run when it was due.',
  'nothing-judged': 'Its ad rule found no campaign to check.',
  'account-not-active': 'This ad account is not active at Google.',
};

const GAP_STATES: Partial<Record<RuleSkipReason, CheckStatus['state']>> = {
  'rule-missing': 'not-set-up',
  'not-available': 'not-available',
  'not-made': 'not-used',
  'rule-comes': 'not-run',
  'rule-waits': 'not-run',
  'first-run': 'not-run',
};

/** What no later run can do by itself, unlike a read or a rule run that failed once. */
function gapOf({ check, sweep }: { check: CheckKey; sweep: SweepRow }): Pick<CheckStatus, 'state' | 'reason'> | null {
  const reason = sweep.summary?.skipReasons?.[check];
  const state = reason && GAP_STATES[reason];
  return state ? { state, reason: RULE_SKIP_REASONS[reason] } : null;
}

/** These say more than that the run read nothing. */
const SAID_FIRST: ReadonlySet<RuleSkipReason> = new Set(['run-failed', 'run-stale', 'nothing-judged', 'account-not-active']);

function whySkipped({ check, sweep, triesAgain }: { check: CheckKey; sweep: SweepRow; triesAgain: boolean }): Why {
  if (sweep.status === 'failed')
    return { reason: `The last ${sweep.kind} run failed${sweep.error ? `: ${checkErrorText(sweep.error)}` : '.'}` };
  const ruleReason = sweep.summary?.skipReasons?.[check];
  if (ruleReason && SAID_FIRST.has(ruleReason))
    return { reason: RULE_SKIP_REASONS[ruleReason], ...(ruleReason === 'account-not-active' && { notActive: true }) };
  if (sweep.status === 'parked') {
    const outOfTime = Object.values(sweep.summary?.sources ?? {}).some(({ error }) => error === OUT_OF_TIME);
    if (outOfTime) return { reason: `The last ${sweep.kind} check did not finish in time.` };
    if (triesAgain && sweep.summary?.second)
      return { reason: `The last ${sweep.kind} check could not read ${unreadOf(sweep.kind)}. Madison tries once more today.` };
    return { reason: `The last ${sweep.kind} run could not read ${unreadOf(sweep.kind)}.` };
  }
  const failed = CHECK_SOURCES[check].find((source) => sweep.summary?.sources[source] !== undefined && !wasRead({ source, sweep }));
  if (failed) return whyUnread({ source: failed, sweep });
  return { reason: ruleReason ? RULE_SKIP_REASONS[ruleReason] : 'Skipped on the last run.' };
}

function statusOf({
  check,
  kind,
  sweep,
  triesAgain,
}: {
  check: CheckKey;
  kind: SweepKind;
  sweep: SweepRow | undefined;
  triesAgain: boolean;
}): CheckStatus {
  const base = { key: check, label: CHECK_LABELS[check], kind };
  if (!sweep) {
    return { ...base, state: 'not-run', reason: `Waiting for the first ${kind} run.`, lastRunAt: null };
  }
  const lastRunAt = (sweep.finishedAt ?? sweep.startedAt).toISOString();
  // Its connection is there again: the next check of this kind is the first one.
  if (sweep.summary?.stopped) return { ...base, state: 'not-run', reason: `Waits for the next ${kind} check.`, lastRunAt: null };
  if (sweep.summary?.checks[check] === 'ran') return { ...base, state: 'ok', reason: null, lastRunAt };
  const gap = gapOf({ check, sweep });
  if (gap) return { ...base, ...gap, lastRunAt };
  return { ...base, state: 'skipped', ...whySkipped({ check, sweep, triesAgain }), lastRunAt };
}

/**
 * Each check's state on the latest finished run of its kind, with the reason in words when it could not run. A check that
 * the account does not use stays in the list, because the page takes the names of its older problems from here.
 */
export function describeChecks({
  latestFinished,
  config,
  triesAgain = false,
}: {
  latestFinished: Partial<Record<SweepKind, SweepRow>>;
  config: Pick<MadisonConfig, 'ruleChecks' | 'enabledChecks'>;
  /** The second try that the last daily check noted still comes (second-check.ts). */
  triesAgain?: boolean;
}): CheckStatus[] {
  return (Object.keys(CHECKS_BY_KIND) as SweepKind[]).flatMap((kind) =>
    CHECKS_BY_KIND[kind].map((check): CheckStatus =>
      usesCheck({ check, config })
        ? statusOf({ check, kind, sweep: latestFinished[kind], triesAgain })
        : { key: check, label: CHECK_LABELS[check], kind, state: 'not-used', reason: 'Not used on this ad account.', lastRunAt: null },
    ),
  );
}

/** Every source the latest finished run of each kind tried and could not read, or not all of, including those no check depends on alone. A status automation that is not there is no failed read: its check says that it is not set up. */
export function describeFailedSources(latestFinished: Partial<Record<SweepKind, SweepRow>>): SourceFailure[] {
  return Object.values(latestFinished).flatMap((sweep) => {
    const missing = missingDaysOf(sweep);
    return [
      ...(Object.keys(sweep.summary?.sources ?? {}) as SourceKey[])
        .filter(
          (source) =>
            source in SOURCE_LABELS &&
            !wasRead({ source, sweep }) &&
            !(source === 'status-events' && gapOf({ check: 'status-flip', sweep })),
        )
        .map((source) => ({ kind: sweep.kind, source, ...whyUnread({ source, sweep }) })),
      ...(missing ? [{ kind: sweep.kind, source: 'campaign-economics' as const, reason: missingDaysText(missing) }] : []),
    ];
  });
}
