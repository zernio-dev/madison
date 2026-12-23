import type { z } from 'zod';
import { getDb } from '@madison/core/db';
import { logger } from '../../logger';
import { isMissingTable } from '../repositories/own-rules.repository';
import { setRuleFollow } from '../repositories/rule-follows.repository';
import type { RuleFollowOutcome, ruleFollowSchema } from './contract';
import { accountOf, type Caller, ownIdsOf, readUserRule, refused } from './manage-rules';
import { zernioRulesApi } from './zernio-rules-api';

const NO_TABLE = 'Madison cannot store this switch yet: its database needs the migration 0013_rule-follows.';

/**
 * Madison's switch for one rule of a person, from a click on the Rules page. The rule must be a person's rule on an ad account Madison
 * watches, and still in Zernio: Madison always follows its own rules. Only Madison's database changes; the rule in Zernio stays as it is.
 * Switched off, the rule's open findings close at once (`setRuleFollow`).
 */
export async function setUserRuleFollow({
  caller,
  ruleId,
  input: { customerId, follows },
}: {
  caller: Caller;
  ruleId: string;
  input: z.infer<typeof ruleFollowSchema>;
}): Promise<RuleFollowOutcome> {
  const account = accountOf({ workspaceId: caller.workspaceId, customerId });
  if ((await ownIdsOf(account)).has(ruleId)) throw refused("This is one of Madison's own rules. Madison always follows it.");
  await readUserRule({ api: zernioRulesApi(), ruleId, account });
  const closed = await setRuleFollow(getDb(), {
    workspaceId: caller.workspaceId,
    customerId,
    ruleId,
    follows,
    actor: caller.email,
    now: new Date(),
  }).catch((error: unknown) => {
    throw isMissingTable(error) ? refused(NO_TABLE) : error;
  });
  logger.info('[user-rules] a person turned Madison follows this rule', {
    ruleId,
    customerId,
    follows,
    closedFindings: closed.length,
    by: caller.email,
  });
  return { ruleId, customerId, follows, closed: closed.length };
}
