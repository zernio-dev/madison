import { createHash } from 'node:crypto';
import { z } from 'zod';
import { getDb } from '@madison/core/db';
import { ErrorCodes } from '../../api/error-codes';
import { ApiError } from '../../api/errors';
import { logger } from '../../logger';
import { recordAudit } from '../audit-log';
import { MADISON_PLATFORM_LABELS, type MadisonConfig } from '../config';
import { findAllOwnRuleIds, findOwnRuleIds, isMissingTable, type RuleIds } from '../repositories/own-rules.repository';
import { listRuleFollows } from '../repositories/rule-follows.repository';
import { findRulesSetup } from '../repositories/rules-setup.repository';
import { hasNotMade } from '../setup/stuck-setup';
import { madisonWorkspace } from '../workspaces';
import {
  asksFirst,
  type Automation,
  automationSchema,
  changeSteps,
  fieldsOf,
  newRuleBody,
  ruleBuilderUrl,
  toUserRule,
} from './automation-body';
import type {
  createRuleSchema,
  RuleDraft,
  RuleAccounts,
  RuleReview,
  ruleStatusSchema,
  RulesElsewhere,
  UncheckedAccount,
  RulesOn,
  StoppedRules,
  updateRuleSchema,
  UserRule,
  UserRulesPage,
} from './contract';
import { reviewChange } from './review-change';
import { pauseEach, readAllRules, type ReadRule, readRulesForStop, type RuleForStop } from './read-for-stop';
import { catalogSchema, ruleOptionsOf } from './rule-options';
import { readKeyAccess, rulesApiOfWriter, whyReadOnly, writingRulesApi, type ZernioRulesApi, zernioRulesApi } from './zernio-rules-api';

/**
 * The rules people made on Madison's ad accounts. Every write here comes from a click of a person on the Rules page: it is
 * none of the agent's tools. A write to a saved rule reads it first, and is refused while Madison does not know its own rules. A rule that can change ads is always saved
 * paused, and is turned on alone, with the version the person looked at.
 */

export interface Caller {
  workspaceId: string;
  email: string;
}
/**
 * Who asks for a write. `isOwner`: whether this person owns the workspace, read only when the write can change ads. In the cloud a
 * rule that changes ads acts later with nobody looking, so it is the owner's: a member makes and turns on alerts, and pauses any rule.
 * `mayApprove`: whether the person may approve one ad change (members/levels.ts), which is enough to undo one that a rule made.
 */
export interface WritingCaller extends Caller {
  isOwner: () => Promise<boolean>;
  mayApprove: () => Promise<boolean>;
}

/** Refuses a member. Call it before anything is sent to Zernio. */
async function ownerOnly({ isOwner }: WritingCaller, what: string): Promise<void> {
  if (await isOwner()) return;
  throw new ApiError({
    code: ErrorCodes.INSUFFICIENT_PERMISSIONS,
    status: 403,
    message: `Only the owner of the workspace can ${what}`,
  });
}

const notFound = () => new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, message: 'This rule is no longer in Zernio' });
export const refused = (message: string) => new ApiError({ code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409, message });

export function accountOf({ workspaceId, customerId }: { workspaceId: string; customerId: string }): MadisonConfig {
  const account = accountsOf(workspaceId).find((one) => one.customerId === customerId);
  if (!account)
    throw new ApiError({ code: ErrorCodes.INVALID_FIELD_VALUE, message: 'Madison does not watch this ad account', param: 'customerId' });
  return account;
}

type OnAccounts = { subjects: Pick<Automation['subjects'], 'adAccounts'> };

/** Through Madison's own connection: the sweep reads no alert of a rule on another connection of the same ad account. */
const isOn = (automation: OnAccounts, { customerId, socialAccountId }: MadisonConfig) =>
  automation.subjects.adAccounts.some(({ accountId, adAccountId }) => adAccountId === customerId && accountId === socialAccountId);

/** The accounts the sweeps read. One that is switched off has no stored rule ids, so its rules cannot be told apart. */
export const accountsOf = (workspaceId: string) => madisonWorkspace(workspaceId).accounts.filter(({ enabled }) => enabled);

/** Madison's own rules must never look like a person's: while their ids are not stored yet, nobody changes a rule of the account here. */
export async function ownIdsOf({ workspaceId, customerId }: MadisonConfig): Promise<ReadonlySet<string>> {
  const ids = await findOwnRuleIds(getDb(), { workspaceId, customerId });
  if (!ids) throw refused('Madison has not taken the rules of this ad account as its own yet. It tries again in its next hourly run.');
  return new Set(Object.keys(ids));
}

const byName = (a: Pick<UserRule, 'name' | 'id'>, b: Pick<UserRule, 'name' | 'id'>) =>
  a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

/** On the ad account, through any connection. */
const onAdAccount = (automation: OnAccounts, { customerId }: MadisonConfig) =>
  automation.subjects.adAccounts.some(({ adAccountId }) => adAccountId === customerId);

export interface AccountRules {
  account: MadisonConfig;
  /** The rules people made through Madison's connection. */
  people: Automation[];
  /** Madison's own checks. */
  own: Automation[];
  /** Which check of Madison's each of its rules is, by the id of the rule (`checkOf`), also of rules that are gone. */
  checks: RuleIds;
  /** How many rules the key sees on the same ad account through another connection: the sweeps read none of them. */
  elsewhere: number;
  /** Whether Madison ever made a rule here. */
  madeOwn: boolean;
  failed: UncheckedAccount['failed'];
}

interface UnsortedAccount {
  account: MadisonConfig;
  rules: Automation[];
  elsewhere: number;
  failed: UncheckedAccount['failed'];
}

interface RulesByAccount {
  accounts: AccountRules[];
  /** The accounts where Madison has not found its own rules yet, or makes them now. */
  finding: UnsortedAccount[];
  /** Every rule that Zernio gave, on any ad account. */
  all: ReadRule[];
  /** The rules on these accounts that Madison cannot read. */
  notRead: RuleForStop[];
  /** False when Zernio did not give all rules. */
  complete: boolean;
}

/**
 * `makes`: Madison makes its rules on the ad account now, or adds one that was left out: it stores the id of each one only after Zernio
 * made it. `failed`: as Monitoring sees it.
 */
async function readRulesTry(account: MadisonConfig): Promise<{ makes: boolean; failed: UncheckedAccount['failed'] }> {
  const row = await findRulesSetup(getDb(), account).catch((error: unknown) => {
    if (isMissingTable(error)) return null;
    throw error;
  });
  if (!row) return { makes: false, failed: undefined };
  const now = new Date();
  return {
    makes: row.lockedUntil !== null && row.lockedUntil > now,
    failed: hasNotMade({ row, now }) ? { problem: row.problem } : undefined,
  };
}

/**
 * One read of Zernio's rules, sorted per account the sweeps read. A rule that Madison cannot read holds back none of the others. The
 * rules of an account whose own rules are not stored yet are not sorted (`finding`): a rule of Madison's must never look like a person's.
 */
async function readRulesByAccount({ workspaceId }: { workspaceId: string }): Promise<RulesByAccount> {
  const accounts = accountsOf(workspaceId);
  // One after the other: a rule that Madison made during the read of Zernio has its id stored once nobody makes rules any more.
  const { rules: all, complete } = await readAllRules({ api: zernioRulesApi(), until: Date.now() + PAGE_READ_MS });
  const known = await Promise.all(
    accounts.map(async (account) => {
      const { makes, failed } = await readRulesTry(account);
      const ids = makes ? null : await findOwnRuleIds(getDb(), account);
      return { checks: ids, mine: ids && new Set(Object.keys(ids)), failed };
    }),
  );
  const rules = all.flatMap(({ rule }) => (rule ? [rule] : []));
  const notRead = all.flatMap(({ seen, rule }) =>
    !rule && (!seen.allAccounts || accounts.some((account) => onAdAccount(placeOf(seen), account))) ? [seen] : [],
  );
  const finding: RulesByAccount['finding'] = [];
  const byAccount = accounts.flatMap((account, index) => {
    const { checks, mine, failed } = known[index]!;
    const here = rules.filter((rule) => isOn(rule, account));
    // An old check of Madison's on a connection it had before is not a person's rule.
    const elsewhere = rules.filter((rule) => onAdAccount(rule, account) && !isOn(rule, account) && !mine?.has(rule.id)).length;
    if (!mine || !checks) {
      finding.push({ account, rules: here, elsewhere, failed });
      return [];
    }
    return {
      account,
      people: here.filter((rule) => !mine.has(rule.id)),
      own: here.filter((rule) => mine.has(rule.id)),
      checks,
      elsewhere,
      madeOwn: mine.size > 0,
      failed,
    };
  });
  return { accounts: byAccount, finding, all, notRead, complete };
}

/**
 * The rules of each account whose own rules are stored, for the suggestions: an account still without them has none yet. It needs all
 * rules, or it would suggest one that is there already.
 */
export async function readKnownRulesByAccount({
  workspaceId,
}: {
  workspaceId: string;
}): Promise<{ accounts: AccountRules[]; unread: string[] }> {
  const { accounts, notRead, complete } = await readRulesByAccount({ workspaceId });
  if (!complete) throw new ApiError({ code: ErrorCodes.PROVIDER_UNAVAILABLE, message: 'Zernio did not give all rules' });
  return { accounts, unread: namesOf(notRead) };
}

/**
 * Every rule that a person made on the accounts the sweeps read. `notRead`: the ones that Madison cannot read. `unsorted`: the ones on an
 * account where Madison has not found its own yet. `complete` is false when Zernio did not give all rules.
 */
export async function readUserRules({ workspaceId }: { workspaceId: string }): Promise<{
  rules: Array<{ automation: Automation; account: MadisonConfig }>;
  notRead: RuleForStop[];
  unsorted: Automation[];
  complete: boolean;
}> {
  const { accounts, finding, notRead, complete } = await readRulesByAccount({ workspaceId });
  return {
    rules: accounts.flatMap(({ account, people }) => people.map((automation) => ({ automation, account }))),
    notRead,
    unsorted: finding.flatMap(({ rules }) => rules),
    complete,
  };
}

/** The list shows also when Zernio does not say what the key may do. Then the page makes and turns on nothing, and says why. A rule can still be paused. */
export async function readAccess(): Promise<Pick<UserRulesPage, 'canWrite' | 'canPause' | 'readOnlyBecause'>> {
  try {
    const readOnlyBecause = await whyReadOnly();
    return { canWrite: readOnlyBecause === null, canPause: readOnlyBecause === null, readOnlyBecause };
  } catch (error) {
    logger.warn('[user-rules] the access of the Zernio key was not read', {
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      canWrite: false,
      canPause: true,
      readOnlyBecause: 'Madison could not check what it may do in Zernio. For now you can only pause rules here.',
    };
  }
}

/**
 * Whether a person switched Madison's follow switch off for a rule (`setUserRuleFollow`). A database without the migration has no switch:
 * every rule is followed, as before it.
 */
async function unfollowedRules(workspaceId: string): Promise<(rule: { customerId: string; id: string }) => boolean> {
  const follows = await listRuleFollows(getDb(), { workspaceId }).catch((error: unknown) => {
    if (isMissingTable(error)) return [];
    throw error;
  });
  const off = new Set(follows.flatMap(({ customerId, ruleId, follows: on }) => (on ? [] : [`${customerId}\n${ruleId}`])));
  return ({ customerId, id }) => off.has(`${customerId}\n${id}`);
}

/**
 * The ad accounts whose rules Madison cannot see, in words. `gone`: Zernio does not show the connection to this login or key, so the
 * rules that are on there go on. `unclear`: Zernio did not say it. Null when there is none. An account with a rule is there, so only the
 * others are asked for. The accounts that are built into the code (config.ts) are in no Zernio workspace.
 */
async function accountsNotSeen(
  api: ZernioRulesApi,
  all: readonly MadisonConfig[],
  rules: OnAccounts[],
): Promise<{ gone: string | null; unclear: string | null }> {
  const accounts = all.filter(({ socialAccountId }) => !/^0+$/.test(socialAccountId));
  const states = await Promise.all(
    accounts.map(async (account) => {
      if (rules.some((rule) => isOn(rule, account))) return 'there';
      const path = `/accounts/${encodeURIComponent(account.socialAccountId)}/health`;
      return api({ method: 'GET', path, schema: z.object({}), timeoutMs: REACH_TIMEOUT_MS }).then(
        () => 'there',
        (error: unknown) => (error instanceof ApiError && error.code === ErrorCodes.RESOURCE_NOT_FOUND ? 'gone' : 'unclear'),
      );
    }),
  );
  const namesOf = (state: string) =>
    accounts
      .filter((_, index) => states[index] === state)
      .map(({ platform, customerId }) => `${MADISON_PLATFORM_LABELS[platform]} account ${customerId}`)
      .join(' and ') || null;
  return { gone: namesOf('gone'), unclear: namesOf('unclear') };
}
const notReachedText = (names: string) =>
  `Madison cannot reach the ${names} in Zernio. Rules that are on there go on. Check Zernio in Settings.`;
/** Short, so that a slow answer does not hold back a list that is ready. */
const REACH_TIMEOUT_MS = 5_000;

/**
 * People's rules, each with Madison's follow switch, and Madison's own rules, and how many rules sit on another
 * connection of the same ad account. So an empty list says why: on an account where every rule is Madison's, the page would otherwise look broken.
 */
export async function listUserRules({ workspaceId }: { workspaceId: string }): Promise<UserRulesPage> {
  const [{ accounts: byAccount, finding, all, notRead, complete }, access, unfollowed] = await Promise.all([
    readRulesByAccount({ workspaceId }),
    readAccess(),
    unfollowedRules(workspaceId),
  ]);
  const items = byAccount.flatMap(({ account, people }) =>
    people.map((automation) => {
      const rule = toUserRule({ automation, account });
      return { ...rule, follows: !unfollowed(rule) };
    }),
  );
  // Madison's own rules open like any rule: a person may change, pause and copy them.
  const own = byAccount.flatMap(({ account, own: checks }) =>
    checks.map((automation) => ({ ...toUserRule({ automation, account }), madison: true as const })),
  );
  const elsewhere: RulesElsewhere[] = [...byAccount, ...finding].flatMap(({ account: { customerId, platform }, elsewhere: count }) =>
    count > 0 ? [{ customerId, platform, count }] : [],
  );
  const unchecked: UncheckedAccount[] = [
    ...finding.map(({ account: { platform }, rules, failed }) => ({
      platform,
      state: 'finding' as const,
      rules: rules.length,
      asks: rules.some(asksFirst),
      ...(failed && { failed }),
    })),
    ...byAccount
      .filter(({ madeOwn }) => !madeOwn)
      .map(({ account: { platform }, failed }) => ({ platform, state: 'none' as const, rules: 0, asks: false, ...(failed && { failed }) })),
  ];
  const seen = all.map((rule) => rule.seen);
  const every = madisonWorkspace(workspaceId).accounts;
  const notSeen = (accounts: readonly MadisonConfig[]) => accountsNotSeen(zernioRulesApi(), accounts, seen.map(placeOf));
  const [{ gone, unclear }, off, profiles] = await Promise.all([
    notSeen(accountsOf(workspaceId)),
    notSeen(every.filter(({ enabled }) => !enabled)),
    profilesNotSeen(),
  ]);
  // No clear answer says nothing here: the rules that Madison did read are on the page.
  const notReached = gone ? notReachedText(gone) : null;
  const automatic = automaticOn(seen, every);
  const isSure = complete && !gone && !unclear && !off.gone && !off.unclear && !profiles && automatic.unclear.length === 0;
  return {
    items: items.sort(byName),
    own: own.sort(byName),
    elsewhere,
    unchecked,
    stopNeeded: automatic.running.length > 0 || !isSure,
    newRuleUrl: ruleBuilderUrl(),
    ...access,
    readOnlyBecause: notReached ?? access.readOnlyBecause,
    notReached,
    notShown: notShownText({ unread: namesOf(notRead), complete }),
  };
}

/** Which rules are not on the page, in words. Null when all are. */
function notShownText({ unread, complete }: { unread: string[]; complete: boolean }): string | null {
  const parts = [
    unread.length > 0 && `Madison cannot read these rules, look at them in Zernio: ${unread.join(', ')}.`,
    !complete && 'Zernio did not give all rules, so some are not shown here. Reload the page to try again.',
  ].filter(Boolean);
  return parts.join(' ') || null;
}

/** Zernio's catalogue of what a rule can hold. */
export const readRuleCatalog = () => zernioRulesApi()({ method: 'GET', path: '/automations/catalog', schema: catalogSchema });

export async function readRuleOptions({ workspaceId }: { workspaceId: string }): Promise<RuleAccounts> {
  const catalog = await readRuleCatalog();
  return {
    accounts: accountsOf(workspaceId).map(({ customerId, platform }) => ({
      customerId,
      platform,
      options: ruleOptionsOf({ catalog, platform }),
    })),
  };
}

/**
 * The rule as Zernio has it now, when the page may touch it: on this account. It refuses while Madison has not taken its own rules
 * of the account (`ownIdsOf` throws): it finds them by name then, so a rename or a delete before that would hide one from it.
 */
export async function readUserRule({
  api,
  ruleId,
  account,
}: {
  api: ZernioRulesApi;
  ruleId: string;
  account: MadisonConfig;
}): Promise<Automation> {
  await ownIdsOf(account);
  const automation = await api({ method: 'GET', path: `/automations/${ruleId}`, schema: automationSchema });
  if (!isOn(automation, account)) throw notFound();
  return automation;
}

const stale = () =>
  new ApiError({
    code: ErrorCodes.AUTOMATION_STALE,
    status: 409,
    message: 'Someone changed this rule after you looked at it. Look at it again before you turn it on.',
  });
const NOT_IN_FORM = 'This rule holds settings that this page does not have. Edit it or turn it on in Zernio.';

/** Who did what. `approval` says if the rule asks before it changes ads: `automatic` is the choice nobody approves. */
const written = ({ action, rule, caller }: { action: string; rule: Pick<UserRule, 'id' | 'customerId' | 'approval'>; caller: Caller }) =>
  logger.info('[user-rules] a person changed a rule', {
    action,
    ruleId: rule.id,
    customerId: rule.customerId,
    approval: rule.approval ?? 'alerts only',
    by: caller.email,
  });

/** Written before each request that changes something: when Zernio gives no answer the change may be there, and Zernio knows only the owner of the key. */
export const asked = ({
  caller,
  ...what
}: { caller: Caller; action: string; customerId: string; ruleId?: string } & Record<string, unknown>) =>
  logger.info('[user-rules] a person asked for a change', { ...what, by: caller.email });

const ownerSchema = z.object({ user: z.object({ email: z.string().nullable() }) });

/** Zernio lets only the approvers a rule names decide, and Madison decides with its key: so the approver is the key's owner. */
async function readApprover(api: ZernioRulesApi): Promise<string> {
  const {
    user: { email },
  } = await api({ method: 'GET', path: '/auth/verify', schema: ownerSchema });
  if (!email)
    throw refused('The person whose Zernio account Madison uses has no email there, so nobody can approve the changes of this rule.');
  return email;
}

/** One opening of the form and one content make one rule, however often the request is sent. */
const idempotencyKey = ({ requestId, body }: { requestId: string; body: unknown }) =>
  createHash('sha256')
    .update(`${requestId}${JSON.stringify(body)}`)
    .digest('hex');

export async function createUserRule({
  caller,
  input: { requestId, active, draft },
  replayed,
}: {
  caller: WritingCaller;
  input: z.infer<typeof createRuleSchema>;
  /** Told whether Zernio answered with its earlier answer to the same request: that rule may be gone since. */
  replayed?: (yes: boolean) => void;
}): Promise<UserRule> {
  if (draft.change) await ownerOnly(caller, 'make a rule that changes ads');
  const account = accountOf({ workspaceId: caller.workspaceId, customerId: draft.customerId });
  const api = await writingRulesApi();
  const approver = draft.change?.approval === 'ask' ? await readApprover(api) : null;
  const body = newRuleBody({ draft, account, active, approver });
  asked({
    caller,
    action: active ? 'create, on' : 'create, paused',
    customerId: account.customerId,
    name: draft.name,
    approval: draft.change?.approval ?? 'alerts only',
  });
  const automation = await api({
    method: 'POST',
    path: '/automations',
    body,
    headers: { 'Idempotency-Key': idempotencyKey({ requestId, body }) },
    replayed,
    schema: automationSchema,
  });
  const rule = toUserRule({ automation, account });
  written({ action: rule.active ? 'create, on' : 'create, paused', rule, caller });
  return rule;
}

/** An edit keeps the ad account and the kind: a rule that only alerts never becomes one that changes ads. */
const sameKind = (saved: RuleDraft, draft: RuleDraft) => saved.customerId === draft.customerId && !saved.change === !draft.change;

export async function updateUserRule({
  caller,
  ruleId,
  input: { version, draft },
}: {
  caller: WritingCaller;
  ruleId: string;
  input: z.infer<typeof updateRuleSchema>;
}): Promise<UserRule> {
  const account = accountOf({ workspaceId: caller.workspaceId, customerId: draft.customerId });
  const api = await writingRulesApi();
  const current = await readUserRule({ api, ruleId, account });
  const saved = toUserRule({ automation: current, account });
  if (!saved.monitoring || draft.change) await ownerOnly(caller, 'edit a rule that changes ads');
  if (!saved.draft || !sameKind(saved.draft, draft)) throw refused(NOT_IN_FORM);
  // The check of a rule of Madison's reads the ids of that level, so another level would hand it ids of the wrong kind.
  if (saved.draft.level !== draft.level && (await ownIdsOf(account)).has(ruleId))
    throw refused("A rule of Madison's keeps its level: its check reads the ids of that level.");
  const { change } = draft;
  const approver = change?.approval === 'ask' && saved.approval !== 'ask' ? await readApprover(api) : null;
  const steps = change && changeSteps({ change, approver, current: current.steps });
  asked({ caller, action: 'edit', customerId: account.customerId, ruleId, approval: change?.approval ?? 'alerts only' });
  const automation = await api({
    method: 'PATCH',
    path: `/automations/${ruleId}`,
    body: fieldsOf({ draft, account, steps, currentAlert: current.alert }),
    headers: { 'If-Match': version },
    schema: automationSchema,
  });
  const rule = toUserRule({ automation, account });
  written({ action: change ? 'edit, paused' : 'edit', rule, caller });
  return rule;
}

const deletedSchema = z.object({ id: z.string(), deleted: z.literal(true) });

/**
 * Deletes a rule, from a click of a person, after the same reads as an edit. Zernio keeps the changes that the rule made. Madison's own
 * rule can go too: its check then has no rule until `pnpm sync-rules --apply` makes it again.
 */
export async function deleteUserRule({
  caller,
  ruleId,
  customerId,
}: {
  caller: Caller;
  ruleId: string;
  customerId: string;
}): Promise<void> {
  const account = accountOf({ workspaceId: caller.workspaceId, customerId });
  const api = await writingRulesApi();
  const current = await readUserRule({ api, ruleId, account });
  // One rule of several ad accounts is also a rule of the others: it goes in Zernio, where the person sees all of them.
  if (current.subjects.adAccounts.length !== 1) throw refused('This rule covers more than one ad account. Delete it in Zernio.');
  const rule = toUserRule({ automation: current, account });
  asked({ caller, action: 'delete', customerId, ruleId, name: rule.name });
  await api({ method: 'DELETE', path: `/automations/${ruleId}`, schema: deletedSchema });
  written({ action: 'delete', rule, caller });
}

/** What a rule that changes ads would do now, and what it would have done in the last days. Nothing changes in Zernio. */
export async function reviewUserRule({
  caller,
  ruleId,
  customerId,
}: {
  caller: Caller;
  ruleId: string;
  customerId: string;
}): Promise<RuleReview> {
  const account = accountOf({ workspaceId: caller.workspaceId, customerId });
  const api = await rulesApiOfWriter();
  const current = await readUserRule({ api, ruleId, account });
  const rule = toUserRule({ automation: current, account });
  if (!rule.draft?.change) throw refused(NOT_IN_FORM);
  return {
    rule,
    ...(await reviewChange({
      api,
      definition: fieldsOf({ draft: rule.draft, account, steps: current.steps, currentAlert: current.alert }),
      conditions: rule.draft.conditions,
    })),
  };
}

/**
 * Anyone may pause any person's rule. A rule that only alerts is turned on as it is. A rule that changes ads needs an owner and the
 * version that person looked at, and must fit the form: what the page cannot show in full, it does not turn on.
 */
export async function setUserRuleStatus({
  caller,
  ruleId,
  input: { customerId, active, version },
}: {
  caller: WritingCaller;
  ruleId: string;
  input: z.infer<typeof ruleStatusSchema>;
}): Promise<UserRule> {
  const account = accountOf({ workspaceId: caller.workspaceId, customerId });
  // A pause does not wait for what the key may do: Zernio itself refuses a key that may not.
  const api = active ? await writingRulesApi() : zernioRulesApi();
  const current = await readUserRule({ api, ruleId, account });
  const saved = toUserRule({ automation: current, account });
  if (active && !saved.monitoring) {
    await ownerOnly(caller, 'turn on a rule that changes ads');
    if (!saved.draft?.change) throw refused(NOT_IN_FORM);
    if (version !== current.version) throw stale();
  }
  asked({ caller, action: active ? 'turn on' : 'pause', customerId, ruleId, approval: saved.approval ?? 'alerts only' });
  // Zernio's activate takes no version. The PATCH does, so a step added after the check above stops it.
  const automation = active
    ? await api({
        method: 'PATCH',
        path: `/automations/${ruleId}`,
        body: { status: 'active' },
        headers: { 'If-Match': current.version },
        schema: automationSchema,
      })
    : await pause(api, ruleId);
  const rule = toUserRule({ automation, account });
  written({ action: active ? 'turn on' : 'pause', rule, caller });
  return rule;
}

const pause = (api: ZernioRulesApi, ruleId: string) =>
  api({ method: 'POST', path: `/automations/${ruleId}/pause`, schema: automationSchema });

/** No read starts after the first time and no pause after the second. A call that started in time still ends, so a stop can take some seconds more. */
const READ_MS = 50_000;
/** The same for a page, where a person waits for the list. */
const PAGE_READ_MS = 15_000;
const PAUSE_MS = 100_000;
/** Short, so that pauses with no answer do not take the time of the others. */
const ONE_PAUSE_MS = 10_000;
/** A person waits for this answer in the question before a disconnect. */
const COUNT_MS = 20_000;
const pausedSchema = z.object({ status: z.literal('paused') });
const UNREAD = 'Madison could not read all rules in Zernio: rules that it did not read can still change your ads.';
const NOT_LOOKED_AGAIN = 'Madison could not look again after the pauses: a rule that was turned on in that time can still change your ads.';
/** Only a rule that is turned on again after each pause needs more: the stop then says that it is on. */
const MAX_LOOKS = 4;
/** One line of the audit log stays small. */
const MAX_AUDIT_IDS = 500;

/**
 * The one switch: pauses every rule that changes ads without asking, on every ad account of the workspace. It is wider than the list
 * on purpose: an account that is switched off in Madison, and a rule on another connection of the same ad account, count too. It does
 * not need to know Madison's own rules, because those only alert. One pause that fails does not stop the others. It does not ask first
 * what the key may do, so that no other read of Zernio can hold it back. A rule that Madison cannot read, or not in time, holds back
 * none of the others: `failed` names it, and `unsure` says when there can be more. A second press goes on with the rest. The audit log keeps
 * who pressed it, and which rules are off and still on. `userId` null: a command on the computer of the install, which knows no person.
 */
export async function stopAutomaticRules({ caller }: { caller: Caller & { userId: string | null } }): Promise<StoppedRules> {
  const start = Date.now();
  const { accounts } = madisonWorkspace(caller.workspaceId);
  const { api, ...first } = await readForStop(start + READ_MS);
  /** Each automatic rule that was on in one of the looks, and whether it is off now. */
  const found = new Map<string, { name: string; off: boolean }>();
  let last = first;
  let notRead: RuleForStop[] = [];
  let lookedAgain = true;
  // A person can turn a rule on while the pauses run, so the stop ends only after a look that finds nothing more to pause.
  for (let look = 1; ; look++) {
    for (const { id, on } of last.rules) if (!on && id && found.has(id)) found.get(id)!.off = true;
    const { running, unclear } = automaticOn(last.rules, accounts);
    // A look that is not complete can miss a rule that the one before it named.
    if (last.complete || notRead.length === 0) notRead = unclear;
    // One that could not be paused before is not tried again here: a second press does it.
    const more = running.filter(({ id }) => found.get(id)?.off !== false);
    for (const { id, name } of more) found.set(id, { name, off: false });
    if (more.length === 0 || look === MAX_LOOKS) break;
    const done = await pauseEach({
      rules: more,
      until: start + PAUSE_MS,
      pause: ({ id, customerId }) => pauseForStop({ api, caller, id, customerId }),
    });
    more.forEach(({ id }, index) => (found.get(id)!.off = done[index]!));
    const next =
      Date.now() < start + PAUSE_MS
        ? await readRulesForStop({ api, until: start + PAUSE_MS }).catch((error: unknown) => {
            // Rules are paused already: whatever failed here, the person must hear what is off.
            logger.error('[user-rules] a stop could not look again after its pauses', { error });
            return null;
          })
        : null;
    lookedAgain = next !== null;
    if (!next) break;
    last = next;
  }
  const rules = [...found].map(([id, rule]) => ({ id, ...rule }));
  const [paused, stillOn] = [rules.filter(({ off }) => off), rules.filter(({ off }) => !off)];
  const stopped = paused.map(({ name }) => name);
  const failed = [...stillOn.map(({ name }) => name), ...namesOf(notRead)];
  // After the pauses, so that it holds none of them back.
  const [{ gone, unclear }, profiles] = await Promise.all([accountsNotSeen(api, accounts, last.rules.map(placeOf)), profilesNotSeen()]);
  const unsure =
    [
      last.complete ? null : UNREAD,
      lookedAgain ? null : NOT_LOOKED_AGAIN,
      profiles,
      unclear && `Madison is not sure that all automatic rules are off: Zernio gave no clear answer about the ${unclear}.`,
      gone && notReachedText(gone),
    ]
      .filter(Boolean)
      .join(' ') || null;
  logger.info('[user-rules] a person stopped all automatic rules', {
    paused: stopped.length,
    failed: failed.length,
    sure: unsure === null,
    by: caller.email,
  });
  const idsOf = (some: typeof rules) => some.slice(0, MAX_AUDIT_IDS).map(({ id }) => id);
  // The rules are paused already: a line that cannot be written does not hide that from the person.
  try {
    await recordAudit(getDb(), {
      workspaceId: caller.workspaceId,
      action: 'rules.stopped',
      actorUserId: caller.userId,
      detail: {
        paused: paused.length,
        stillOn: failed.length,
        ids: { paused: idsOf(paused), stillOn: idsOf(stillOn) },
        sure: unsure === null,
        ...(caller.userId === null ? { from: 'command' } : {}),
      },
    });
  } catch (error) {
    logger.error('[user-rules] the audit row of a stop was not written', { error });
  }
  return { stopped, failed, unsure };
}

/** One pause of the stop. It counts only with an answer that says that the rule is paused. */
async function pauseForStop({ api, caller, id, customerId }: { api: ZernioRulesApi; caller: Caller; id: string; customerId: string }) {
  const action = 'stop all automatic rules';
  asked({ caller, action, customerId, ruleId: id });
  try {
    await api({ method: 'POST', path: `/automations/${encodeURIComponent(id)}/pause`, timeoutMs: ONE_PAUSE_MS, schema: pausedSchema });
  } catch (error) {
    logger.error('[user-rules] an automatic rule could not be paused', { ruleId: id, customerId, by: caller.email, error });
    throw error;
  }
  written({ action, rule: { id, customerId, approval: 'automatic' }, caller });
}

/**
 * Zernio leaves out the rules of the profiles that a key may not see. In words; null when the key sees all, and for a login, where Zernio
 * does not say it.
 */
const profilesNotSeen = async (): Promise<string | null> => {
  const profiles = await readKeyAccess().then(
    (said) => said.profiles,
    () => 'unclear' as const,
  );
  if (profiles === 'some') return 'This Zernio key sees only some of your profiles. Rules of the others can still be on.';
  return profiles === 'unclear' ? 'Madison could not check that it sees all your Zernio profiles.' : null;
};

const placeOf = ({ accounts }: RuleForStop): OnAccounts => ({ subjects: { adAccounts: accounts } });

/** The rules by name, or by id. Those with neither are counted. */
export function namesOf(rules: readonly RuleForStop[]): string[] {
  const names = rules.flatMap(({ name }) => (name === null ? [] : [name]));
  const unnamed = rules.length - names.length;
  return unnamed === 0 ? names : [...names, unnamed === 1 ? '1 rule with no name' : `${unnamed} rules with no name`];
}

/** Every rule of Zernio. An error says that the rules go on: the person must not think that they are off. */
async function readForStop(until: number): Promise<{ api: ZernioRulesApi; rules: RuleForStop[]; complete: boolean }> {
  try {
    const api = zernioRulesApi();
    return { api, ...(await readRulesForStop({ api, until })) };
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    throw new ApiError({
      code: error.code,
      status: error.status,
      message: `${error.message} Rules that are on go on in Zernio.`,
    });
  }
}

/**
 * The rules that are on and change ads without asking, on these ad accounts, through any connection. `unclear`: those that can be one,
 * where Zernio's answer does not say it.
 */
function automaticOn(
  rules: readonly RuleForStop[],
  accounts: readonly MadisonConfig[],
): { running: Array<{ id: string; name: string; customerId: string }>; unclear: RuleForStop[] } {
  const running: Array<{ id: string; name: string; customerId: string }> = [];
  const unclear: RuleForStop[] = [];
  for (const rule of rules) {
    const account = accounts.find((one) => onAdAccount(placeOf(rule), one));
    if (!rule.on || rule.automatic === false || (!account && rule.allAccounts)) continue;
    if (account && rule.automatic && rule.id) running.push({ id: rule.id, name: rule.name ?? rule.id, customerId: account.customerId });
    else unclear.push(rule);
  }
  return { running, unclear };
}

/**
 * What goes on in Zernio after a disconnect: the rules on the workspace's ad accounts, and Madison's own rules on any account that it
 * had. `complete` is false when there can be more than Madison can read.
 */
export async function countRulesOn({ workspaceId }: { workspaceId: string }): Promise<RulesOn> {
  const { accounts } = madisonWorkspace(workspaceId);
  const api = zernioRulesApi();
  const [{ rules, complete }, own] = await Promise.all([
    readRulesForStop({ api, until: Date.now() + COUNT_MS }),
    findAllOwnRuleIds(getDb(), workspaceId),
  ]);
  const [{ gone, unclear }, profiles] = await Promise.all([accountsNotSeen(api, accounts, rules.map(placeOf)), profilesNotSeen()]);
  const mine = new Set(own);
  const automatic = automaticOn(rules, accounts);
  const on = rules.filter(
    (rule) => rule.on && ((rule.id !== null && mine.has(rule.id)) || accounts.some((one) => onAdAccount(placeOf(rule), one))),
  );
  return {
    on: on.length,
    automatic: automatic.running.length,
    complete: complete && !gone && !unclear && !profiles && automatic.unclear.length === 0,
  };
}
