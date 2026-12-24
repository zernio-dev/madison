import { createHash } from 'node:crypto';
import { Cron } from 'croner';
import { z } from 'zod';

import { ErrorCodes } from '../../api/error-codes';
import { ApiError } from '../../api/errors';
import { getDb } from '../../db';
import { isWorkspaceDeleted } from '../../db/workspace-deleted';
import { logger } from '../../logger';
import { activeCompanyConfig, activeWorkspaceId } from '../active-workspace';
import { DEFAULT_SCHEDULES } from '../company-defaults';
import { type MadisonConfig, readAccounts } from '../config';
import type { CompanyConfig } from '../company-schema';
import { isTimeZone } from '../format';
import { findRulesSetup } from '../repositories/rules-setup.repository';
import { accountClock } from '../schedule';
import {
  claimCheckSave,
  endCheckSave,
  holdCheckSave,
  markAlertsBehind,
  noteAlertWrites,
  noteSpendWaits,
  readCheckSave,
} from '../repositories/check-save.repository';
import { type AlertPlan, changesAlerts, updateAlert } from '../services/update-own-alerts';
import { ownRulesApis } from '../user-rules/zernio-rules-api';
import type { MadisonDb } from '../types';
import { requireActiveWorkspace } from '../workspace-active';
import { accountsOf, changeWorkspaceSettings, isRaw, previewWorkspaceSettings, type Raw } from '../workspace-settings-write';
import type { AlertChanges, CheckSettings, CheckSettingsSaved, DailyTime, WeeklyTime } from './check-settings-contract';
import { usualSpendIn } from './follow-spend';
import { nextRunsNow } from './next-runs';
import { planAccount } from './plan-account';
import { chosenAccounts, problemOf, readOnlyReason, textOf } from './setup-access';

/**
 * What an owner of a hosted workspace sets for Madison's checks: the times. A self-hosted Madison has them in madison.yaml. The usual
 * daily spend, from which the money limits follow, is Madison's own work (follow-spend.ts).
 *
 * Most checks run as Madison's own alert rules at Zernio, which hold the limits and the time themselves. So a save changes these rules
 * first, and stores the setting last: a save that stopped half way is asked for again, and does what is left (update-own-alerts.ts).
 */

const hour = z.int().min(0).max(23);

const changeSchema = z
  .strictObject({
    times: z
      .strictObject({
        timeZone: z.string().max(64).refine(isTimeZone, { error: 'is not a time zone' }).optional(),
        dailyHour: hour.optional(),
        weekly: z.strictObject({ day: z.int().min(0).max(6), hour }).optional(),
      })
      .optional(),
    // No new setting: the alerts that are behind get the ones that are stored.
    alerts: z.literal(true).optional(),
  })
  .refine(({ times, alerts }) => (times ?? alerts) !== undefined, { error: 'names no setting' });
type Change = z.output<typeof changeSchema>;

const DAILY = /^\d+ (\d+) \* \* \*$/;
const WEEKLY = /^\d+ (\d+) \* \* ([0-7])$/;

function dailyTimeOf(cron: string | null): DailyTime {
  if (cron === null) return 'off';
  const found = DAILY.exec(cron);
  return found ? { hour: Number(found[1]) } : 'own';
}

function weeklyTimeOf(cron: string | null): WeeklyTime {
  if (cron === null) return 'off';
  const found = WEEKLY.exec(cron);
  // A cron has Sunday as 0 and as 7.
  return found ? { hour: Number(found[1]), day: Number(found[2]) % 7 } : 'own';
}

export async function readCheckSettings(now = new Date()): Promise<CheckSettings> {
  const { schedules } = activeCompanyConfig();
  const { behind, spend } = await readCheckSave(getDb(), activeWorkspaceId());
  return {
    spend: chosenAccounts().map((config) => usualSpendIn(config, spend)),
    times: { timeZone: schedules.timeZone, daily: dailyTimeOf(schedules.daily), weekly: weeklyTimeOf(schedules.weekly) },
    nextRuns: nextRunsNow(now),
    alertsBehind: behind,
  };
}

type Schedules = CompanyConfig['schedules'];

const DAY_MS = 86_400_000;

/**
 * The account's time at which its daily rules run: the hour before the daily check reads them, all year. The two zones can change their
 * clocks on other days, so the earliest hour that the check has in a year counts. Null when no daily check runs.
 */
export function rulesTimeFor({
  schedules,
  timeZone,
  now,
}: {
  schedules: Pick<Schedules, 'timeZone' | 'daily'>;
  timeZone: string;
  now: Date;
}): string | null {
  if (schedules.daily === null) return null;
  const cron = new Cron(schedules.daily, { mode: '5-part', timezone: schedules.timeZone });
  const hours = new Set<number>();
  // Every third day: two zones are apart for a week at the least.
  for (let day = 0; day < 366; day += 3) {
    const run = cron.nextRun(new Date(now.getTime() + day * DAY_MS));
    if (run) hours.add(accountClock({ now: run, timeZone }).hour);
  }
  // Around midnight, 23 is before 0.
  const earliest = [...hours].find((one) => [...hours].every((other) => (other - one + 24) % 24 < 12));
  return earliest === undefined ? null : `${String((earliest + 23) % 24).padStart(2, '0')}:00`;
}

const isDefaultDaily = ({ timeZone, daily }: Pick<Schedules, 'timeZone' | 'daily'>) =>
  timeZone === DEFAULT_SCHEDULES.timeZone && daily === DEFAULT_SCHEDULES.daily;

/**
 * `settings` with the time of the daily rules of each account set for its daily check. With the default times, the default counts.
 * `onlyNew`: the accounts that have a time keep it, because their rules at Zernio run at it.
 */
export function withRulesTimes(settings: Raw, { now = new Date(), onlyNew = false }: { now?: Date; onlyNew?: boolean } = {}): Raw {
  const set = isRaw(settings.schedules) ? settings.schedules : {};
  const schedules = {
    timeZone: String(set.timeZone ?? DEFAULT_SCHEDULES.timeZone),
    daily: set.daily === 'off' ? null : String(set.daily ?? DEFAULT_SCHEDULES.daily),
  };
  const accounts = accountsOf(settings).map(({ rulesRunAt, ...account }) => {
    if (onlyNew && rulesRunAt !== undefined) return { ...account, rulesRunAt };
    if (isDefaultDaily(schedules)) return account;
    const at = rulesTimeFor({ schedules, timeZone: String(account.timeZone), now }) ?? rulesRunAt;
    return at ? { ...account, rulesRunAt: at } : account;
  });
  return { ...settings, accounts };
}

function withTimes(settings: Raw, { timeZone, dailyHour, weekly }: NonNullable<Change['times']>): Raw {
  const schedules = {
    ...(isRaw(settings.schedules) ? settings.schedules : {}),
    ...(timeZone !== undefined && { timeZone }),
    // The minutes of the defaults: they keep the daily and the weekly cron apart. The cloud starts a check at the start of its hour.
    ...(dailyHour !== undefined && { daily: `20 ${dailyHour} * * *` }),
    ...(weekly && { weekly: `40 ${weekly.hour} * * ${weekly.day}` }),
  };
  const next = { ...settings, schedules };
  return timeZone === undefined && dailyHour === undefined ? next : withRulesTimes(next);
}

/** `settings` with the change. Every setting that the page does not show stays. */
const withChange =
  ({ times }: Change) =>
  (settings: Raw): Raw =>
    times ? withTimes(settings, times) : settings;

function changeOf(input: unknown): Change {
  const parsed = changeSchema.safeParse(input);
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    throw new ApiError({
      code: ErrorCodes.INVALID_FIELD_VALUE,
      status: 400,
      message: 'Madison cannot use this value. Check it, and save again.',
      param: issue?.path.map(String).join('.') || undefined,
    });
  }
  return parsed.data;
}

const MAKING = () =>
  new ApiError({
    code: ErrorCodes.INVALID_RESOURCE_STATE,
    status: 409,
    message: 'Madison makes its alerts on this ad account now. Try again in a few minutes.',
  });

const SAVING = () =>
  new ApiError({
    code: ErrorCodes.INVALID_RESOURCE_STATE,
    status: 409,
    message: 'These settings are being saved now, here or by another owner. Try again in a few minutes.',
  });

interface AccountPlan extends AlertPlan {
  config: MadisonConfig;
}

const settingsAfter = async (change: (settings: Raw) => Raw) =>
  readAccounts(await previewWorkspaceSettings(change), activeWorkspaceId()).filter(({ enabled }) => enabled);

/**
 * What the change asks of the alerts of each ad account. Zernio is asked only for an account whose alerts would be other ones, and for
 * each account while some alerts are behind.
 */
async function planOf(change: Change): Promise<AccountPlan[]> {
  const db = getDb();
  const { behind, written } = await readCheckSave(db, activeWorkspaceId());
  // Both from the stored settings: another owner may have saved since this request began.
  const [old, next] = [await settingsAfter((settings) => settings), await settingsAfter(withChange(change))];
  const pairs = old.flatMap((before) => {
    const after = next.find(({ customerId }) => customerId === before.customerId);
    return after && (behind || changesAlerts(before, after)) ? [{ before, after }] : [];
  });
  const plans: AccountPlan[] = [];
  for (const { before, after } of pairs) {
    const row = await findRulesSetup(db, after);
    if (row?.lockedUntil && row.lockedUntil > new Date()) throw MAKING();
    try {
      const plan = await planAccount({ before, after, written });
      if (plan) plans.push({ config: after, ...plan });
    } catch (error) {
      if (error instanceof ApiError || isWorkspaceDeleted(error)) throw error;
      logger.warn('[settings] the alerts of an ad account were not read', { customerId: after.customerId, error: textOf(error) });
      throw new ApiError({ code: ErrorCodes.PROVIDER_UNAVAILABLE, message: `Nothing is saved. ${problemOf(error)}` });
    }
  }
  if (plans.some(({ change: steps }) => steps.length > 0)) {
    const why = await readOnlyReason();
    if (why) throw new ApiError({ code: ErrorCodes.INSUFFICIENT_PERMISSIONS, status: 403, message: why });
  }
  return plans;
}

const changesOf = (plans: AccountPlan[]): AlertChanges => ({
  change: plans.flatMap(({ change }) => change.map(({ from }) => from)),
  kept: plans.flatMap(({ kept }) => kept),
  closes: plans.some(({ closes }) => closes),
  refused: plans.flatMap(({ refused }) => refused),
  version: createHash('sha256')
    .update(
      plans
        .flatMap(({ marks }) => Object.entries(marks).map(([ruleId, [, next]]) => `${ruleId}:${next}`))
        .sort()
        .join(' '),
    )
    .digest('hex')
    .slice(0, 20),
});

/** The hold of a save ended before it stored the settings. */
class HoldLost extends Error {}

const TOO_LONG = () =>
  new ApiError({ code: ErrorCodes.PROVIDER_UNAVAILABLE, message: 'The settings are not saved: Zernio took too long. Save again.' });

const OTHER_ALERTS = () =>
  new ApiError({
    code: ErrorCodes.INVALID_RESOURCE_STATE,
    status: 409,
    message: 'The alerts in Zernio changed since the question. Nothing is saved. Save again to see what changes now.',
  });

/** What a save of this change would do with Madison's alerts, before the person saves it. Nothing changes. */
export const previewCheckSettings = async (input: unknown): Promise<AlertChanges> => changesOf(await planOf(changeOf(input)));

/** How long one save holds the workspace. Each change at Zernio holds it again, so a save that stopped lets it go soon. */
const HOLD_MS = 90_000;

/** Changes the alerts one after the other. Gives how many are done: fewer than all when Zernio, or another save, stopped it. */
async function changeAlerts(plans: AccountPlan[], hold: () => Promise<boolean>): Promise<number> {
  const steps = plans.flatMap(({ change, config }) => change.map((step) => ({ step, config })));
  let changed = 0;
  try {
    for (const { step, config } of steps) {
      if (!(await hold())) throw new Error('another save holds the settings');
      await updateAlert({ api: ownRulesApis().api, step });
      changed += 1;
      logger.info('[settings] an alert of Madison follows the settings', { customerId: config.customerId, ruleId: step.ruleId });
    }
  } catch (error) {
    // The hold asks the workspace's database right before each change, which refuses a workspace that is being deleted.
    if (isWorkspaceDeleted(error)) throw error;
    logger.warn('[settings] the change of the alerts stopped', { changed, left: steps.length - changed, error: textOf(error) });
  }
  return changed;
}

/**
 * Changes the alerts, then stores the setting. When Zernio stops, the setting stays as it was, and the answer names what is left. What
 * Madison is about to write is noted first, so the next save knows its own alerts, whatever stopped this one.
 */
export async function saveCheckSettings(input: unknown): Promise<CheckSettingsSaved> {
  await requireActiveWorkspace();
  const { seen, ...asked } = isRaw(input) ? input : {};
  const change = changeOf(asked);
  const db = getDb();
  const workspaceId = activeWorkspaceId();
  let until = await claimCheckSave(db, { workspaceId, now: new Date(), holdMs: HOLD_MS });
  if (!until) throw SAVING();
  let written: Record<string, string[]> | null = null;
  try {
    const plans = await planOf(change);
    const { change: names, kept, version } = changesOf(plans);
    if (seen !== version) throw OTHER_ALERTS();
    const marks: Record<string, string[]> = Object.assign({}, ...plans.map((plan) => plan.marks));
    if (names.length > 0 && !(await noteAlertWrites(db, { workspaceId, until, written: marks }))) throw SAVING();
    // Not `inTime` when the hold was over for a moment: a try that makes alerts can have started then, with the settings before this save.
    const longer = async (on: MadisonDb) => {
      const before = new Date(until!);
      const next = await holdCheckSave(on, { workspaceId, until: until!, now: new Date(), holdMs: HOLD_MS });
      return { next, inTime: next !== null && new Date() < before };
    };
    const changed = await changeAlerts(plans, async () => {
      const { next, inTime } = await longer(db);
      // Also when it came too late: the row has the new time, and this save lets it go at its end.
      until = next ?? until;
      return inTime;
    });
    let saved = changed === names.length;
    if (saved && change.times) {
      // In one transaction with the store: a try that looks for this save meanwhile waits for its end (`isCheckSaveHeld`).
      let next: string | null = null;
      await changeWorkspaceSettings('checks', withChange(change), async (tx) => {
        const held = await longer(tx);
        // The transaction goes back then, and the row keeps the time from before.
        if (!held.inTime) throw new HoldLost();
        next = held.next;
      }).catch((error: unknown) => {
        if (!(error instanceof HoldLost)) throw error;
        if (changed === 0) throw TOO_LONG();
        saved = false;
      });
      until = next ?? until;
    }
    if (saved) written = Object.assign({}, ...plans.map((plan) => plan.final));
    return {
      saved,
      changed,
      old: names.slice(changed),
      kept,
      problem: saved
        ? null
        : changed === names.length
          ? 'The alerts are changed, but the settings are not saved: Zernio took too long.'
          : change.alerts
            ? 'Zernio did not take every change.'
            : 'Zernio did not take every change, so the setting is not saved.',
      settings: { ...(await readCheckSettings()), alertsBehind: !saved },
    };
  } finally {
    // A row that is not let go lets itself go at its time.
    await endCheckSave(db, { workspaceId, until, written }).catch((error: unknown) =>
      logger.warn('[settings] the end of a save is not stored', { error: textOf(error) }),
    );
  }
}

/**
 * An ad account that Madison worked on before is chosen again: it starts with the default settings, and its alerts at Zernio can still
 * have the ones of then. Settings then says so, and an owner brings them together. Not for money limits when the
 * usual spend is Madison's own number: the daily check moves them by itself, and leaves the ones of a person (follow-spend.ts). Never throws: the choice is saved already.
 */
export async function lookForAlertsBehind(customerId: string): Promise<void> {
  try {
    const db = getDb();
    const workspaceId = activeWorkspaceId();
    const config = chosenAccounts().find((account) => account.customerId === customerId);
    if (!config) return;
    const { written, spend } = await readCheckSave(db, workspaceId);
    const plan = await planAccount({ before: config, after: config, written });
    if (!plan || plan.change.length === 0) return;
    const follows = usualSpendIn(config, spend).from === 'account' ? plan.moneyOnly : [];
    if (plan.change.some(({ ruleId }) => !follows.includes(ruleId))) await markAlertsBehind(db, workspaceId);
    // The next daily check then looks at these alerts, also when the spend is the same.
    else await noteSpendWaits(db, workspaceId, customerId);
  } catch (error) {
    logger.warn('[settings] the alerts of the chosen ad account were not compared', { customerId, error: textOf(error) });
  }
}
