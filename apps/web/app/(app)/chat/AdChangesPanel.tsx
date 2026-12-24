'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Trash2 } from '@/components/ui/icons';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Checkbox } from '@/components/ui/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { toast } from '@/components/ui/sonner';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { StatusDot } from '@/components/ui/status-dot';
import { StatusPill, type PillVariant } from '@/components/ui/status-pill';
import { SubNav, type SubNavItem } from '@/components/ui/sub-nav';
import { WarningText } from '@/components/ui/marks';
import type { AdChangeParent } from '@madison/core/ads/zernio-reads';
import { getHierarchyLabel } from '@/libs/ads/config';
import { PlatformTile, adNetworkKey } from '@/libs/platform-icons';
import { EmptyState, MADISON_QUERY_KEY } from '../paged-list';
import { countChanges, isKeywordWrite, tagOfChanges, type ObjectTag } from './ad-change-summary';
import {
  batchOrder,
  buildAdChangeTree,
  countByLevel,
  groupByPlatform,
  type AccountNode,
  type LevelFilter,
  type StagedAdChange,
} from './ad-change-tree';
import { AdChangeSummary, describeCounts } from './AdChangeSummary';
import { canMoveSpend, ChangeLine, changeSummaryLine, idOfUnnamed, titleOf, warningsOf, type ChangeActions } from './ChangeLine';
import { decideAdChange, listAdChanges } from './chat-api';
import {
  confirmLines,
  dailyBudgetImpact,
  deleteWarning,
  isDecidable,
  networkName,
  selectionNotes,
  type BudgetImpact,
  type Decision,
  type RowState,
} from './staged-change-view';

/** A dialog's text, one sentence a line. */
const Lines = ({ lines }: { lines: string[] }) => (
  <>
    {lines.map((line, index) => (
      <span key={`${index}:${line}`} className="block">
        {line}
      </span>
    ))}
  </>
);

const AD_CHANGES_QUERY_KEY = [...MADISON_QUERY_KEY, 'ad-changes'];
const REFRESH_MS = 30_000;
/** Past this many changes each one starts folded to a few lines, so the list can be scanned. */
const OPEN_UP_TO = 20;

/** Sends one decision; the demo passes a fake, so nothing it shows reaches an ad network. */
export type DecideChange = (input: { changeId: string; decision: Decision; seen?: string }) => Promise<void>;

interface Batch {
  decision: Decision;
  order: StagedAdChange[];
  states: Map<string, RowState>;
  finished: boolean;
}

/** The changes this conversation staged that wait on staff. Read again when Madison's turn ends, since that is when it stages, and on a timer in case someone decided elsewhere. */
export function useStagedAdChanges({
  sessionId,
  busy,
  paused = false,
}: {
  sessionId: string | null;
  busy: boolean;
  /** A batch runs, and reads the list at its end: a small Zernio plan has 60 requests a minute, and each confirm needs some. */
  paused?: boolean;
}) {
  const query = useQuery({
    queryKey: [...AD_CHANGES_QUERY_KEY, sessionId],
    queryFn: () => (sessionId ? listAdChanges(sessionId) : { changes: [] }),
    enabled: sessionId !== null,
    refetchInterval: paused ? false : REFRESH_MS,
    retry: false,
  });
  const { refetch } = query;
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (wasBusy.current && !busy) void refetch();
    wasBusy.current = busy;
  }, [busy, refetch]);
  return query;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

type ObjectLevel = 1 | 2 | 3;

const objectWord = ({ platform, level }: { platform: string; level: ObjectLevel }) => getHierarchyLabel(platform, level);

function objectName({ parent, word }: { parent: AdChangeParent | null; word: string }): string {
  return parent?.name ?? (parent?.id ? `${word} ${parent.id}` : `Unnamed ${word.toLowerCase()}`);
}

// The networks' words and Zernio's seven stored ones, worded and toned as Zernio's ads tree shows them:
// `cancelled` is a deleted object and `completed` one that ended, both muted.
const STATUS_TONES: Record<string, 'success' | 'warning' | 'danger' | 'neutral'> = {
  active: 'success',
  enabled: 'success',
  paused: 'neutral',
  pending_review: 'warning',
  removed: 'danger',
  deleted: 'danger',
  cancelled: 'neutral',
  completed: 'neutral',
  error: 'danger',
  rejected: 'danger',
  archived: 'neutral',
  new: 'success',
};

// `new` is a campaign or ad group a new ad makes together with itself.
const STATUS_LABELS: Record<string, string> = {
  enabled: 'Active',
  new: 'New, made with the ad',
  pending_review: 'In review',
  cancelled: 'Deleted',
  completed: 'Ended',
};

/** "Pending_review" reads as code: a stored word shows as words. */
export const statusLabel = (key: string) => STATUS_LABELS[key] ?? capitalize(key.replace(/_/g, ' '));

/** "Active · Campaign": the object's state on the network now, then what kind of object it is. */
function ObjectMeta({ status, word, id }: { status: string | null; word: string; id: string | null }) {
  const key = status?.toLowerCase() ?? null;
  return (
    <span className="flex min-w-0 items-center gap-1.5 type-body-14 text-muted-foreground">
      {key ? (
        <>
          <StatusDot tone={STATUS_TONES[key] ?? 'neutral'} />
          <span>{statusLabel(key)}</span>
          <span aria-hidden>·</span>
        </>
      ) : null}
      <span className="truncate" title={id ? `${word} ID ${id}` : undefined}>
        {word}
      </span>
    </span>
  );
}

const TAGS: Record<ObjectTag, { label: string; variant: PillVariant; title: string }> = {
  new: { label: 'New', variant: 'info', title: 'This batch creates it' },
  changed: { label: 'Changed', variant: 'info', title: 'This batch changes it' },
  removed: { label: 'Removed', variant: 'danger', title: 'This batch deletes it' },
};

/**
 * A campaign, ad group or ad: its name, a New, Changed or Removed tag from its own changes, and its state, then the
 * changes to it. With none it is there to show where its children sit, untagged. Its children fold behind its chevron.
 */
function ObjectRow({
  parent,
  word,
  changes,
  inside = 0,
  children,
  ...actions
}: ChangeActions & {
  parent: AdChangeParent | null;
  word: string;
  changes: StagedAdChange[];
  /** The changes its fold hides: its own and those to the objects under it. */
  inside?: number;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  const name = objectName({ parent, word });
  const tag = tagOfChanges(changes);
  const header = (
    <span className="min-w-0 flex-1">
      <span className="flex min-w-0 items-start gap-1.5">
        <span className="min-w-0 break-words type-label-14 text-foreground" title={name}>
          {name}
        </span>
        {tag ? (
          <StatusPill
            label={TAGS[tag].label}
            variant={TAGS[tag].variant}
            suffix={tag === 'removed' ? <Trash2 aria-hidden /> : undefined}
            title={TAGS[tag].title}
            className="shrink-0"
          />
        ) : null}
      </span>
      <ObjectMeta status={parent?.status ?? null} word={word} id={parent?.id ?? null} />
      {children && !open && inside > 0 ? (
        <span className="block type-caption text-muted-foreground">{plural(inside, 'change', 'changes')} inside</span>
      ) : null}
    </span>
  );
  const own =
    changes.length > 0 ? (
      <ul className="pb-1" aria-label={`Changes to ${name}`}>
        {changes.map((change) => (
          <ChangeLine key={change.id} change={change} {...actions} />
        ))}
      </ul>
    ) : null;
  if (!children) {
    return (
      <li className="min-w-0">
        <div className="flex px-1 py-1">{header}</div>
        {own}
      </li>
    );
  }
  return (
    <li className="min-w-0">
      <Collapsible open={open} onOpenChange={setOpen}>
        {/* The group is the trigger, not the row: an ad group's trigger sits inside its campaign's row, never inside its trigger. */}
        <CollapsibleTrigger
          className="group/fold flex w-full min-w-0 items-start gap-1 rounded-sm px-1 py-1 text-left hover:bg-accent"
          aria-label={`${open ? 'Fold' : 'Unfold'} ${name}`}
        >
          <ChevronDown className="mt-1 size-3.5 shrink-0 -rotate-90 text-muted-foreground transition-transform group-data-[state=open]/fold:rotate-0" />
          {header}
        </CollapsibleTrigger>
        <CollapsibleContent>
          {own}
          <ul className="ml-2 border-l border-border pl-2" aria-label={`In ${name}`}>
            {children}
          </ul>
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

interface CountedNode {
  changes: StagedAdChange[];
  adGroups?: CountedNode[];
  ads?: CountedNode[];
}

/** The changes to these objects and to every object under them. */
const changesUnder = (nodes: CountedNode[]): number =>
  nodes.reduce((sum, node) => sum + node.changes.length + changesUnder(node.adGroups ?? []) + changesUnder(node.ads ?? []), 0);

function AccountBlock({ account, ...actions }: ChangeActions & { account: AccountNode }) {
  // Zernio's API v1 does not say which ad account a keyword write is for.
  const accountName = account.name ?? (account.adAccountId || 'ad account not given');
  const word = (level: ObjectLevel) => objectWord({ platform: account.platform, level });
  return (
    <section className="space-y-1" aria-label={`${networkName(account.platform)} ${accountName}`}>
      <h4 className="flex min-w-0 items-baseline gap-1.5 px-1">
        <span className="shrink-0 type-caption text-muted-foreground">Ad account</span>
        <span className="min-w-0 break-words type-label-14 text-foreground" title={account.adAccountId}>
          {accountName}
        </span>
      </h4>
      {/* A hairline between campaigns: each one starts a new subject. */}
      <ul aria-label="Staged ad changes" className="[&>li+li]:mt-2 [&>li+li]:border-t [&>li+li]:border-border [&>li+li]:pt-2">
        {account.campaigns.map((campaign) => (
          <ObjectRow
            key={campaign.key}
            parent={campaign.parent}
            word={word(1)}
            changes={campaign.changes}
            inside={changesUnder([campaign])}
            {...actions}
          >
            {campaign.adGroups.length > 0
              ? campaign.adGroups.map((group) => (
                  <ObjectRow
                    key={group.key}
                    parent={group.parent}
                    word={word(2)}
                    changes={group.changes}
                    inside={changesUnder([group])}
                    {...actions}
                  >
                    {group.ads.length > 0
                      ? group.ads.map((ad) => (
                          <ObjectRow key={ad.key} parent={ad.parent} word={word(3)} changes={ad.changes} {...actions} />
                        ))
                      : null}
                  </ObjectRow>
                ))
              : null}
          </ObjectRow>
        ))}
        {account.other.length > 0 ? (
          <li>
            {/* A heading of their own, so they never read as changes to the campaign listed last. */}
            <p className="px-1 py-1 type-label-14 text-foreground">{account.other.every(isKeywordWrite) ? 'Keywords' : 'Other changes'}</p>
            <ul aria-label="Other staged changes">
              {account.other.map((change) => (
                <ChangeLine key={change.id} change={change} {...actions} />
              ))}
            </ul>
          </li>
        ) : null}
      </ul>
    </section>
  );
}

/** One network: its logo and name once, then each of its ad accounts. */
function PlatformBlock({
  platform,
  accounts,
  total,
  ...actions
}: ChangeActions & { platform: string; accounts: AccountNode[]; total: number }) {
  return (
    <section className="space-y-2" aria-label={networkName(platform)}>
      <h3 className="flex min-w-0 items-center gap-2 border-b border-border px-1 pb-1.5">
        <PlatformTile platform={adNetworkKey(platform)} size="md" />
        <span className="min-w-0 flex-1 truncate type-label-14 text-foreground">{networkName(platform)}</span>
        <span className="shrink-0 type-body-14 tabular-nums text-muted-foreground">{plural(total, 'change', 'changes')}</span>
      </h3>
      {accounts.map((account) => (
        <AccountBlock key={account.key} account={account} {...actions} />
      ))}
    </section>
  );
}

function batchSummary(batch: Batch): { tone: 'success' | 'danger'; text: string; failures: { name: string; message: string }[] } {
  const failures = batch.order.flatMap((change) => {
    const state = batch.states.get(change.id);
    return state?.kind === 'failed'
      ? [{ name: `${titleOf(change)}${change.targetName ? `, ${change.targetName}` : ''}`, message: state.message }]
      : [];
  });
  const done = batch.order.length - failures.length;
  const verb = batch.decision === 'approve' ? 'confirmed on the ad network' : 'discarded';
  if (failures.length === 0) return { tone: 'success', text: `${plural(done, 'change', 'changes')} ${verb}.`, failures };
  return {
    tone: 'danger',
    // Not "not confirmed": after some errors the change can be on the ad network. The reason of each one says it.
    text: `${plural(done, 'change', 'changes')} ${verb}, ${failures.length} ${batch.decision === 'approve' ? 'with a problem' : 'not discarded'}.`,
    failures,
  };
}

const LEVEL_TABS: { value: Exclude<LevelFilter, 'all'>; label: string }[] = [
  { value: 'campaign', label: 'Campaigns' },
  { value: 'ad_group', label: 'Ad groups' },
  { value: 'ad', label: 'Ads' },
];

/** The levels the changes touch, as tabs with their counts; none when they touch one level only, since the list already is that level. */
function levelItems(changes: StagedAdChange[]): SubNavItem<LevelFilter>[] {
  const counts = countByLevel(changes);
  const others = changes.filter((change) => (change.level ?? 'other') === 'other');
  const tabs = [...LEVEL_TABS, { value: 'other' as const, label: others.every(isKeywordWrite) ? 'Keywords' : 'Other' }];
  const present = tabs.filter(({ value }) => counts[value] > 0).map((tab) => ({ ...tab, count: counts[tab.value] }));
  return present.length > 1 ? [{ value: 'all', label: 'All', count: changes.length }, ...present] : [];
}

/**
 * Decides the changes one after another, parents first, with the one-change call (there is no batch call), and keeps
 * going past a refusal so one stale change never blocks the rest. Each row shows its own result.
 */
function useBatchDecision({ decide, onRefused }: { decide: DecideChange; onRefused: (changeId: string) => void }) {
  const queryClient = useQueryClient();
  const [batch, setBatch] = useState<Batch | null>(null);
  const run = async ({ decision, changes }: { decision: Decision; changes: StagedAdChange[] }) => {
    const order = batchOrder(changes);
    const states = new Map<string, RowState>(order.map((change) => [change.id, { kind: 'waiting', decision }]));
    const show = (finished: boolean) => setBatch({ decision, order, states: new Map(states), finished });
    for (const change of order) {
      states.set(change.id, { kind: 'running', decision });
      show(false);
      try {
        await decide({ changeId: change.id, decision, ...(decision === 'approve' ? { seen: change.version } : {}) });
        states.set(change.id, { kind: 'done', decision });
      } catch (failure) {
        states.set(change.id, { kind: 'failed', decision, message: failure instanceof Error ? failure.message : String(failure) });
        if (decision === 'approve') onRefused(change.id);
      }
    }
    show(true);
    // The result is also a toast, with the reason of each change that failed: a refused approve can end the change, and
    // the list read again then no longer has its row.
    const { tone, text, failures } = batchSummary({ decision, order, states, finished: true });
    if (tone === 'success') toast.success(text, { duration: 8000 });
    else
      toast.error(text, {
        description: failures.map(({ name, message }) => `${name}: ${message}`).join('; '),
        duration: 20000,
      });
    await queryClient.invalidateQueries({ queryKey: AD_CHANGES_QUERY_KEY });
  };
  const settled = batch ? [...batch.states.values()].filter((state) => state.kind === 'done' || state.kind === 'failed').length : 0;
  return { batch, run, running: batch !== null && !batch.finished, settled };
}

/** The time the chips read, again every minute: a change can expire while the panel is open. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** The daily budget the selection moves, one line per currency, and what the sum leaves out. */
function ImpactLines({ impact }: { impact: BudgetImpact }) {
  if (impact.lines.length === 0 && impact.notes.length === 0) return null;
  return (
    <div className="break-words type-body-14" aria-label="Budget impact of the selection">
      {impact.lines.map((line) => (
        <p key={line} className="tabular-nums text-foreground">
          {line}
        </p>
      ))}
      {impact.notes.map((note) => (
        <p key={note} className="text-muted-foreground">
          {note}
        </p>
      ))}
    </div>
  );
}

function Footer({
  selected,
  selectable,
  notes,
  impact,
  batch,
  running,
  settled,
  disabledReason,
  onSelectAll,
  onDecide,
}: {
  selected: number;
  selectable: number;
  /** Where the other changes in view went (selectionNotes). */
  notes: string[];
  impact: BudgetImpact;
  batch: Batch | null;
  running: boolean;
  settled: number;
  disabledReason: string | undefined;
  onSelectAll: (on: boolean) => void;
  onDecide: (decision: Decision) => void;
}) {
  const progress = batch && running ? `${Math.min(settled + 1, batch.order.length)} of ${batch.order.length}` : null;
  const none = selected === 0 ? 'Nothing selected' : undefined;
  const blocked = disabledReason ?? none;
  const all = selectable > 0 && selected === selectable;
  return (
    <div className="shrink-0 space-y-1.5 border-t border-border p-1.5">
      <div className="flex min-w-0 items-start gap-2 px-1">
        <Checkbox
          className="mt-0.5"
          checked={all ? true : selected > 0 ? 'indeterminate' : false}
          disabled={disabledReason !== undefined || selectable === 0}
          onCheckedChange={() => onSelectAll(!all)}
          aria-label={all ? 'Select none' : 'Select all'}
        />
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="type-label-14 text-foreground">
            {selected} of {plural(selectable, 'change', 'changes')} selected
          </p>
          {notes.map((note) => (
            <p key={note} className="type-caption text-muted-foreground">
              {note}
            </p>
          ))}
          <ImpactLines impact={impact} />
        </div>
      </div>
      <div className="flex items-center gap-1.5">
        <Button variant="ghost" disabled={blocked !== undefined} onClick={() => onDecide('reject')} title={blocked}>
          {running && batch?.decision === 'reject' ? `Discarding ${progress}…` : `Discard ${selected}`}
        </Button>
        <Button className="flex-1" disabled={blocked !== undefined} onClick={() => onDecide('approve')} title={blocked}>
          {running && batch?.decision === 'approve' ? (
            <>
              <Spinner />
              Confirming {progress}…
            </>
          ) : (
            `Confirm ${plural(selected, 'change', 'changes')}`
          )}
        </Button>
      </div>
    </div>
  );
}

/** The most changes the confirm dialog lists one by one, with every later one that deletes, can start or raise spend, or has a warning; it counts the rest. */
const LISTED = 12;

/** The changes a batch takes, as the confirm dialog lists them: where each one goes, and what it does. */
function BatchList({ changes }: { changes: StagedAdChange[] }) {
  const rows = batchOrder(changes).filter(
    (change, at) => at < LISTED || canMoveSpend(change) || warningsOf(change).length > 0 || deleteWarning([change]) !== null,
  );
  const more = changes.length - rows.length;
  return (
    <div className="max-h-60 overflow-y-auto rounded-md border border-border">
      <ul aria-label="Changes in this batch" className="divide-y divide-border type-body-14">
        {rows.map((change) => {
          const name = change.targetName ?? change.ad?.name ?? change.adGroup?.name ?? change.campaign?.name ?? null;
          const object = [name, idOfUnnamed(change)].filter(Boolean).join(' · ');
          return (
            <li key={change.id} className="min-w-0 px-2 py-1">
              <p className="break-words type-caption text-muted-foreground">
                {networkName(change.platform)} · {change.adAccountName ?? change.adAccountId}
                {object ? ` · ${object}` : ''}
              </p>
              <p className="break-words text-foreground">{changeSummaryLine(change)}</p>
              {warningsOf(change).map((note) => (
                <WarningText key={note}>{note}</WarningText>
              ))}
            </li>
          );
        })}
        {more > 0 ? <li className="px-2 py-1 text-muted-foreground">and {plural(more, 'other change', 'other changes')}</li> : null}
      </ul>
    </div>
  );
}

/**
 * The ad changes Madison staged, by network, ad account, campaign, ad group and ad: each object with its state, and each
 * change with every value it sets and its ads as they will show. Staff pick the changes to confirm or discard. Madison can only stage: its server refuses a direct write and the confirm, so
 * nothing reaches an ad network before someone confirms here.
 */
export function AdChangesPanel({
  changes,
  loading,
  error,
  busy,
  decide = decideAdChange,
  canDecide = true,
  onAsk = null,
  onRunning,
}: {
  changes: StagedAdChange[];
  loading: boolean;
  error: string | null;
  busy: boolean;
  /** The call that decides one change; the demo passes a fake. */
  decide?: DecideChange;
  /** False for a member of a cloud workspace: the changes show, and only an owner confirms or discards them. */
  canDecide?: boolean;
  /** Puts a request about one change in the composer. */
  onAsk?: ((text: string) => void) | null;
  /** Tells the sidebar that a batch runs, so it stays open until the batch ends. */
  onRunning?: (running: boolean) => void;
}) {
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const now = useNow();
  const [filter, setFilter] = useState<LevelFilter>('all');
  const [discardError, setDiscardError] = useState<string | null>(null);
  /**
   * What staff ticked or unticked, by change id. A change nobody touched starts selected, unless Zernio did not give its
   * values: that one is never confirmed unseen.
   */
  const [choices, setChoices] = useState<ReadonlyMap<string, boolean>>(new Map());
  const choose = (ids: string[], on: boolean) => setChoices((current) => new Map([...current, ...ids.map((id) => [id, on] as const)]));
  // A change that was not confirmed loses its tick: a second click takes it only after a new look.
  const { batch, run, running, settled } = useBatchDecision({ decide, onRefused: (id) => choose([id], false) });
  useEffect(() => {
    onRunning?.(running);
    return () => onRunning?.(false);
  }, [running, onRunning]);
  // While a batch runs, a change it decided stays on screen with its mark even if the list is read again meanwhile.
  const shown = running && batch ? [...changes, ...batch.order.filter((change) => !changes.some(({ id }) => id === change.id))] : changes;
  const tabs = levelItems(shown);
  const level = tabs.some((tab) => tab.value === filter) ? filter : 'all';
  const platforms = groupByPlatform(buildAdChangeTree({ changes: shown, filter: level }));
  const decided = (change: StagedAdChange) => batch?.states.get(change.id)?.kind === 'done';
  // The selection is what the level tab shows: a confirm never takes changes that are not on screen.
  const inView = level === 'all' ? shown : shown.filter((change) => (change.level ?? 'other') === level);
  const selectable = inView.filter((change) => isDecidable({ change, now }) && !decided(change));
  const picked = selectable.filter((change) => choices.get(change.id) ?? !change.unread);
  const selected = new Set(picked.map(({ id }) => id));
  const impact = dailyBudgetImpact(picked);
  const disabledReason = !canDecide
    ? 'Only the owner can confirm'
    : busy
      ? 'Madison is still answering'
      : running
        ? 'A batch is running'
        : changes.length === 0
          ? 'Nothing staged'
          : undefined;

  const onDecide = async (decision: Decision) => {
    setDiscardError(null);
    const count = plural(picked.length, 'change', 'changes');
    const what = describeCounts({ counts: countChanges(picked), platforms: [...new Set(picked.map(({ platform }) => platform))] });
    const approved =
      decision === 'approve'
        ? await confirm({
            title: `Confirm ${count}?`,
            description: <Lines lines={confirmLines([what, ...impact.lines, ...impact.notes, deleteWarning(picked) ?? ''])} />,
            extra: <BatchList changes={picked} />,
            confirmLabel: `Confirm ${count}`,
            tone: 'default',
          })
        : await confirm({
            title: `Discard ${count}?`,
            extra: <BatchList changes={picked} />,
            confirmLabel: `Discard ${count}`,
          });
    if (approved) await run({ decision, changes: picked });
  };

  const onDiscard = async (change: StagedAdChange) => {
    setDiscardError(null);
    try {
      await decide({ changeId: change.id, decision: 'reject' });
    } catch (failure) {
      setDiscardError(failure instanceof Error ? failure.message : String(failure));
    }
    await queryClient.invalidateQueries({ queryKey: AD_CHANGES_QUERY_KEY });
  };
  const onSelect = (change: StagedAdChange, on: boolean) => choose([change.id], on);
  const onSelectAll = (on: boolean) =>
    choose(
      selectable.map(({ id }) => id),
      on,
    );
  const actions: ChangeActions = {
    states: batch?.states ?? null,
    onDiscard: disabledReason ? null : (change) => void onDiscard(change),
    startOpen: shown.length <= OPEN_UP_TO,
    selected,
    onSelect: disabledReason ? null : onSelect,
    onAsk,
    now,
  };

  // No label on this panel: ad blockers hide a div labelled "Ads" (EasyList `##div[aria-label="Ads"]`), which left the tab blank.
  return (
    <>
      {tabs.length > 0 ? (
        <SubNav aria-label="Change level" size="sm" items={tabs} value={level} onChange={setFilter} className="shrink-0 px-1.5" />
      ) : null}
      <div role="tabpanel" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-1.5">
        {error ? <Callout tone="danger">{error}</Callout> : null}
        {discardError ? <Callout tone="danger">{discardError}</Callout> : null}
        {loading ? (
          <div className="space-y-1.5" aria-label="Loading staged ad changes">
            <Skeleton className="h-(--size-control-md) w-full" />
            <Skeleton className="h-(--size-control-md) w-full" />
          </div>
        ) : shown.length === 0 && !error ? (
          <EmptyState>No staged ad changes</EmptyState>
        ) : (
          <>
            <AdChangeSummary changes={shown} />
            {platforms.map((node) => (
              <PlatformBlock key={node.platform} {...node} {...actions} />
            ))}
          </>
        )}
      </div>
      {shown.length > 0 ? (
        <Footer
          selected={picked.length}
          selectable={selectable.length}
          notes={selectionNotes({ inView, selectable, picked, now, decided })}
          impact={impact}
          batch={batch}
          running={running}
          settled={settled}
          disabledReason={disabledReason}
          onSelectAll={onSelectAll}
          onDecide={(decision) => void onDecide(decision)}
        />
      ) : null}
    </>
  );
}
