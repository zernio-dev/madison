import { createHash } from 'node:crypto';
import { z } from 'zod';
import { relayedWords, reportError } from '@madison/errors';
import { ErrorCodes } from '../../api/error-codes';
import { ApiError } from '../../api/errors';
import { logger } from '../../logger';
import { approversOf, asksFirst } from './automation-body';
import { changedValueOf, changedValuesSchema, otherValuesOf, recordedValuesOf } from './changed-value';
import { NO_PLAIN_REASON } from './contract';
import type { approvalDecisionSchema, ApprovalOutcome, RuleApproval, RuleApprovals } from './contract';
import { accountOf, asked, type Caller, namesOf, readUserRule, readUserRules, refused } from './manage-rules';
import { canWriteRules, LIST_MS, timeLeft, writingRulesApi, type ZernioRulesApi, zernioRulesApi } from './zernio-rules-api';

/**
 * The changes that wait for a person. Zernio matches the approver by the owner of the key, and Madison has one key: so Madison also
 * checks that the signed-in person is one of the approvers the rule names now. Nobody decides in the name of another person.
 */

const PAGE_SIZE = '100';
/** A rule that holds changes at each check can have many requests. Zernio gives the newest first, so the ones that end first come last. */
const MAX_PAGES = 5;
/** Zernio limits the lists it reads at the same time for one team. */
const LISTS_AT_ONCE = 5;
/** A minute: Zernio waits that long for a check that runs on the same ad account. */
const OUTCOME_MS = 60_000;
const OUTCOME_WAIT_MS = 2000;
const OUTCOME_READ_TIMEOUT_MS = 10_000;
const TIMEOUT_MS = 60_000;
const GONE = 'This request is no longer in Zernio';

const approvalSchema = z.object({
  id: z.string(),
  status: z.string(),
  to: z.array(z.string()).nullish(),
  canDecide: z.boolean(),
  expiresAt: z.string(),
  changes: z.array(
    changedValuesSchema.extend({
      actionId: z.string(),
      type: z.string(),
      status: z.string(),
      reason: z.string().nullish(),
      subject: z.object({ id: z.string(), name: z.string().nullish() }),
    }),
  ),
});
const approvalsSchema = z.object({ data: z.array(approvalSchema), pagination: z.object({ nextCursor: z.string().nullish() }).nullish() });
const jobSchema = z.object({ id: z.string(), status: z.string(), errors: z.array(z.object({ message: z.string() })).nullish() });

const isApprover = ({ approvers, email }: { approvers: string[]; email: string }) =>
  approvers.some((one) => one.toLowerCase() === email.toLowerCase());

/** One text for the changes of a request, whatever the order in which Zernio gives them and their values. */
const versionOf = (changes: z.infer<typeof approvalSchema>['changes']): string =>
  createHash('sha256')
    .update(
      JSON.stringify(
        changes
          .map(({ actionId, type, subject, previous, target }) => [actionId, type, subject.id, recordedValuesOf({ previous, target })])
          .sort(([a], [b]) => String(a).localeCompare(String(b))),
      ),
    )
    .digest('hex');

type AskingRule = Awaited<ReturnType<typeof readUserRules>>['rules'][number];

async function approvalsOf({
  api,
  rule: { automation, account },
  caller,
  canWrite,
  mayApprove,
  until,
}: {
  api: ZernioRulesApi;
  rule: AskingRule;
  caller: Caller;
  canWrite: boolean;
  mayApprove: boolean;
  until: number;
}): Promise<{ items: RuleApproval[]; complete: boolean }> {
  const data: z.infer<typeof approvalSchema>[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES && (page === 0 || cursor); page++) {
    if (page > 0 && timeLeft(until) === 0) break;
    // A later page that fails leaves the cursor, so the rule counts as not read in full and keeps what is read.
    const read = await api({
      method: 'GET',
      path: `/automations/${automation.id}/approvals`,
      query: { status: 'pending', limit: PAGE_SIZE, cursor },
      timeoutMs: timeLeft(until),
      schema: approvalsSchema,
    }).catch((error: unknown) => {
      if (page === 0) throw error;
      return null;
    });
    if (!read) break;
    data.push(...read.data);
    cursor = read.pagination?.nextCursor ?? undefined;
  }
  const approvers = approversOf(automation);
  const named = isApprover({ approvers, email: caller.email });
  const items = data.map(({ id, to, canDecide, expiresAt, changes }) => ({
    id,
    ruleId: automation.id,
    ruleName: automation.name,
    customerId: account.customerId,
    platform: account.platform,
    approvers,
    expiresAt,
    canDecide: canDecide && canWrite && mayApprove && named,
    emailed: named && isApprover({ approvers: to ?? [], email: caller.email }),
    version: versionOf(changes),
    changes: changes.map(({ actionId, type, subject, previous, target }) => ({
      id: actionId,
      type,
      name: subject.name ?? subject.id,
      ...changedValueOf({ type, previous, target }),
      others: otherValuesOf({ type, previous, target }),
    })),
  }));
  return { items, complete: !cursor };
}

/** `mayApprove`: whether the person may approve ad changes at all (members/levels.ts). It ends in time: a rule whose requests did not come before that is in `unread`. */
export async function listRuleApprovals({ caller, mayApprove }: { caller: Caller; mayApprove: boolean }): Promise<RuleApprovals> {
  const until = Date.now() + LIST_MS;
  const api = zernioRulesApi();
  const [{ rules, notRead, unsorted, complete }, canWrite] = await Promise.all([
    readUserRules({ workspaceId: caller.workspaceId }),
    canWriteRules(),
  ]);
  const asking = rules.filter(({ automation }) => asksFirst(automation));
  const page: RuleApprovals = {
    items: [],
    unread: namesOf(notRead.filter(({ asks }) => asks !== false)),
    // A request can wait on an ad account where Madison has not found its own rules yet. Its own ones never ask.
    complete: complete && !unsorted.some(asksFirst),
  };
  for (let start = 0; start < asking.length; start += LISTS_AT_ONCE) {
    if (timeLeft(until) === 0) {
      page.unread.push(...asking.slice(start).map(({ automation }) => automation.name));
      break;
    }
    const group = asking.slice(start, start + LISTS_AT_ONCE);
    const lists = await Promise.allSettled(group.map((rule) => approvalsOf({ api, rule, caller, canWrite, mayApprove, until })));
    lists.forEach((list, index) => {
      if (list.status === 'fulfilled') page.items.push(...list.value.items);
      if (list.status === 'rejected' || !list.value.complete) page.unread.push(group[index].automation.name);
    });
  }
  page.items.sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));
  return page;
}

const wait = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * What became of each change, from the request itself: Zernio writes the result and the reason there. The job only tells that the work
 * failed, and a key limited to some profiles cannot read it. The approval is sent already, so a read that fails only leaves it open.
 */
async function outcomeOf({ api, jobId, path }: { api: ZernioRulesApi; jobId: string; path: string }): Promise<ApprovalOutcome> {
  const end = Date.now() + OUTCOME_MS;
  do {
    const [job, approval] = await Promise.all([
      api({ method: 'GET', path: `/jobs/${jobId}`, timeoutMs: OUTCOME_READ_TIMEOUT_MS, schema: jobSchema }).catch(() => null),
      api({ method: 'GET', path, timeoutMs: OUTCOME_READ_TIMEOUT_MS, schema: approvalSchema }).catch(() => null),
    ]);
    if (job?.status === 'failed') {
      const said = job.errors?.[0]?.message;
      const words = relayedWords(said)?.replace(/\.$/, '');
      const next = 'Look at the changes made by rules before you try again.';
      throw new ApiError({
        code: ErrorCodes.PROVIDER_UNAVAILABLE,
        message: words
          ? `Zernio could not finish: ${words}. ${next}`
          : reportError({
              where: 'rule approval, the job in Zernio failed',
              error: said ?? 'no reason given',
              text: `Zernio could not finish. ${next}`,
              log: (line) => logger.error(line),
            }).text,
      });
    }
    if (approval && approval.status !== 'pending' && approval.changes.every(({ status }) => status !== 'pending')) {
      return {
        done: true,
        results: approval.changes.map(({ subject, status, reason }) => ({
          name: subject.name ?? subject.id,
          status,
          reason: reason ? (relayedWords(reason) ?? NO_PLAIN_REASON) : null,
        })),
      };
    }
    await wait(OUTCOME_WAIT_MS);
  } while (Date.now() < end);
  return { done: false, results: [] };
}

/**
 * A person that the rule names decides, also a member of a cloud workspace who does not own it: the owner turned the rule on with the
 * approvers on the screen. Nobody else does, the owner included. The route also asks for the right to approve ad changes. Zernio's own
 * email to an approver is outside Madison, and does not ask for it.
 */
export async function decideApproval({
  caller,
  ruleId,
  approvalId,
  input: { customerId, decision, requestId, version },
}: {
  caller: Caller;
  ruleId: string;
  approvalId: string;
  input: z.infer<typeof approvalDecisionSchema>;
}): Promise<ApprovalOutcome> {
  const account = accountOf({ workspaceId: caller.workspaceId, customerId });
  const api = await writingRulesApi();
  const rule = await readUserRule({ api, ruleId, account });
  if (!isApprover({ approvers: approversOf(rule), email: caller.email })) {
    throw new ApiError({
      code: ErrorCodes.INSUFFICIENT_PERMISSIONS,
      status: 403,
      message: 'Only a person this rule names as approver can decide this.',
    });
  }
  const path = `/automations/${ruleId}/approvals/${approvalId}`;
  const approval = await api({ method: 'GET', path, gone: GONE, schema: approvalSchema });
  if (approval.status !== 'pending') throw refused(`Nobody needs to decide this any more: it is ${approval.status}.`);
  if (!approval.canDecide)
    throw refused("The person whose Zernio account Madison uses is not an approver of this rule. Decide with the link in Zernio's email.");
  if (decision === 'approve' && !version)
    throw refused('This page is older than Madison is now. Reload it, look at the changes again, and approve them then.');
  if (decision === 'approve' && version !== versionOf(approval.changes))
    throw refused('These changes are not the ones that you saw. Close this, look at the changes again, and approve them then.');
  asked({ caller, action: `${decision} the changes of a rule`, customerId, ruleId, approvalId });
  if (decision === 'reject') {
    await api({
      method: 'POST',
      path: `${path}/reject`,
      body: {},
      timeoutMs: TIMEOUT_MS,
      gone: GONE,
      schema: z.object({ id: z.string() }),
    });
    logger.info('[user-rules] the changes of a rule were rejected', { ruleId, approvalId });
    return { done: true, results: [] };
  }
  const job = await api({
    method: 'POST',
    path: `${path}/approve`,
    body: {},
    headers: { 'Idempotency-Key': requestId },
    timeoutMs: TIMEOUT_MS,
    gone: GONE,
    schema: jobSchema,
  });
  logger.info('[user-rules] the changes of a rule were approved', { ruleId, approvalId, jobId: job.id });
  return outcomeOf({ api, jobId: job.id, path });
}
