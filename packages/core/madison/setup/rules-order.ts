import { getDb } from '../../db';
import { logger } from '../../logger';
import type { MadisonConfig, MadisonPlatform } from '../config';
import { cloudMode } from '../install-mode';
import type { IsElsewhere } from '../services/lost-alerts';
import { requestSweep } from '../services/request-sweep';
import { queueFirstCheck } from '../services/sweep-queue';
import { lookForAlertsBehind } from './check-settings';
import type { RulesFollowUp, RulesOrder } from './rules-queue';
import { wasSetupDone } from './setup-done';
import { readRulesStatus, type RulesLog, takeRulesTry } from './setup-rules';

/**
 * Asks for one hourly check of an ad account whose rules were just made. Before the end of the set-up it asks for none: the last press
 * starts one that sees them (`startFirstChecks`). In the cloud a check that ended in this hour did not see them, and one more runs. Never throws.
 */
async function checkNewRules({ platform, customerId }: { platform: MadisonPlatform; customerId: string }): Promise<void> {
  try {
    const made = (await readRulesStatus()).some((rules) => rules.customerId === customerId && rules.state === 'ready');
    if (!made || !(await wasSetupDone())) return;
    if (cloudMode()) await queueFirstCheck({ platform, customerId });
    else await requestSweep({ kind: 'hourly', platform });
  } catch (error) {
    logger.warn('[setup] no check started for the new rules: the next hour runs it', { platform, error: String(error) });
  }
}

/** What follows the alerts that a press asked for. Never throws. */
export async function followUpRules(
  { platform, customerId }: { platform: MadisonPlatform; customerId: string },
  { isNew, check }: RulesFollowUp,
): Promise<void> {
  if (isNew) await lookForAlertsBehind(customerId);
  if (check) await checkNewRules({ platform, customerId });
}

/**
 * The consumer's side of an order: one try, as after a choice on an own server. `held`: another try has the ad account now, or one that
 * stopped with its process had it a moment ago, or a save of the settings runs, so the order comes again later. The same order twice makes
 * nothing the second time. `config` names the ad account: the try reads its settings again. Runs in the workspace, where `getDb()` keeps
 * each statement in a short transaction of its own.
 */
export async function runRulesOrder({
  order,
  config,
  log,
  isElsewhere,
}: {
  order: Pick<RulesOrder, 'picked' | 'usualOn' | 'isNew' | 'check'>;
  config: MadisonConfig;
  log: RulesLog;
  isElsewhere?: IsElsewhere;
}): Promise<'done' | 'held'> {
  const { picked, usualOn } = order;
  const run = await takeRulesTry({ db: getDb(), config, picked, usualOn, log, isElsewhere });
  if (!run) return 'held';
  // It was slower than its hold: the order comes again, and finds what this try made.
  if ((await run()) === 'lost') return 'held';
  await followUpRules(config, order);
  return 'done';
}
