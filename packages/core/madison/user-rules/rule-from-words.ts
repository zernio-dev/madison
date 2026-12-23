import type { z } from 'zod';
import { getDb } from '@madison/core/db';
import { logger } from '../../logger';
import { listLatestScorecards } from '../repositories/scorecards.repository';
import { agentBackend } from '../chat/agent-backend';
import {
  conditionLeaves,
  customWindowDays,
  isRankOperator,
  proposedRule,
  type RuleDraft,
  type RuleFromWords,
  type ruleFromWordsSchema,
  type RuleOptions,
} from './contract';
import { accountOf, type Caller, readRuleCatalog } from './manage-rules';
import { ruleOptionsOf } from './rule-options';
import { accountNumbersOf, figuresOf } from './rule-suggestions';

/**
 * A rule from a person's words. The page reads what a rule on the platform can hold (Zernio's catalogue) and the account's numbers,
 * and Madison's agent turns the words into one rule in one short run with no tools (`POST /rules/draft` of madison-agentd; in the cloud, the workspace object). The answer
 * is checked against the catalogue here. Nothing is saved: the page shows the draft in the form, and only the person saves it.
 */

const INVALID = 'Madison could not make a valid rule from these words. Try other words, or fill in the form.';
const round2 = (value: number) => Math.round(value * 100) / 100;

/** What the run reads in place of tools: the account, the options of its platform, and its figures over the last three weeks. */
export function draftContext({
  account,
  options,
  figures,
  period,
}: {
  account: { platform: string; currency: string };
  options: RuleOptions;
  figures: ReturnType<typeof figuresOf>;
  period: { from: string; to: string } | null;
}): Record<string, unknown> {
  return {
    platform: account.platform,
    currency: account.currency,
    every: options.every,
    levels: options.levels.map(({ level, metrics, windows, compareTo, compareWindows, changes, operators }) => ({
      level,
      metrics,
      windows,
      compareTo: compareWindows ? [...compareTo, 'a window from windows'] : compareTo,
      // propose_rule writes comparisons only: no ranks.
      operators: operators.filter((op) => !isRankOperator(op)),
      changes,
    })),
    figures: Object.fromEntries(Object.entries(figures.values).map(([figure, value]) => [figure, round2(value)])),
    figuresNote: {
      period: period ? `${period.from} to ${period.to}` : null,
      campaignDailySpend: 'median daily spend of a campaign that spent, in the currency',
      cpa: 'cost per conversion, in the currency',
      cpc: 'cost per click, in the currency',
      ctr: 'click rate, in percent',
      missing: figures.missing,
    },
  };
}

/** Null when the platform's catalogue holds all of the draft, else why not in one sentence for the person. */
export function catalogProblem(draft: RuleDraft, options: RuleOptions): string | null {
  const level = options.levels.find((one) => one.level === draft.level);
  if (!level) return `A rule on ${draft.level.replace('_', ' ')}s cannot send an alert on this platform.`;
  if (draft.every !== null && options.every.length > 0 && !options.every.includes(draft.every))
    return `Zernio does not check every ${draft.every}. It checks every ${options.every.join(', ')}.`;
  const isWindow = (window: string) => level.windows.includes(window) || (level.customWindows && customWindowDays(window) !== null);
  for (const { metric, window, op, compareTo } of conditionLeaves(draft.conditions)) {
    if (!level.metrics.includes(metric)) return `Madison cannot watch ${metric} on this platform.`;
    if (!isWindow(window)) return `Zernio has no window ${window} for ${metric}.`;
    if (!level.operators.includes(op)) return `Zernio cannot compare ${metric} with ${op}.`;
    if (compareTo !== undefined && !(level.compareTo as string[]).includes(compareTo) && !(level.compareWindows && isWindow(compareTo)))
      return `Zernio cannot compare ${metric} with ${compareTo.replaceAll('_', ' ')} here.`;
  }
  if (draft.change && !level.changes.includes(draft.change.step.type)) return 'Zernio cannot make this change at this level.';
  return null;
}

/** The draft of the words, or one line that says why there is none. Reads only; saves nothing. */
export async function draftRuleFromWords({
  caller,
  input: { customerId, text },
}: {
  caller: Caller;
  input: z.infer<typeof ruleFromWordsSchema>;
}): Promise<RuleFromWords> {
  const account = accountOf({ workspaceId: caller.workspaceId, customerId });
  const [catalog, scorecards] = await Promise.all([
    readRuleCatalog(),
    listLatestScorecards(getDb(), { workspaceId: caller.workspaceId, customerId: account.customerId }),
  ]);
  const options = ruleOptionsOf({ catalog, platform: account.platform });
  const numbers = accountNumbersOf(scorecards);
  const context = draftContext({
    account,
    options,
    figures: figuresOf(numbers),
    period: numbers && { from: numbers.from, to: numbers.to },
  });
  const answer = await agentBackend().draftRule({ text, userEmail: caller.email, customerId: account.customerId, context });
  if (answer.rule === null) return { draft: null, why: null, problem: answer.problem };
  const proposal = proposedRule({ ...answer.rule, customerId: account.customerId });
  if (!proposal) {
    logger.warn('[user-rules] a rule from words that the form cannot open', { customerId: account.customerId });
    return { draft: null, why: null, problem: INVALID };
  }
  const problem = catalogProblem(proposal.draft, options);
  if (problem) return { draft: null, why: null, problem };
  logger.info('[user-rules] a rule from words was drafted', { customerId: account.customerId, by: caller.email });
  return { draft: proposal.draft, why: proposal.why, problem: null };
}
