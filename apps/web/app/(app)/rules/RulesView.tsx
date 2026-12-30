'use client';

import { AskForAccess, useAccess } from '../access';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { NoticeBar } from '@/components/shell/NoticeBar';
import { Callout } from '@/components/ui/callout';
import { EmptyState } from '@/components/ui/empty-state';
import { ExternalLink, ListChecks, Plus } from '@/components/ui/icons';
import { toast } from '@/components/ui/sonner';
import { useLasting } from '@/hooks/use-lasting';
import { SubNav, type SubNavItem } from '@/components/ui/sub-nav';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import type { RuleDraft, UserRule } from '@madison/core/madison/user-rules/contract';
import { sameProblem, WaitProblem } from '@/components/ui/wait-status';
import { withUnseenShown } from '@/libs/unseen-signs';
import { MADISON_QUERY_KEY, POLLING } from '../paged-list';
import { whyNoRules } from './why-no-rules';
import { DeleteRule } from './DeleteRule';
import { ReviewDialog } from './ReviewDialog';
import { RuleDetail, zernioOnly } from './RuleDetail';
import { RuleRow } from './RuleRow';
import { APPROVALS_KEY, RuleApprovals } from './RuleApprovals';
import { RuleDialog } from './RuleDialog';
import { RuleSuggestions } from './RuleSuggestions';
import { modelNeedOf } from './RuleWords';
import { sortRules } from './rule-order';
import { OWNERS_RULE } from './rule-words';
import { LOG_KEY, RuleLog } from './RuleLog';
import { listRules, OPTIONS_QUERY, RULES_KEY, setRuleActive, setRuleFollow, SUGGESTIONS_KEY } from './rules-api';
import { useSetup } from '../setup/use-setup';
import { followText, FollowSwitch } from './FollowSwitch';
import { RulesNeed } from './RulesNeed';
import { StopAutomatic } from './StopAutomatic';
import { UsualSpendRow } from './UsualSpendRow';
import { useUnchecked } from './unchecked';

const canEdit = (rule: UserRule) => rule.draft !== null;

/** A copy keeps what the form holds. A hold or critical condition is not in the form, so a copy would lose it: such a rule has no copy. */
const copyOf = (rule: UserRule): RuleDraft | null =>
  rule.draft && !rule.diagram.view.hold && !rule.diagram.view.critical ? { ...rule.draft, name: `${rule.name} (copy)` } : null;

type Tab = 'rules' | 'checks' | 'changes';

/** A first read that takes longer is a slow Zernio, and a rule can change ads in that time. */
const SLOW_READ_MS = 3_000;

/** A rule that changes ads in a way the page cannot show can be paused here, and turned on only in Zernio. */
const switchLocked = (rule: UserRule) => !rule.monitoring && !rule.active && rule.draft === null;

const RULES_PATH = '/rules';
const RULE_PARAM = 'rule';

/**
 * The rules on the ad accounts as a list, one row each. A click on a row opens the rule: its whole flow, drawn as Zernio draws a rule
 * (the URL keeps the rule, so a reload shows it). Where rules are edited here, nothing changes a rule without a click and the agent cannot
 * reach it. With `readOnly` the page only shows the rules (no form, switch, approval or log). A rule can also be
 * copied and deleted, and Madison's own rules open like any other.
 */
export function RulesView({ readOnly = false }: { readOnly?: boolean }) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const openId = useSearchParams().get(RULE_PARAM);
  /** `rule` is the rule that is edited; null for a new one, that starts from `copy` when a person duplicates a rule. */
  const [editing, setEditing] = useState<{ rule: UserRule | null; copy?: RuleDraft } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [reviewing, setReviewing] = useState<UserRule | null>(null);
  const [tab, setTab] = useState<Tab>('rules');
  // With no Zernio key there are no rules to read: the page says so and opens the set-up (RulesNeed), and asks Zernio nothing. The same
  // with no ad account chosen: a rule is always of one.
  // The set-up is read first (the nav has it already, as a rule): a set-up that cannot be read shows the list as before.
  const setupQuery = useSetup();
  const setup = setupQuery.data;
  const noKey = setup?.zernio === 'no_key';
  const noAccount = setup !== undefined && !noKey && setup.ads.length > 0 && setup.ads.every(({ customerId }) => customerId === null);
  const rules = useQuery({ queryKey: RULES_KEY, queryFn: listRules, ...POLLING, enabled: setupQuery.isFetched && !noKey && !noAccount });
  const readsLong = useLasting(rules.isFetching && !rules.data, SLOW_READ_MS);
  // In doubt the switch that stops the automatic rules is there. After a failed first read it stays while the next one runs.
  const stopNeeded = rules.isError || (rules.data ? rules.data.stopNeeded !== false : rules.errorUpdateCount > 0 || readsLong);
  /** A person who only views sees each rule and its log, with no button. */
  const { canChat, canApprove } = useAccess();
  const canWrite = !readOnly && canChat && (rules.data?.canWrite ?? false);
  // Read before the click on "New rule", so that the panel opens at once.
  const options = useQuery({ ...OPTIONS_QUERY, enabled: canWrite });
  const refresh = () => queryClient.invalidateQueries({ queryKey: RULES_KEY });
  /** Everything that the page read from Zernio, after it did not answer. */
  const readAgain = () =>
    Promise.all([
      refresh(),
      refreshChanges(),
      ...[SUGGESTIONS_KEY, OPTIONS_QUERY.queryKey].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
    ]);
  const refreshChanges = () => Promise.all([APPROVALS_KEY, LOG_KEY].map((queryKey) => queryClient.invalidateQueries({ queryKey })));
  const status = useMutation({
    mutationFn: setRuleActive,
    onSuccess: (rule) => toast.success(rule.active ? 'Rule turned on' : 'Rule paused'),
    onError: (error: Error) => toast.error(error.message, { duration: 6000 }),
    onSettled: refresh,
  });
  const follow = useMutation({
    mutationFn: setRuleFollow,
    onSuccess: ({ follows, closed }) =>
      toast.success(
        follows
          ? 'Madison follows this rule again'
          : `Madison stops following this rule${closed > 0 ? `: ${closed === 1 ? '1 open problem' : `${closed} open problems`} closed` : ''}`,
      ),
    onError: (error: Error) => toast.error(error.message, { duration: 6000 }),
    // Switched off, the rule's open problems close: every list of Madison's data is read again, not only the rules. Not the review of
    // a rule that changes ads: Zernio replays it, which takes long, and it is read only when it opens.
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: MADISON_QUERY_KEY, predicate: ({ queryKey }) => queryKey[1] !== 'rule-review' }),
  });
  const canPause = !readOnly && canChat && (rules.data?.canPause ?? false);
  /** In the cloud a member's rules only send alerts: the page offers no more, and the server refuses it. */
  const canChangeAds = rules.data?.canChangeAds !== false;
  const ownersOnly = (rule: UserRule) => !canChangeAds && !rule.monitoring;
  const opens = (rule: UserRule) => canWrite && canEdit(rule) && !ownersOnly(rule);
  const open = (rule: UserRule | null, copy?: RuleDraft) => {
    setEditing({ rule, copy });
    if (options.isError) void options.refetch();
  };

  /** The rule that was open before Back: its row takes the focus again. */
  const [returnedTo, setReturnedTo] = useState<string | null>(null);
  const show = (id: string) => router.push(`${RULES_PATH}?${RULE_PARAM}=${encodeURIComponent(id)}`);
  const back = useCallback(() => {
    setReturnedTo(openId);
    // A form that waits for its options does not open over the list after the person left the rule.
    setEditing(null);
    router.push(RULES_PATH);
  }, [router, openId]);
  // The focus goes back to the row once, not at every later mount of the list.
  useEffect(() => {
    if (returnedTo !== null && openId === null) setReturnedTo(null);
  }, [returnedTo, openId]);

  const unchecked = useUnchecked({ page: rules.data, cloud: setup?.cloud === true });
  const { finding } = unchecked;
  // The suggestions leave out an account whose rules Madison has not found yet: they are read again when it has.
  const [wasFinding, setWasFinding] = useState(finding);
  useEffect(() => {
    if (wasFinding === finding) return;
    setWasFinding(finding);
    if (!finding) void queryClient.invalidateQueries({ queryKey: SUGGESTIONS_KEY });
  }, [finding, wasFinding, queryClient]);

  // Not `isPending`: that is true again at each new read of a set-up that failed, and the page would lose what the person typed.
  if (!setupQuery.isFetched) return <Skeleton className="h-40 w-full" aria-label="Loading the rules" />;
  if (noKey) return <RulesNeed what="key" cloud={setup?.cloud === true} />;
  if (noAccount) return <RulesNeed what="account" cloud={setup?.cloud === true} />;

  /** The rule's own switch in Zernio, with its state in words: it reads apart from "Madison follows this rule" under it. */
  const switchFor = (rule: UserRule) => (
    <label className="flex items-center gap-2 text-sm">
      {canChat ? (
        <Switch
          aria-label={`${withUnseenShown(rule.name)}: on`}
          checked={rule.active}
          disabled={!(rule.active ? canPause : canWrite) || switchLocked(rule) || (!rule.active && ownersOnly(rule)) || status.isPending}
          onCheckedChange={(active) => {
            if (active && !rule.monitoring) setReviewing(rule);
            else status.mutate({ rule, active });
          }}
        />
      ) : null}
      <span className={rule.active ? 'font-medium' : 'text-muted-foreground'}>
        {rule.active ? 'Rule on in Zernio' : 'Rule paused in Zernio'}
      </span>
    </label>
  );

  const notReached = rules.data?.notReached ? <NoticeBar tone="neutral" title={rules.data.notReached} /> : null;
  const own = rules.data?.own ?? [];
  /** Rules that are in no list yet. "0" beside the tab would say that there are none. */
  const hidesRules =
    rules.data !== undefined && (rules.data.notShown !== null || rules.data.unchecked.some((account) => account.rules > 0));
  const tabs: SubNavItem<Tab>[] = [
    { value: 'rules', label: 'Rules', count: hidesRules && rules.data?.items.length === 0 ? undefined : rules.data?.items.length },
    ...(own.length ? [{ value: 'checks' as const, label: "Madison's checks", count: own.length }] : []),
    ...(readOnly ? [] : [{ value: 'changes' as const, label: 'Changes' }]),
  ];
  const shown = tab === 'checks' && !own.length ? 'rules' : tab;

  /** On every tab and on an open rule: what the page still shows can be old. The other parts are quiet when they would say the same. */
  const shownError = rules.error?.message;
  const problem = shownError ? <WaitProblem onRetry={() => void readAgain()}>{shownError}</WaitProblem> : null;
  /** Why the panel does not open. It is said after the click that asks for it, not before. */
  const formError =
    !readOnly && editing && options.error && !options.data && !sameProblem(options.error.message, shownError)
      ? options.error.message
      : undefined;

  /** At the top, next to the button. */
  const formProblem = (
    <>
      {formError ? <WaitProblem onRetry={() => void readAgain()}>{formError}</WaitProblem> : null}
      {!readOnly && editing && options.data?.accounts.length === 0 ? (
        <Callout>No ad account is switched on, so there is nothing to make a rule on.</Callout>
      ) : null}
    </>
  );
  const said = shownError ?? formError;

  const formAndReview = (
    <>
      {!readOnly && editing && options.data?.accounts.length ? (
        <RuleDialog
          rule={editing.rule}
          proposal={editing.copy ?? null}
          describe={editing.rule || editing.copy ? undefined : { needs: modelNeedOf({ setup, owner: canChangeAds }) }}
          builder
          canChangeAds={canChangeAds}
          accounts={options.data.accounts}
          refresh={refresh}
          // A rule like a suggested one takes the suggestion away.
          onSaved={() => void queryClient.invalidateQueries({ queryKey: SUGGESTIONS_KEY })}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {reviewing ? <ReviewDialog rule={reviewing} refresh={refresh} onClose={() => setReviewing(null)} /> : null}
    </>
  );
  const detail =
    openId === null
      ? undefined
      : (shown === 'checks' ? [...own, ...(rules.data?.items ?? [])] : [...(rules.data?.items ?? []), ...own]).find(
          (rule) => rule.id === openId,
        );
  const askForRules = <AskForAccess to="let you change rules" />;
  if (openId !== null) {
    return (
      <main className="flex flex-col gap-(--size-page-gutter) text-foreground">
        {canChat ? null : askForRules}
        {readOnly ? null : notReached}
        {readOnly || (finding && !detail) ? null : unchecked.bar}
        {detail ? problem : null}
        {formProblem}
        {detail && !readOnly ? (
          <RuleDetail
            rule={detail}
            onBack={back}
            onEdit={opens(detail) ? () => open(detail) : null}
            onDuplicate={opens(detail) && copyOf(detail) ? () => open(null, copyOf(detail) ?? undefined) : null}
            actions={
              canWrite && rules.data?.canDelete !== false ? (
                <DeleteRule rule={detail} refresh={refresh} onDeleted={back} onOpenChange={setDeleting} />
              ) : null
            }
            note={
              !canChat
                ? null
                : ownersOnly(detail)
                  ? `${OWNERS_RULE}${detail.active && canPause ? ' You can pause it.' : ''}`
                  : detail.draft === null
                    ? zernioOnly(detail)
                    : null
            }
            keepOpen={(editing !== null && Boolean(options.data?.accounts.length)) || reviewing !== null || deleting}
            follow={
              detail.madison ? (
                setup?.cloud ? (
                  <UsualSpendRow rule={detail} />
                ) : null
              ) : !canChat ? (
                <p className="border-b border-border px-3 py-2 text-sm">{followText(detail.follows ?? true)}</p>
              ) : (
                <FollowSwitch rule={detail} pending={follow.isPending} onChange={(follows) => follow.mutate({ rule: detail, follows })} />
              )
            }
          >
            {switchFor(detail)}
          </RuleDetail>
        ) : detail ? (
          <RuleDetail rule={detail} onBack={back} readOnly />
        ) : (
          <MissingRule
            loading={!rules.data && !rules.error}
            problem={problem ?? (finding ? unchecked.empty : null)}
            notShown={rules.data?.notShown ?? null}
            onBack={back}
          />
        )}
        {formAndReview}
      </main>
    );
  }

  /** In place of the list: no rule of a person is in it, and the page says what Madison has not done yet. */
  const showsEmpty = !readOnly && shown === 'rules' && !problem && rules.data?.items.length === 0 && unchecked.empty !== null;
  /** "New rule" makes a rule here; Zernio's builder is linked only when this page cannot make one. */
  const hasNewRule = !readOnly && !(rules.data && !canPause) && canWrite;
  return (
    <main className="flex flex-col gap-(--size-page-gutter) text-foreground">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 border-b border-border">
        <SubNav items={tabs} value={shown} onChange={setTab} rule={false} />
        <div className="flex flex-wrap items-center gap-1.5 pb-1.5">
          {readOnly || !canChat || (rules.data && !canPause) ? null : <StopAutomatic needed={stopNeeded} refresh={refresh} />}
          {hasNewRule ? (
            <Button size="sm" loading={editing !== null && options.isFetching && !options.data} onClick={() => open(null)}>
              <Plus aria-hidden /> New rule
            </Button>
          ) : null}
          {rules.data && canChat && !hasNewRule ? (
            <Button variant="outline" size="sm" asChild>
              <a href={rules.data.newRuleUrl} target="_blank" rel="noreferrer">
                {readOnly ? 'Create a rule' : 'Create in Zernio'}
                <ExternalLink aria-hidden />
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            </Button>
          ) : null}
        </div>
      </div>
      {canChat ? null : askForRules}
      {readOnly ? null : notReached}
      {readOnly || showsEmpty ? null : unchecked.bar}
      {formProblem}
      {/* With no list of rules, a change can still wait. `isError` is false while the list is read again. */}
      {readOnly ? null : (
        <RuleApprovals
          asking={
            rules.data
              ? rules.data.notShown !== null ||
                rules.data.items.some(({ approval }) => approval === 'ask') ||
                rules.data.unchecked.some(({ asks }) => asks)
              : rules.errorUpdateCount > 0
          }
          refresh={refreshChanges}
          shownError={said}
        />
      )}
      {problem}
      {rules.data?.notShown ? <NoticeBar tone="warning" title={rules.data.notShown} /> : null}
      {showsEmpty ? unchecked.empty : null}
      {shown === 'rules' && !problem && !showsEmpty ? (
        <RuleList
          rules={rules.data?.items}
          empty={rules.data ? whyNoRules(rules.data) : null}
          incomplete={Boolean(rules.data?.notShown)}
          open={show}
          focused={returnedTo}
        />
      ) : null}
      {/* The person's own rules come first, the suggestions after them: folded under one line once there are rules. They wait for the
          list, so they do not show open for a moment and then fold. */}
      {shown === 'rules' && !readOnly && canChat && (rules.data || rules.error) ? (
        <RuleSuggestions
          folded={Boolean(rules.data?.items.length)}
          shownError={said}
          // With an ad account that is not reached, the notice of the page names only that.
          saysReadOnly={Boolean(rules.data?.readOnlyBecause) && !rules.data?.notReached}
        />
      ) : null}
      {shown === 'checks' ? <RuleList rules={own} empty={null} open={show} focused={returnedTo} /> : null}
      {shown === 'changes' && !readOnly ? <RuleLog refresh={refreshChanges} canUndo={canApprove} shownError={said} /> : null}
      {formAndReview}
    </main>
  );
}

/** What the page says when the rule in the URL is not in the list: still loading, not read, or gone. */
function MissingRule({
  loading,
  problem,
  notShown,
  onBack,
}: {
  loading: boolean;
  problem: ReactNode;
  notShown: string | null;
  onBack: () => void;
}) {
  if (loading) return <Skeleton className="h-40 w-full rounded-lg" aria-busy="true" />;
  return (
    <div className="flex flex-col items-start gap-3">
      {problem ?? <Callout>{notShown ?? 'This rule is not in the list. It may have been deleted in Zernio.'}</Callout>}
      <Button variant="ghost" size="sm" onClick={onBack}>
        Back to the rules
      </Button>
    </div>
  );
}

/** The rules, one row each, in their natural order. */
function RuleList({
  rules,
  empty,
  incomplete = false,
  open,
  focused,
}: {
  /** Undefined while the list loads. */
  rules: UserRule[] | undefined;
  empty: ReactNode;
  /** The page names rules that are not in the list, so an empty list is not "no rules". */
  incomplete?: boolean;
  open: (id: string) => void;
  /** The rule whose row takes the focus when the list appears, after Back. */
  focused: string | null;
}) {
  if (!rules)
    return (
      <div className="flex flex-col gap-2" aria-busy="true">
        {[0, 1, 2].map((one) => (
          <Skeleton key={one} className="h-14 w-full rounded-lg" />
        ))}
      </div>
    );
  if (rules.length === 0) {
    if (incomplete) return null;
    return <EmptyState size="section" icon={ListChecks} title="No rules yet" message={empty} />;
  }
  return (
    <ul className="flex flex-col gap-2">
      {sortRules(rules, (rule) => rule).map((rule) => (
        <RuleRow key={`${rule.customerId}:${rule.id}`} rule={rule} onOpen={() => open(rule.id)} focus={rule.id === focused} />
      ))}
    </ul>
  );
}
