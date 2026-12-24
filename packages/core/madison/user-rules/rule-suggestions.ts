import { setTimeout as sleep } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import type { z } from 'zod';
import { getDb } from '@madison/core/db';
import { ErrorCodes } from '../../api/error-codes';
import { ApiError } from '../../api/errors';
import { logger } from '../../logger';
import { formatAmount } from '../format';
import { covers, type CheckShape } from './starter-cover';
import type { MadisonConfig } from '../config';
import { findDeniedSuggestions, insertDeniedSuggestion } from '../repositories/rule-suggestion-denials.repository';
import { listLatestScorecards } from '../repositories/scorecards.repository';
import type { ScorecardRow } from '../types';
import { type Automation, automationSchema, toUserRule } from './automation-body';
import {
  earlierCopy,
  NO_SCOPE,
  type RuleCondition,
  ruleDraftSchema,
  type RuleOptions,
  type ruleSuggestionDecisionSchema,
  type RuleSuggestion,
  type RuleSuggestions,
  type UserRule,
} from './contract';
import {
  accountOf,
  accountsOf,
  createUserRule,
  readAccess,
  readKnownRulesByAccount,
  readRuleCatalog,
  refused,
  type WritingCaller,
} from './manage-rules';
import { adAccountNames } from '../setup/ad-account-list';
import { ruleOptionsOf } from './rule-options';
import { zernioRulesApi } from './zernio-rules-api';
import { type AccountFigure, type StarterCondition, type StarterRule, STARTER_RULES } from './starter-rules';

/**
 * The starter rules (starter-rules.ts) as suggestions for each ad account, with limits from the account's own numbers. Nothing here
 * writes a rule by itself: an accept is a click of a person, and it saves the rule through `createUserRule`, the path of the form.
 */

/** Days of a scorecard's three weeks (`w0`, `w1`, `w2`): the period the limits come from. */
const PERIOD_DAYS = 21;
/** Under these counts in the period, a figure is noise: the rule keeps its safe default and says so. */
const MIN_CONVERSIONS = 10;
const MIN_CLICKS = 100;
const MIN_IMPRESSIONS = 1000;

/** The account's numbers over the period: the sums of its campaigns, and the median daily spend of a campaign that spent. */
export interface AccountNumbers {
  from: string;
  to: string;
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
  campaignDailySpend: number;
}

const dayBefore = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

/** The numbers of the newest scorecards of the account (the ones the Monitoring page shows); null when Madison has none yet. */
export function accountNumbersOf(rows: readonly ScorecardRow[]): AccountNumbers | null {
  const to = rows.reduce<string | null>((newest, { date }) => (newest === null || date > newest ? date : newest), null);
  if (to === null) return null;
  const campaigns = rows
    .filter(({ date }) => date === to)
    .map(({ windows: { w0, w1, w2 } }) => ({
      spend: w0.spend + w1.spend + w2.spend,
      impressions: w0.impressions + w1.impressions + w2.impressions,
      clicks: w0.clicks + w1.clicks + w2.clicks,
      conversions: w0.conversions + w1.conversions + w2.conversions,
    }));
  const sum = (key: 'spend' | 'impressions' | 'clicks' | 'conversions') => campaigns.reduce((total, one) => total + one[key], 0);
  const spending = campaigns.filter(({ spend }) => spend > 0).map(({ spend }) => spend / PERIOD_DAYS);
  return {
    from: dayBefore(to, PERIOD_DAYS - 1),
    to,
    spend: sum('spend'),
    impressions: sum('impressions'),
    clicks: sum('clicks'),
    conversions: sum('conversions'),
    campaignDailySpend: spending.length ? median(spending) : 0,
  };
}

const dayLabel = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const periodOf = (numbers: AccountNumbers | null) =>
  numbers ? `from ${dayLabel(numbers.from)} to ${dayLabel(numbers.to)}` : 'of this account';
const round2 = (value: number) => Math.round(value * 100) / 100;
const plain = (value: number) => value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** How each figure reads: money in the account's currency, the click rate in percent (Zernio's `ctr` is a percentage). */
const FIGURE_UNIT: Record<AccountFigure, 'money' | 'percent'> = {
  campaignDailySpend: 'money',
  cpa: 'money',
  cpc: 'money',
  ctr: 'percent',
};
const shown = (figure: AccountFigure, value: number, currency: string) =>
  FIGURE_UNIT[figure] === 'money' ? formatAmount({ value, currency }) : `${plain(value)}%`;

/** The figures of the account, and for each one it lacks, the reason in one sentence. */
export function figuresOf(numbers: AccountNumbers | null): {
  values: Partial<Record<AccountFigure, number>>;
  missing: Record<AccountFigure, string>;
} {
  const none = 'Madison has no numbers for this account yet.';
  if (!numbers) return { values: {}, missing: { campaignDailySpend: none, cpa: none, cpc: none, ctr: none } };
  const { from, to, spend, impressions, clicks, conversions, campaignDailySpend } = numbers;
  const period = `from ${dayLabel(from)} to ${dayLabel(to)}`;
  const few = (count: number, what: string) => `Only ${count.toLocaleString('en-US')} ${what} ${period}, too few to fit a limit.`;
  const noSpend = `No spend ${period}.`;
  const entries: Array<[AccountFigure, number | null, string]> = [
    ['campaignDailySpend', campaignDailySpend > 0 ? campaignDailySpend : null, noSpend],
    [
      'cpa',
      conversions >= MIN_CONVERSIONS && spend > 0 ? spend / conversions : null,
      spend > 0 ? few(conversions, 'conversions') : noSpend,
    ],
    ['cpc', clicks >= MIN_CLICKS && spend > 0 ? spend / clicks : null, spend > 0 ? few(clicks, 'clicks') : noSpend],
    [
      'ctr',
      impressions >= MIN_IMPRESSIONS && clicks > 0 ? (clicks / impressions) * 100 : null,
      impressions >= MIN_IMPRESSIONS ? `No clicks ${period}.` : few(impressions, 'impressions'),
    ],
  ];
  const values: Partial<Record<AccountFigure, number>> = {};
  const missing = {} as Record<AccountFigure, string>;
  for (const [figure, value, reason] of entries) {
    if (value === null) missing[figure] = reason;
    else values[figure] = value;
  }
  return { values, missing };
}

/** Every condition the rule can hold, its fallbacks included. */
const everyCondition = (rule: StarterRule): Array<Omit<StarterCondition, 'value'>> =>
  rule.conditions.flatMap((condition) =>
    'fit' in condition ? [condition, ...(condition.fallback ? [condition.fallback] : [])] : [condition],
  );

/** Whether the platform's catalogue holds all of the rule: its level and schedule, and each metric, window, comparison and operator. */
export function fitsCatalog(rule: StarterRule, options: RuleOptions): boolean {
  const level = options.levels.find((one) => one.level === rule.level);
  if (!level || !options.every.includes(rule.every)) return false;
  return everyCondition(rule).every(
    ({ metric, window, op, compareTo }) =>
      level.metrics.includes(metric) &&
      level.windows.includes(window) &&
      level.operators.includes(op) &&
      (compareTo === undefined || (level.compareTo as string[]).includes(compareTo)),
  );
}

const asCondition = ({ metric, window, op, value, compareTo }: StarterCondition): RuleCondition =>
  compareTo === undefined ? { metric, window, op, value } : { metric, window, op, value, compareTo };

/** The rule for this account: its limits from the figures, its line, and the draft that the form would save. Null when it does not fit. */
export function suggestionOf({
  rule,
  account,
  numbers,
}: {
  rule: StarterRule;
  account: Pick<MadisonConfig, 'customerId' | 'platform' | 'currency'>;
  numbers: AccountNumbers | null;
}): RuleSuggestion | null {
  const { values, missing } = figuresOf(numbers);
  if (rule.needs && values[rule.needs] === undefined) return null;
  let fitted: { figure: AccountFigure; value: number; limit: number } | null = null;
  let reason: string | null = null;
  let unfit = false;
  const conditions = rule.conditions.flatMap((condition): RuleCondition[] => {
    if (!('fit' in condition)) return [asCondition(condition)];
    const { figure, times } = condition.fit;
    const value = values[figure];
    const limit = value === undefined ? 0 : round2(value * times);
    // A limit that rounds to 0 would never or always match: it is no limit.
    if (value === undefined || limit <= 0) {
      reason = value === undefined ? missing[figure] : `The numbers ${periodOf(numbers)} are too small to fit a limit.`;
      // An extra is built on its figure: without a limit from it, it is not suggested at all.
      if (figure === rule.needs) unfit = true;
      return condition.fallback ? [asCondition(condition.fallback)] : [];
    }
    fitted = { figure, value, limit };
    return [{ metric: condition.metric, window: condition.window, op: condition.op, value: limit }];
  });
  if (unfit) return null;
  const draft = ruleDraftSchema.safeParse({
    customerId: account.customerId,
    name: rule.name,
    level: rule.level,
    every: rule.every,
    times: [],
    scope: { ...NO_SCOPE },
    quietHours: null,
    filters: [],
    match: 'all',
    conditions,
    confirmChecks: 1,
    change: null,
  });
  if (!draft.success) return null;
  const why = whyOf({ rule, fitted, reason, numbers, currency: account.currency });
  return {
    id: `${account.customerId}:${rule.key}`,
    key: rule.key,
    customerId: account.customerId,
    platform: account.platform,
    name: rule.name,
    why,
    draft: draft.data,
  };
}

function whyOf({
  rule,
  fitted,
  reason,
  numbers,
  currency,
}: {
  rule: StarterRule;
  fitted: { figure: AccountFigure; value: number; limit: number } | null;
  reason: string | null;
  numbers: AccountNumbers | null;
  currency: string;
}): string {
  if (reason !== null) return [reason, rule.fallbackWhy].filter(Boolean).join(' ');
  if (!fitted || !numbers) return rule.why;
  const { figure, value, limit } = fitted;
  return rule.why
    .replace('{figure}', shown(figure, value, currency))
    .replace('{limit}', shown(figure, limit, currency))
    .replace('{from}', dayLabel(numbers.from))
    .replace('{to}', dayLabel(numbers.to));
}

/**
 * The suggestions of one account. A starter rule is left out when the platform's catalogue cannot hold it, when an active check of
 * Madison's on the account already watches the same thing (`covers`, starter-cover.ts), when the account already has the same rule, or
 * when a person denied it.
 */
export function suggestionsFor({
  account,
  options,
  numbers,
  ownChecks,
  rules,
  denied,
  starters = STARTER_RULES,
}: {
  account: Pick<MadisonConfig, 'customerId' | 'platform' | 'currency'>;
  options: RuleOptions;
  numbers: AccountNumbers | null;
  ownChecks: readonly CheckShape[];
  rules: readonly UserRule[];
  denied: ReadonlySet<string>;
  starters?: readonly StarterRule[];
}): RuleSuggestion[] {
  return starters.flatMap((rule) => {
    if (denied.has(rule.key) || ownChecks.some((check) => covers({ starter: rule, check })) || !fitsCatalog(rule, options)) return [];
    const suggestion = suggestionOf({ rule, account, numbers });
    return suggestion && !earlierCopy({ draft: suggestion.draft, rules }) ? [suggestion] : [];
  });
}

// A paused check watches nothing: a starter rule on the same thing is still worth suggesting.
const activeChecksOf = (own: readonly Automation[]): CheckShape[] =>
  own
    .filter(({ status }) => status === 'active')
    .map(({ subjects, conditions }) => ({ level: subjects.each, conditions, filters: subjects.filters }));

/**
 * One id per suggestion and state of the account, in the shape of a UUID, for `createUserRule`'s Idempotency-Key. The state is every
 * rule of the person on the account, with its version: two accepts that read the same state at once send one key and make one rule.
 * An edit of a rule changes the state, so a later accept is a new request. A delete can bring the state back as it was: then Zernio
 * replays its first answer, a rule that is gone, and `decideRuleSuggestion` asks again with the gone rule in `gone`.
 */
function suggestionRequestId({
  workspaceId,
  id,
  rules,
  gone,
}: {
  workspaceId: string;
  id: string;
  rules: readonly Automation[];
  gone: readonly string[];
}): string {
  const state = rules.map(({ id: ruleId, version }) => `${ruleId}@${version}`).sort();
  const hex = createHash('sha256')
    .update(JSON.stringify(['rule-suggestion', workspaceId, id, state, gone]))
    .digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Zernio keeps the answer to a request for a day: this many replays of deleted rules in that day, and an accept gives up. */
const MAX_REPLAYS = 5;

/** Zernio's reads can come from a copy of its database up to 3 seconds behind: a rule made just now may not be there yet. */
const COPY_LAG_MS = 4000;

const isGone = (error: unknown) => error instanceof ApiError && error.code === ErrorCodes.RESOURCE_NOT_FOUND;

/**
 * False only when Zernio says twice, a copy's lag apart, that the rule is not there. Any other failure of a read counts as there: a
 * second rule is the worse mistake.
 */
async function stillInZernio(ruleId: string): Promise<boolean> {
  const read = () => zernioRulesApi()({ method: 'GET', path: `/automations/${ruleId}`, schema: automationSchema });
  for (const wait of [0, COPY_LAG_MS]) {
    if (wait) await sleep(wait);
    try {
      await read();
      return true;
    } catch (error) {
      if (!isGone(error)) return true;
    }
  }
  return false;
}

/** The suggestions, and the person's rules of each account, from one read. */
async function readSuggestions({ workspaceId }: { workspaceId: string }) {
  const [catalog, { accounts: byAccount, unread }, denied, access] = await Promise.all([
    readRuleCatalog(),
    readKnownRulesByAccount({ workspaceId }),
    findDeniedSuggestions(getDb(), { workspaceId }),
    readAccess(),
  ]);
  const items = await Promise.all(
    byAccount.map(async ({ account, people, own }) =>
      suggestionsFor({
        account,
        options: ruleOptionsOf({ catalog, platform: account.platform }),
        numbers: accountNumbersOf(await listLatestScorecards(getDb(), { workspaceId, customerId: account.customerId })),
        ownChecks: activeChecksOf(own),
        rules: people.map((automation) => toUserRule({ automation, account })),
        denied: denied.get(account.customerId) ?? new Set(),
      }),
    ),
  );
  // A rule that Madison cannot read can be this one already.
  const page = {
    items: items.flat().filter(({ name }) => !unread.includes(name)),
    canWrite: access.canWrite,
    readOnlyBecause: access.readOnlyBecause,
  };
  return {
    page,
    accounts: byAccount.map(({ account }) => account),
    rulesOf: new Map(byAccount.map(({ account, people }) => [account.customerId, people])),
  };
}

/** The suggestions of every account the sweeps read whose own checks Madison knows, and whether the key can save them. */
export async function listRuleSuggestions({ workspaceId }: { workspaceId: string }): Promise<RuleSuggestions> {
  // The names are asked for next to the rules, not after them. This never fails.
  const asked = adAccountNames(accountsOf(workspaceId));
  const { page, accounts } = await readSuggestions({ workspaceId });
  const shown = accounts.filter(({ customerId }) => page.items.some((item) => item.customerId === customerId));
  const names = await asked;
  return {
    ...page,
    accounts: shown.map(({ customerId, platform }) => ({ customerId, platform, name: names.get(customerId) ?? null })),
  };
}

/**
 * A click on a suggestion. Accept builds the suggestions again, so it saves only one that is still offered, with the limits of now, and
 * turned on, as the form saves a rule that only alerts. Deny stores the denial: the suggestion does not come back on this account.
 */
export async function decideRuleSuggestion({
  caller,
  input: { customerId, key, decision, requestId },
}: {
  caller: WritingCaller;
  input: z.infer<typeof ruleSuggestionDecisionSchema>;
}): Promise<{ rule: UserRule | null }> {
  const account = accountOf({ workspaceId: caller.workspaceId, customerId });
  if (decision === 'deny') {
    if (!STARTER_RULES.some((rule) => rule.key === key))
      throw new ApiError({ code: ErrorCodes.INVALID_FIELD_VALUE, message: 'Madison has no such suggestion', param: 'key' });
    await insertDeniedSuggestion(getDb(), { workspaceId: caller.workspaceId, customerId: account.customerId, key, deniedBy: caller.email });
    logger.info('[user-rules] a person denied a suggested rule', { customerId: account.customerId, key, by: caller.email });
    return { rule: null };
  }
  const {
    page: { items },
    rulesOf,
  } = await readSuggestions({ workspaceId: caller.workspaceId });
  const suggestion = items.find((item) => item.customerId === account.customerId && item.key === key);
  if (!suggestion) throw refused('This suggestion is no longer offered: it was saved, denied, or no longer fits the account.');
  // Two accepts of the same suggestion at once (two tabs, an agent that retries) make one rule: Zernio's Idempotency-Key comes from
  // the suggestion and the account's rules, not from the click (`suggestionRequestId`). The click's own id only names it in the log.
  logger.info('[user-rules] a person accepted a suggested rule', { customerId: account.customerId, key, requestId, by: caller.email });
  const rules = rulesOf.get(account.customerId) ?? [];
  const gone: string[] = [];
  for (let attempt = 0; attempt < MAX_REPLAYS; attempt++) {
    const requestId = suggestionRequestId({ workspaceId: caller.workspaceId, id: suggestion.id, rules, gone });
    const answer = { replayed: false };
    const rule = await createUserRule({
      caller,
      input: { requestId, active: true, draft: suggestion.draft },
      replayed: (yes) => (answer.replayed = yes),
    }).catch((error: unknown) => {
      // Zernio is still saving the same request from another click.
      if (error instanceof ApiError && error.status === 409 && /already in progress|being processed/i.test(error.message))
        throw refused('This rule is being saved from another click. Look at the list in a moment.');
      throw error;
    });
    // Only a replayed answer can name a rule that was deleted since: a new rule is not read back.
    if (!answer.replayed || (await stillInZernio(rule.id))) return { rule };
    // Zernio replayed the answer of an earlier accept, and that rule was deleted since: ask again, as a new request.
    gone.push(rule.id);
  }
  throw refused('Zernio did not make the rule. Try again tomorrow.');
}
