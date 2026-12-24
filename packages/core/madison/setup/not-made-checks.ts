import { findOwnRuleIds } from '../repositories/own-rules.repository';
import { findRulesSetup } from '../repositories/rules-setup.repository';
import { checkOf, madisonRules, makesNow } from '../rules/definitions';
import type { CheckKey, MadisonConfig, MadisonDb } from '../types';

/**
 * Of the checks that miss something at Zernio, the ones that are a fault of Madison: its set-up of the ad account ended well, and it never made
 * a rule of them. Not a rule that it made and that is off or gone since, not what a person sets up, and not a set-up that goes on or failed: a
 * failed try has a line of its own (setup-rules.ts).
 */
export async function notMadeChecks(
  db: MadisonDb,
  { config, checks }: { config: MadisonConfig; checks: readonly CheckKey[] },
): Promise<CheckKey[]> {
  const [own, row] = await Promise.all([findOwnRuleIds(db, config), findRulesSetup(db, config)]);
  if (row?.state !== 'ready') return [];
  const made = new Set(Object.values(own ?? {}));
  const missing = madisonRules(config).filter((rule) => makesNow(rule.checkKey) && !made.has(checkOf(rule)));
  return checks.filter((check) => missing.some(({ checkKey }) => checkKey === check));
}
