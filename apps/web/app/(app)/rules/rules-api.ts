import type {
  ApprovalOutcome,
  RuleAccounts,
  RuleApproval,
  RuleApprovals,
  RuleDraft,
  RuleFollowOutcome,
  RuleFromWords,
  RuleLog,
  RuleLogEntry,
  RuleReview,
  RuleSuggestion,
  RuleSuggestions,
  StoppedRules,
  UndoOutcome,
  UserRule,
  UserRulesPage,
} from '@madison/core/madison/user-rules/contract';
import { leaveWhenSignedOut } from '@/libs/auth/signed-out';
import { failedRequest } from '@/libs/failed-request';
import { LONG_LIMIT_MS, timedFetch } from '@/libs/timed-fetch';
import { getJson, MADISON_QUERY_KEY } from '../paged-list';

export const RULES_KEY = [...MADISON_QUERY_KEY, 'rules'];

/** A refused save, with the field Zernio or Madison named, as a path in Zernio's rule (`conditions.all[0].value`). */
export class RuleSaveError extends Error {
  constructor(
    message: string,
    readonly param: string | null,
  ) {
    super(message);
    this.name = 'RuleSaveError';
  }
}

async function post<T>({ url, method, body }: { url: string; method: 'POST' | 'PATCH'; body: unknown }): Promise<T> {
  // An approve, an undo and a draft of the model work for minutes.
  const response = await timedFetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    limitMs: LONG_LIMIT_MS,
  });
  leaveWhenSignedOut(response);
  const answer = response.ok
    ? ((await response
        .clone()
        .json()
        .catch(() => null)) as T | null)
    : null;
  if (answer) return answer;
  const { message, param } = await failedRequest(response, { writes: true });
  throw new RuleSaveError(message, param);
}
const send = async (call: Parameters<typeof post>[0]) => (await post<{ rule: UserRule }>(call)).rule;

/** The server refuses an automatic rule without this. The form asks for the second confirmation before it lets a person pick it. */
const confirmation = ({ change }: RuleDraft) => (change?.approval === 'automatic' ? { automaticConfirmed: true } : {});

/**
 * `canDelete`: whether this person may delete a rule. `canChangeAds`: whether they may make, edit or turn on a rule that changes ads,
 * and undo its change. In the cloud both are for an owner of the workspace only; the server checks each write again.
 */
export type RulesPage = UserRulesPage & { canDelete?: boolean; canChangeAds?: boolean };
export const listRules = () => getJson<RulesPage>('/api/rules');
/** What the form offers, per ad account. Zernio's catalogue changes rarely. */
export const OPTIONS_QUERY = {
  queryKey: [...MADISON_QUERY_KEY, 'rule-options'],
  queryFn: () => getJson<RuleAccounts>('/api/rules/options'),
  staleTime: 60 * 60 * 1000,
  retry: false,
} as const;
export const createRule = (body: { requestId: string; active: boolean; draft: RuleDraft }) =>
  send({ url: '/api/rules', method: 'POST', body: { ...body, ...confirmation(body.draft) } });
export const updateRule = ({ rule, draft }: { rule: UserRule; draft: RuleDraft }) =>
  send({ url: `/api/rules/${rule.id}`, method: 'PATCH', body: { version: rule.version, draft, ...confirmation(draft) } });
/** Deletes a rule in Zernio. The changes that it made stay. */
export const deleteRule = async ({ id, customerId }: Pick<UserRule, 'id' | 'customerId'>) => {
  const response = await timedFetch(`/api/rules/${id}?customerId=${encodeURIComponent(customerId)}`, { method: 'DELETE' });
  leaveWhenSignedOut(response);
  if (!response.ok) throw new Error((await failedRequest(response, { writes: true })).message);
};
export const setRuleActive = ({ rule, active }: { rule: UserRule; active: boolean }) =>
  send({ url: `/api/rules/${rule.id}/status`, method: 'POST', body: { customerId: rule.customerId, active } });
/** Madison's switch for a person's rule: only Madison's data changes, never the rule in Zernio. */
export const setRuleFollow = ({ rule, follows }: { rule: Pick<UserRule, 'id' | 'customerId'>; follows: boolean }) =>
  post<RuleFollowOutcome>({ url: `/api/rules/${rule.id}/follow`, method: 'POST', body: { customerId: rule.customerId, follows } });
export const reviewRule = (rule: UserRule) =>
  getJson<RuleReview>(`/api/rules/${rule.id}/review?customerId=${encodeURIComponent(rule.customerId)}`, { limitMs: LONG_LIMIT_MS });
/** Turns on the rule of this review: Zernio refuses when the rule changed after it. */
export const turnOnReviewed = ({ rule }: RuleReview) =>
  send({ url: `/api/rules/${rule.id}/status`, method: 'POST', body: { customerId: rule.customerId, active: true, version: rule.version } });
export const stopAutomaticRules = () => post<StoppedRules>({ url: '/api/rules/stop-automatic', method: 'POST', body: {} });
export const listApprovals = () => getJson<RuleApprovals>('/api/rules/approvals');
export const decide = ({
  approval: { ruleId, id, customerId, version },
  decision,
  requestId,
}: {
  approval: RuleApproval;
  decision: 'approve' | 'reject';
  requestId: string;
}) =>
  post<ApprovalOutcome>({
    url: `/api/rules/${ruleId}/approvals/${id}`,
    method: 'POST',
    body: { customerId, decision, requestId, version },
  });
export const listChanges = (cursor: string | null) =>
  getJson<RuleLog>(`/api/rules/changes${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
export const undoChange = ({ id, ruleId, createdAt }: RuleLogEntry) =>
  post<UndoOutcome>({ url: `/api/rules/changes/${id}/undo`, method: 'POST', body: { ruleId, createdAt } });

export const SUGGESTIONS_KEY = [...MADISON_QUERY_KEY, 'rule-suggestions'];
/** One set of options for the list and for "New rule" under it: with two sets, React Query takes the one that rendered last. */
export const SUGGESTIONS_QUERY = {
  queryKey: SUGGESTIONS_KEY,
  queryFn: () => getJson<RuleSuggestions>('/api/rules/suggestions'),
  staleTime: 60_000,
  retry: false,
} as const;
/** One click on a suggestion: accept saves it turned on, deny stops it from being suggested again. */
export const decideSuggestion = ({
  suggestion: { customerId, key },
  decision,
}: {
  suggestion: RuleSuggestion;
  decision: 'accept' | 'deny';
}) =>
  post<{ rule: UserRule | null }>({
    url: '/api/rules/suggestions',
    method: 'POST',
    body: { customerId, key, decision, requestId: crypto.randomUUID() },
  });

/** One rule from a person's words on one ad account: a draft for the form, or one line that says why there is none. Saves nothing. */
export const draftFromWords = (body: { customerId: string; text: string }) =>
  post<RuleFromWords>({ url: '/api/rules/draft', method: 'POST', body });
