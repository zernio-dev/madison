import { z } from 'zod';

import { ErrorCodes } from '../../api/error-codes';
import { ApiError } from '../../api/errors';
import { getDb } from '../../db';
import { logger } from '../../logger';
import type { ZernioApi } from '../../zernio-api/client';
import { activeCompanyConfig, activeWorkspaceId } from '../active-workspace';
import { type MadisonConfig, readAccounts } from '../config';
import { cloudMode } from '../install-mode';
import {
  claimCheckSave,
  endCheckSave,
  holdCheckSave,
  noteAlertWrites,
  noteSpend,
  readCheckSave,
  type SpendNote,
} from '../repositories/check-save.repository';
import { findRulesSetup } from '../repositories/rules-setup.repository';
import { storedRuleSchema } from '../services/sync-rules';
import { markOf } from '../rules/plan-rule-sync';
import { type AlertPlan, changesMoneyOnly, judged } from '../services/update-own-alerts';
import type { MadisonDb } from '../types';
import { ownRulesApis } from '../user-rules/zernio-rules-api';
import { requireActiveWorkspace } from '../workspace-active';
import { accountsOf, changeWorkspaceSettings, previewWorkspaceSettings, type Raw } from '../workspace-settings-write';
import type { UsualSpend } from './check-settings-contract';
import { planAccount } from './plan-account';
import { chosenAccounts, readOnlyReason, textOf } from './setup-access';

/**
 * Madison keeps the usual daily spend of a hosted workspace's ad account (`dailySpend`) by itself, from the account's own spend
 * (usual-spend.ts), after the daily check. The money limits of the checks are shares of it (spend-scale.ts), so Madison's own alerts at
 * Zernio follow. Nobody confirms this, so it does less than a save of a person (check-settings.ts):
 *
 * - only the money limits of an alert change, and only of an alert that Madison made and no person changed;
 * - an alert rule with an open alert stays as it is, because Zernio closes the alerts of a rule that changed. A later daily check tries again;
 * - the new number is stored before the alerts move, and an alert that did not move yet is noted (`waits`): after a stop at any point the next
 *   daily check does the rest;
 * - only when the spend is more than 25% away, and at most once a week.
 *
 * A number that a person set stays until a person clears it. It is one that Madison did not note as its own (`SpendNote`).
 */

const MIN_MOVE = 0.25;
const WEEK_MS = 7 * 86_400_000;
/** Longer than all the calls of one alert take, each with the longest answer of Zernio: no other save comes between them. */
const HOLD_MS = 5 * 60_000;

const withSpend =
  (customerId: string, dailySpend: number) =>
  (settings: Raw): Raw => ({
    ...settings,
    accounts: accountsOf(settings).map((account) => (String(account.customerId) === customerId ? { ...account, dailySpend } : account)),
  });

const storedSpend = (customerId: string): number | undefined =>
  activeCompanyConfig().accounts?.find((account) => account.customerId === customerId)?.dailySpend;

/** Where the number in use comes from: nobody set one, Madison worked it out, or a person set it. */
const sourceOf = (stored: number | undefined, note: SpendNote | undefined): UsualSpend['from'] =>
  stored === undefined ? 'default' : note && (stored === note.amount || stored === note.before) ? 'account' : 'person';

export function usualSpendIn(config: MadisonConfig, notes: Record<string, SpendNote>): UsualSpend {
  const { customerId, dailySpend, currency } = config;
  const from = sourceOf(storedSpend(customerId), notes[customerId]);
  return { customerId, currency, amount: dailySpend, from, waits: from === 'account' && notes[customerId]!.waits };
}

/**
 * An ad account that is chosen again gets the number back that Madison worked out for it: its alerts have the limits of it, and the choice
 * of another account took it out of the settings. One that a person set does not come back, as before.
 */
export async function withNotedSpend(db: MadisonDb, customerId: string): Promise<(settings: Raw) => Raw> {
  const amount = (await readCheckSave(db, activeWorkspaceId())).spend[customerId]?.amount;
  return (settings) => {
    const has = accountsOf(settings).some((account) => String(account.customerId) === customerId && account.dailySpend !== undefined);
    return amount === undefined || has ? settings : withSpend(customerId, amount)(settings);
  };
}

type Step = AlertPlan['change'][number];

const alertsSchema = z.object({ alerts: z.array(z.object({ id: z.string() })) });

/** Whether an alert of the rule is open, or waits for its next check to open. */
async function hasLiveAlert(api: Pick<ZernioApi, 'get'>, ruleId: string): Promise<boolean> {
  for (const state of ['open', 'pending']) {
    const { alerts } = await api.get(`/api/v1/ads/rules/${ruleId}/alerts`, { state, limit: '1' }, alertsSchema);
    if (alerts.length > 0) return true;
  }
  return false;
}

/** What a person can set on a rule and Madison never does: with any of it, the rule is a person's. */
const own = z.unknown().optional();
export const ruleNowSchema = z.object({
  rule: storedRuleSchema.and(
    z.object({
      campaignIds: own,
      groups: own,
      schedule: z.object({ quietHours: own, startsAt: own, endsAt: own }),
      lastRunAt: z.string().nullish(),
      nextRunAt: z.string().nullish(),
    }),
  ),
});
const isSet = (value: unknown): boolean => (Array.isArray(value) ? value.length > 0 : value !== null && value !== undefined);
export const hasPartOfPerson = ({ campaignIds, groups, schedule }: z.infer<typeof ruleNowSchema>['rule']): boolean =>
  [campaignIds, groups, schedule.quietHours, schedule.startsAt, schedule.endsAt].some(isSet);

/**
 * Zernio lists alerts from a copy of its database that can be half a minute behind, and a check may take some minutes. An alert of a check
 * that began this long ago is in the list. `lastRunAt` is the time that the check was planned for. So one gap stays, and Zernio's API does
 * not show it: a check that began over ten minutes late and opened its alert in the last seconds.
 */
const LAST_CHECK_MS = 10 * 60_000;
/** Longer than a change takes that has to be taken back, with a Zernio that answers slowly. */
const NEXT_CHECK_MS = 5 * 60_000;

/** `soon`: only the time of the rule's checks is in the way. `both`: Zernio did not say which limits the rule has now. */
type Move = 'moved' | 'left' | 'waits' | 'soon' | 'both';

/**
 * Changes the limits of one rule, and never closes an alert by it. Zernio closes a live alert at the rule's next check when the rule is
 * another one than the alert was opened by, and an alert opens only at a check. So the rule must have no live alert, no check that may
 * still be under way or not be in the list, and none due before a change can be taken back.
 */
async function moveLimits({ api, step, mark, now }: { api: ZernioApi; step: Step; mark: string; now: () => number }): Promise<Move> {
  const path = `/api/v1/ads/rules/${step.ruleId}`;
  const { rule } = await api.get(path, {}, ruleNowSchema);
  // A person changed it since the plan, or in a part that the plan does not read. Or another part of it is older than this version of
  // Madison: an owner's save brings that up to date, and asks first.
  if (markOf(rule) !== mark || !changesMoneyOnly(rule, step)) return 'left';
  if (hasPartOfPerson(rule)) return 'left';
  if (await hasLiveAlert(api, step.ruleId)) return 'waits';
  if (rule.lastRunAt && now() - Date.parse(rule.lastRunAt) < LAST_CHECK_MS) return 'soon';
  if (rule.nextRunAt && Date.parse(rule.nextRunAt) - now() < NEXT_CHECK_MS) return 'soon';
  // Only what holds the limits: a person can turn the rule off meanwhile, and it stays off.
  const patch = (body: unknown) => api.request({ method: 'PATCH', path, body, schema: z.unknown() });
  try {
    await patch(judged(step.changes));
    // A check that someone started by hand.
    if (!(await hasLiveAlert(api, step.ruleId))) return 'moved';
    await patch(judged(rule));
    return 'waits';
  } catch (error) {
    logger.warn('[usual spend] an alert did not take its new limits', { ruleId: step.ruleId, error: textOf(error) });
    return patch(judged(rule)).then(
      () => 'waits' as const,
      () => 'both' as const,
    );
  }
}

interface Followed {
  moved: number;
  /** Alerts that keep their old limits until a later daily check. */
  waits: number;
  /** Those of them that only wait for the time between two of their checks. */
  soon: number;
  /** Alerts that a person changed, or that are from another version of Madison: they do not follow. */
  left: number;
}

/** Moves the limits of the plan's alerts one after the other. */
async function moveAlerts({
  plan,
  hold,
}: {
  plan: AlertPlan;
  hold: () => Promise<boolean>;
}): Promise<Followed & { written: Record<string, string[]> }> {
  const { api } = ownRulesApis();
  const written = { ...plan.final };
  // One that Zernio does not take on this account now is Madison's as it is.
  const count: Followed = { moved: 0, waits: plan.refused.length, soon: 0, left: 0 };
  for (const step of plan.change) {
    const marks = plan.marks[step.ruleId]!;
    if (!(await hold())) throw new Error('another save holds the settings');
    const move = await moveLimits({ api, step, mark: marks[0]!, now: Date.now }).catch((error: unknown): Move => {
      logger.warn('[usual spend] an alert was not read, so it waits', { ruleId: step.ruleId, error: textOf(error) });
      return 'waits';
    });
    if (move === 'moved') {
      count.moved += 1;
      continue;
    }
    if (move === 'left') count.left += 1;
    else count.waits += 1;
    if (move === 'soon') count.soon += 1;
    // It keeps the mark of its old limits, so that a later check knows it as Madison's.
    written[step.ruleId] = move === 'both' ? marks : marks.slice(0, 1);
  }
  return { ...count, written };
}

/** The number to use now: null when the one in use stays. */
function nextSpend({
  measured,
  stored,
  note,
  now,
}: {
  measured: number | null;
  stored: number | undefined;
  note: SpendNote | undefined;
  now: Date;
}): number | null {
  if (measured === null || measured <= 0 || measured === stored) return null;
  // The first one: until now, the limits were the ones of an account of the default size.
  if (stored === undefined || !note) return measured;
  // A number that was noted and not stored: the last try stopped in between.
  if (stored === note.amount && now.getTime() - note.at.getTime() < WEEK_MS) return null;
  return Math.abs(measured - stored) / stored > MIN_MOVE ? measured : null;
}

/** One save at a time has the alerts of a workspace. Two daily checks of a workspace can end together, so the second one waits for its turn. */
const CLAIM_TRIES = 12;
const CLAIM_WAIT_MS = 10_000;
async function claimInTurn(db: MadisonDb, workspaceId: string, waitUntil: Date | null): Promise<string | null> {
  for (let tries = 1; ; tries += 1) {
    const until = await claimCheckSave(db, { workspaceId, now: new Date(), holdMs: HOLD_MS });
    if (until || tries === CLAIM_TRIES || (waitUntil && Date.now() + CLAIM_WAIT_MS > waitUntil.getTime())) return until;
    await new Promise<void>((resolve) => setTimeout(resolve, CLAIM_WAIT_MS));
  }
}

/**
 * After the daily check of an ad account: takes `measured` as its usual spend when it is another one, and moves the limits of Madison's
 * alerts, also of the ones that waited for an open alert to end. Runs in the workspace of a hosted Madison; elsewhere it does nothing.
 * `again`: some alerts only wait for the time between two of their checks, so a try some minutes later can move them.
 */
export async function followSpend({
  db,
  customerId,
  measured,
  now,
  waitUntil = null,
}: {
  db: MadisonDb;
  customerId: string;
  /** What the account usually spends (usual-spend.ts); null when its numbers do not say it. */
  measured: number | null;
  now: Date;
  /** The message that calls this has no time to wait for another save after this moment. */
  waitUntil?: Date | null;
}): Promise<{ again: boolean }> {
  const nothing = { again: false };
  if (!cloudMode()) return nothing;
  const workspaceId = activeWorkspaceId();
  // From the database: an owner can have changed the settings since the check began.
  const settingsNow = async (change: (settings: Raw) => Raw = (settings) => settings) => {
    const company = await previewWorkspaceSettings(change);
    const config = readAccounts(company, workspaceId).find((account) => account.customerId === customerId && account.enabled);
    return { config, stored: company.accounts?.find((account) => account.customerId === customerId)?.dailySpend };
  };
  const first = await readCheckSave(db, workspaceId);
  const { config, stored } = await settingsNow();
  const note = first.spend[customerId];
  if (!config || sourceOf(stored, note) === 'person') return nothing;
  const next = nextSpend({ measured, stored, note, now });
  const amount = next ?? stored;
  if (amount === undefined || (next === null && !note?.waits)) return nothing;
  // A save of an owner stopped half way: an owner brings the alerts together first (Settings says so).
  if (first.behind) {
    logger.info('[usual spend] waits: some alerts are behind the settings', { customerId });
    return nothing;
  }
  await requireActiveWorkspace();
  const why = await readOnlyReason();
  if (why) {
    logger.info('[usual spend] not changed: Madison may not change alerts in Zernio', { customerId });
    return nothing;
  }

  let until = await claimInTurn(db, workspaceId, waitUntil);
  if (!until) {
    logger.warn('[usual spend] not changed: another save has the alerts of the workspace', { customerId });
    return nothing;
  }
  let written: Record<string, string[]> | null = null;
  try {
    const row = await findRulesSetup(db, config);
    if (row?.lockedUntil && row.lockedUntil > now) return nothing;
    const { config: after } = await settingsNow(withSpend(customerId, amount));
    // Between the first read and the hold, another save can have ended.
    const [again, held] = [await settingsNow(), await readCheckSave(db, workspaceId)];
    if (!after || !again.config || again.stored !== stored || held.behind) return nothing;
    const plan = await planAccount({ db, before: again.config, after, written: held.written });
    const hold = async () => {
      const longer = await holdCheckSave(db, { workspaceId, until: until!, now: new Date(), holdMs: HOLD_MS });
      until = longer ?? until;
      return longer !== null;
    };
    const wanted = plan ? plan.change.length + plan.refused.length : 0;
    // Both marks first: whatever stops this, Madison knows these alerts as its own. Then the number, its note before it: one in the settings
    // that has no note is a person's.
    if (plan && wanted > 0) {
      const marks = { ...plan.final, ...plan.marks };
      if (!(await noteAlertWrites(db, { workspaceId, until, written: marks, behind: false }))) return nothing;
    }
    // A number that was noted and never stored has no week to wait for: the next one may come at once.
    const since = note && stored === note.amount ? note.at : new Date(0);
    const noted = { amount, before: null, at: next === null ? since : now };
    if (next !== null) {
      await noteSpend(db, workspaceId, customerId, { ...noted, before: stored ?? null, waits: wanted > 0 });
      await changeWorkspaceSettings('usual-spend', withSpend(customerId, amount));
    }
    // The number before is of no more use: when a person puts it back, it is theirs.
    await noteSpend(db, workspaceId, customerId, { ...noted, waits: wanted > 0 });
    let done: Followed = { moved: 0, waits: 0, soon: 0, left: 0 };
    if (plan && wanted > 0) {
      ({ written, ...done } = await moveAlerts({ plan, hold }));
      if (done.waits === 0) await noteSpend(db, workspaceId, customerId, { ...noted, waits: false });
    }
    logger.info('[usual spend] in use', { customerId, amount, currency: config.currency, before: stored ?? null, ...done });
    return { again: done.soon > 0 };
  } finally {
    await endCheckSave(db, { workspaceId, until, written, keepsBehind: true }).catch((error: unknown) =>
      logger.warn('[usual spend] the end is not stored', { error: textOf(error) }),
    );
  }
}

/**
 * An owner clears the number that a person set. It stays in use, now as Madison's own, so no alert changes from this click: the next daily
 * check moves it when the account spends another amount.
 */
export async function clearSpend(input: unknown): Promise<void> {
  await requireActiveWorkspace();
  const parsed = z.strictObject({ customerId: z.string().min(1) }).safeParse(input);
  const customerId = parsed.success ? parsed.data.customerId : null;
  if (!customerId || !chosenAccounts().some((account) => account.customerId === customerId))
    throw new ApiError({
      code: ErrorCodes.RESOURCE_NOT_FOUND,
      status: 404,
      message: 'Madison does not work on this ad account any more. Reload the page.',
    });
  const stored = storedSpend(customerId);
  const db = getDb();
  const workspaceId = activeWorkspaceId();
  const { spend } = await readCheckSave(db, workspaceId);
  // A click on an old page: the number is Madison's already, and its note says what is left to do.
  if (stored === undefined || sourceOf(stored, spend[customerId]) !== 'person') return;
  await noteSpend(db, workspaceId, customerId, { amount: stored, before: null, at: new Date(0), waits: false });
}
