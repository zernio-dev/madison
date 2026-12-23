import { createHash } from 'node:crypto';
import { z } from 'zod';

import type { ZernioApi } from '../../zernio-api/client';
import type { MadisonConfig } from '../config';
import { logger } from '../../logger';
import { noteMadeAlerts } from '../repositories/check-save.repository';
import { findOwnRuleIds, type RuleIds } from '../repositories/own-rules.repository';
import { checkOf, madisonRules } from '../rules/definitions';
import { canonical, comparable, planRuleSync, type RuleSyncStep, sameJson, type StoredRule } from '../rules/plan-rule-sync';
import type { MadisonDb } from '../types';
import { readStoredRules, splitRefused } from './sync-rules';

/**
 * A change of an account's settings (its usual daily spend, the time of its daily checks) on Madison's own alert rules at Zernio. A rule
 * follows only while no person changed it: it equals what Madison made from the settings before, or what Madison noted that it wrote
 * (`written`, repositories/check-save.repository.ts). Such a rule only notifies, so a rule that changes ads never gets here, and neither
 * does a rule that a person made (it is not in `ownIds`).
 */

type Update = Extract<RuleSyncStep, { kind: 'update' }>;
type Body = Parameters<typeof comparable>[0] & { name: string };

export interface AlertPlan {
  /** The rules to change, each with its new body. */
  change: Update[];
  /** The names of the rules that a person changed: they stay as they are. */
  kept: string[];
  /** The rules that Zernio does not take on this ad account now (it keeps no hourly numbers for it): they stay as they are. */
  refused: string[];
  /** The marks of each rule to change: as it is now, and as it will be. */
  marks: Record<string, string[]>;
  /**
   * The marks to keep when the save is done, of every own rule: the one version that is Madison's then, or none for a rule that a person
   * changed. An older mark that stays would give Madison a rule that a person puts back to that version.
   */
  final: Record<string, string[]>;
  /** The rules to change (ids) of which only money limits change. */
  moneyOnly: string[];
  /** The change is of what an alert looks for, not only of its time: Zernio then closes its open alerts. */
  closes: boolean;
}

/** One version of a rule, its name included, in a few characters. */
export const markOf = (rule: Body): string =>
  createHash('sha256')
    .update(JSON.stringify(canonical({ ...comparable(rule), name: rule.name })))
    .digest('hex')
    .slice(0, 20);

/** `value` without the amounts of its spend conditions: two rules that are equal then differ in their money limits only. */
function withoutAmounts(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutAmounts);
  if (typeof value !== 'object' || value === null) return value;
  const entries = Object.entries(value);
  // A multiple of the usual spend, or of another period, is no amount.
  const isAmount = 'metric' in value && value.metric === 'spend' && !('compareTo' in value && value.compareTo);
  return Object.fromEntries(entries.map(([key, item]) => [key, isAmount && key === 'value' ? null : withoutAmounts(item)]));
}

export const judged = ({ conditions, lifecycle }: Pick<StoredRule, 'conditions' | 'lifecycle'>) => ({ conditions, lifecycle });
const unjudged = (rule: Parameters<typeof comparable>[0]) => ({ ...comparable(rule), conditions: null, lifecycle: null });

/** The step changes money limits and nothing else: not its time, not its name, not whether it is on. */
export const changesMoneyOnly = (rule: StoredRule, { changes, name }: Update): boolean =>
  rule.name === name &&
  sameJson(unjudged(rule), unjudged(changes)) &&
  sameJson(withoutAmounts(judged(rule)), withoutAmounts(judged(changes)));

/** Whether the change of the settings asks for another rule at all. When not, nobody has to ask Zernio. */
export const changesAlerts = (before: MadisonConfig, after: MadisonConfig): boolean => !sameJson(madisonRules(before), madisonRules(after));

const withoutTime = (rule: Body) => ({ ...comparable(rule), times: null, everyMinutes: null });
const closesAlerts = (change: Update[], stored: StoredRule[]): boolean =>
  change.some((step) => {
    const rule = stored.find(({ id }) => id === step.ruleId);
    return rule !== undefined && !sameJson(withoutTime(rule), withoutTime(step.changes));
  });

/** A rule that equals its new definition already needs nothing, so the same change can be asked for again after a stop half way. */
export function planAlerts({
  before,
  after,
  stored,
  ownIds,
  written,
}: {
  before: MadisonConfig;
  after: MadisonConfig;
  stored: StoredRule[];
  ownIds: RuleIds;
  written: Record<string, string[]>;
}): AlertPlan {
  const stepsFor = (config: MadisonConfig) => planRuleSync({ definitions: madisonRules(config), stored, ownIds });
  const rules = new Map(stored.map((rule) => [rule.id, rule]));
  const wanted = new Map(madisonRules(before).map(({ body }) => [body.name, body]));
  // Another name counts too: the update would write Madison's name over it.
  const differs = new Set(stepsFor(before).flatMap((step) => (step.kind === 'update' || step.kind === 'rename' ? [step.ruleId] : [])));
  const plan: AlertPlan = { change: [], kept: [], refused: [], marks: {}, final: {}, moneyOnly: [], closes: false };
  // Without a step a rule is Madison's when it is right already, or when it is as Madison wrote it.
  const right = new Set(madisonRules(after).map(({ body }) => markOf(body)));
  for (const rule of stored) {
    if (!(rule.id in ownIds)) continue;
    const mark = markOf(rule);
    plan.final[rule.id] = right.has(mark) || written[rule.id]?.includes(mark) ? [mark] : [];
  }
  for (const step of stepsFor(after)) {
    const rule = step.kind === 'update' && rules.get(step.ruleId);
    if (!rule) continue;
    const mark = markOf(rule);
    if (!differs.has(rule.id) || written[rule.id]?.includes(mark)) {
      plan.change.push(step);
      if (changesMoneyOnly(rule, step)) plan.moneyOnly.push(rule.id);
      plan.marks[rule.id] = [mark, markOf(step.changes)];
      plan.final[rule.id] = [markOf(step.changes)];
      continue;
    }
    // A rule that this change does not ask anything of is not named.
    const old = wanted.get(step.name);
    if (!old || markOf(old) !== markOf(step.changes)) plan.kept.push(step.from);
  }
  return { ...plan, closes: closesAlerts(plan.change, stored) };
}

export async function readAlertPlan({
  api,
  ...input
}: {
  before: MadisonConfig;
  after: MadisonConfig;
  ownIds: RuleIds;
  written: Record<string, string[]>;
  api: Pick<ZernioApi, 'get'>;
}): Promise<AlertPlan> {
  const config = input.after;
  const stored = await readStoredRules({ config, api });
  const plan = planAlerts({ ...input, stored });
  // One refusal would stop every save at the same alert.
  const { refused } = await splitRefused({ config, api, steps: plan.change });
  if (refused.length === 0) return plan;
  const change = plan.change.filter((step) => !refused.includes(step));
  const marks = Object.fromEntries(change.map(({ ruleId }) => [ruleId, plan.marks[ruleId]!]));
  const left = plan.change.filter((step) => refused.includes(step));
  // It is Madison's as it is: the next save tries it again.
  const final = { ...plan.final, ...Object.fromEntries(left.map(({ ruleId }) => [ruleId, [plan.marks[ruleId]![0]!]])) };
  return { ...plan, change, marks, final, refused: left.map(({ from }) => from), closes: closesAlerts(change, stored) };
}

/**
 * Notes what Madison made its alerts of an ad account from: after it made them, and before the settings of the account go away (another
 * ad account is chosen). Without it, an account that is chosen again has alerts that look changed by a person. It asks Zernio nothing: an
 * alert that a person changed does not fit its mark. `only`: the alerts of these checks. Never throws.
 */
export async function noteOwnAlerts(db: MadisonDb, config: MadisonConfig, only?: ReadonlySet<string>): Promise<void> {
  const { workspaceId, customerId } = config;
  try {
    const ownIds = (await findOwnRuleIds(db, { workspaceId, customerId })) ?? {};
    const made = new Map(madisonRules(config).map((rule) => [checkOf(rule), markOf(rule.body)]));
    const written = Object.fromEntries(
      Object.entries(ownIds).flatMap(([ruleId, check]) =>
        made.has(check) && (!only || only.has(check)) ? [[ruleId, [made.get(check)!]]] : [],
      ),
    );
    if (Object.keys(written).length > 0) await noteMadeAlerts(db, workspaceId, written);
  } catch (error) {
    logger.warn('[settings] what Madison made its alerts from is not noted', {
      customerId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export const updateAlert = ({ api, step }: { api: Pick<ZernioApi, 'request'>; step: Update }): Promise<unknown> =>
  api.request({ method: 'PATCH', path: `/api/v1/ads/rules/${step.ruleId}`, body: step.changes, schema: z.unknown() });
