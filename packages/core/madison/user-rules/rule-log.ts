import { z } from 'zod';
import { relayedReason, relayedWords } from '@madison/errors';
import { ErrorCodes } from '../../api/error-codes';
import { ApiError } from '../../api/errors';
import { logger } from '../../logger';
import type { MadisonConfig } from '../config';
import { madisonWorkspace } from '../workspaces';
import { changedValueOf, changedValuesSchema } from './changed-value';
import { ALERT_ONLY_LEVELS, NO_PLAIN_REASON, type RuleLog, type RuleLogEntry, type undoChangeSchema, type UndoOutcome } from './contract';
import { asked, ownIdsOf, refused, type WritingCaller } from './manage-rules';
import { canWriteRules, LIST_MS, timeLeft, writingRulesApi, type ZernioRulesApi, zernioRulesApi } from './zernio-rules-api';

/** What rules changed on Madison's ad accounts, from Zernio's own log, and the undo of one change. */

const PAGE_SIZE = '50';
/** Zernio lists the changes of every ad account the key reaches. A page with none of Madison's is passed over, up to this many. */
const MAX_PAGES = 5;
/** Zernio reads the object on the ad platform before it puts the old value back. */
const TIMEOUT_MS = 100_000;

/** The changes Zernio can put back. A copy of an ad is not one of them. */
const UNDOABLE = new Set([
  'ads.pause',
  'ads.activate',
  'ads.set_budget',
  'ads.reallocate_budget',
  'ads.set_bid',
  'ads.set_target',
  'ads.edit_name',
]);

const actionSchema = changedValuesSchema.extend({
  id: z.string(),
  automationId: z.string(),
  automationName: z.string(),
  type: z.string(),
  status: z.string(),
  reason: z.string().nullish(),
  subject: z.object({ kind: z.string(), id: z.string(), name: z.string().nullish() }),
  adAccount: z.object({ adAccountId: z.string() }),
  currency: z.string().nullish(),
  createdAt: z.string(),
});
const pageSchema = z.object({ data: z.array(actionSchema), pagination: z.object({ nextCursor: z.string().nullish() }) });

/** Also an account that is switched off in Madison: what a rule changed there is still worth a look. */
function entryOf({
  action,
  accounts,
  canWrite,
}: {
  action: z.infer<typeof actionSchema>;
  accounts: readonly MadisonConfig[];
  canWrite: boolean;
}): RuleLogEntry[] {
  const account = accounts.find(({ customerId }) => customerId === action.adAccount.adAccountId);
  if (!account) return [];
  const { id, automationId, automationName, type, status, reason, subject, currency, createdAt } = action;
  return [
    {
      id,
      ruleId: automationId,
      ruleName: automationName,
      customerId: account.customerId,
      platform: account.platform,
      name: subject.name ?? subject.id,
      type,
      status,
      reason: reason ? (relayedWords(reason) ?? NO_PLAIN_REASON) : null,
      currency: currency ?? null,
      createdAt,
      ...changedValueOf(action),
      // Not on an account that is switched off: Madison does not know its own rules there.
      canUndo: canWrite && account.enabled && status === 'applied' && UNDOABLE.has(type) && !ALERT_ONLY_LEVELS.has(subject.kind),
    },
  ];
}

/** It ends in time: when a later page does not come, the answer has the place to go on from, and no entry. */
export async function listRuleChanges({ workspaceId, cursor }: { workspaceId: string; cursor?: string }): Promise<RuleLog> {
  const until = Date.now() + LIST_MS;
  const { accounts } = madisonWorkspace(workspaceId);
  const api = zernioRulesApi();
  const canWrite = await canWriteRules();
  let next = cursor;
  for (let page = 0; page < MAX_PAGES && timeLeft(until) > 0; page++) {
    const read = await api({
      method: 'GET',
      path: '/automations/actions',
      query: { limit: PAGE_SIZE, cursor: next },
      timeoutMs: timeLeft(until),
      schema: pageSchema,
    }).catch((error: unknown) => {
      if (page === 0 || !(error instanceof ApiError)) throw error;
      return null;
    });
    if (!read) break;
    const { data, pagination } = read;
    const items = data.flatMap((action) => entryOf({ action, accounts, canWrite }));
    next = pagination.nextCursor ?? undefined;
    if (items.length > 0 || !next) return { items, nextCursor: next ?? null };
  }
  return { items: [], nextCursor: next ?? null };
}

/** Zernio has no read of one change: the log of its rule at its moment holds it. One check of a rule can make more than a page of changes. */
async function findChange({
  api,
  changeId,
  ruleId,
  createdAt,
}: { api: ZernioRulesApi; changeId: string } & z.infer<typeof undoChangeSchema>) {
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const { data, pagination } = await api({
      method: 'GET',
      path: '/automations/actions',
      query: { limit: '100', automationId: ruleId, from: createdAt, to: createdAt, cursor },
      schema: pageSchema,
    });
    const found = data.find(({ id }) => id === changeId);
    if (found || !pagination.nextCursor) return found;
    cursor = pagination.nextCursor;
  }
  return undefined;
}

/** Puts one change back, for a person who may approve ad changes: it changes the live ad. Zernio refuses it when the ad changed since, or when it was undone already. */
export async function undoRuleChange({
  caller,
  changeId,
  input: { ruleId, createdAt },
}: {
  caller: WritingCaller;
  changeId: string;
  input: z.infer<typeof undoChangeSchema>;
}): Promise<UndoOutcome> {
  if (!(await caller.mayApprove()))
    throw new ApiError({
      code: ErrorCodes.INSUFFICIENT_PERMISSIONS,
      status: 403,
      message: 'Only the owner and people who may approve can undo a change of a rule',
    });
  const { accounts } = madisonWorkspace(caller.workspaceId);
  const api = await writingRulesApi();
  const action = await findChange({ api, changeId, ruleId, createdAt });
  const [change] = action ? entryOf({ action, accounts, canWrite: true }) : [];
  const account = accounts.find(({ customerId }) => customerId === change?.customerId);
  if (!action || !change || !account)
    throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, message: 'This change is not in the log of your ad accounts' });
  if (!change.canUndo) throw refused('This change cannot be undone here. Change it on the ad platform.');
  if ((await ownIdsOf(account)).has(action.automationId))
    throw refused("This is one of Madison's own rules. Its changes are not undone here.");
  asked({ caller, action: 'undo a change of a rule', customerId: change.customerId, ruleId, changeId, type: change.type });
  const outcome = await api({
    method: 'POST',
    path: `/automations/actions/${changeId}/undo`,
    timeoutMs: TIMEOUT_MS,
    gone: 'This change is no longer in Zernio',
    schema: z.object({ status: z.enum(['applied', 'skipped', 'unknown']), reason: z.string().nullable() }),
  });
  logger.info('[user-rules] the undo of a change ended', { changeId, ruleId, status: outcome.status });
  const words = relayedReason({ where: `undo of the rule change ${changeId}`, said: outcome.reason, log: (line) => logger.error(line) });
  return { status: outcome.status, reason: outcome.reason ? (words ?? NO_PLAIN_REASON) : null };
}
