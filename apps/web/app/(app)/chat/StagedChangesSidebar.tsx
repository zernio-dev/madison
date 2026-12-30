'use client';

import { useEffect, useRef, useState } from 'react';
import { whoIs } from '@madison/core/madison/owner-identity';
import { ErrorCircle, ScrollText } from '@/components/ui/icons';
import { GitCommitHorizontal } from '@/components/shell/madison-icons';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { ResizeHandle, type ResizableWidth } from '@/components/ui/resize-handle';
import { SectionHeader } from '@/components/ui/section-header';
import { toast } from '@/components/ui/sonner';
import { useSidebarRoomFor } from '@/components/ui/sidebar';
import { SubNav, type SubNavItem } from '@/components/ui/sub-nav';
import { useLasting } from '@/hooks/use-lasting';
import { useMediaQuery } from '@/hooks/use-media-query';
import { AskForAccess, useAccess } from '../access';
import { EmptyState } from '../paged-list';
import { isSending, useAdBatch, useBatchNotice, type DecideChange, type Standing } from './ad-batch';
import { AdChangesPanel, useStagedAdChanges } from './AdChangesPanel';
import { confirmAdChanges, decideAdChange, type PushedChange } from './chat-api';
import { PlanForm, type PlanRequest, type Respond } from './RequestCard';
import type { StagedConflict } from '@madison/core/madison/brain/store/chat-staged';
import type { ReportEvent } from '@madison/core/madison/chart-spec';
import type { StagedAdChange } from './ad-change-tree';
import { ChangedFiles, StagedFileRow, unshownNote } from './StagedFiles';
import { useCloseAtWidth } from './use-close-at-width';
import { isOnItsWay, PublishedFilesList, PushedChangesPanel, pushedWords, usePushedChanges } from './PushedChanges';
import type { PublishedFiles, StagedDecision, StagedFile } from './transcript';

interface Props {
  /** The open conversation, whose staged ad changes are read from the service; null where there is none to read (the report demo). */
  sessionId: string | null;
  /** Made-up ad changes to show in place of the service's (the demo), decided with `demoDecide`, a fake. */
  demoAdChanges?: StagedAdChange[];
  demoDecide?: DecideChange;
  /** Puts a request about one staged ad change in the composer. */
  onAsk?: (text: string) => void;
  staged: StagedFile[];
  lastDecision: StagedDecision | null;
  /** Every publish of files from this conversation, oldest first. */
  published?: PublishedFiles[];
  /** True until the conversation is read: what it staged and published is not known before. */
  loading?: boolean;
  /** The conversation cannot be read, and the chat says so: the errors of its lists alone are nothing to show. */
  unread?: boolean;
  /** True while Madison is answering: the set may still change, so nobody decides on it yet. */
  busy: boolean;
  /** True while a decision is being sent. */
  deciding: boolean;
  /** Why the last Publish or Discard was refused; the files are still staged. */
  decisionError: string | null;
  /** The files that changed in the brain after Madison started these edits, when that is why the last Publish was refused. */
  conflict?: StagedConflict | null;
  /** They changed once more after the person chose to publish over them. */
  conflictAgain?: boolean;
  width: ResizableWidth;
  /** `over`: the comparison that the person decides on. A publish goes over the changed files as they saw them. */
  onDecide: (decision: 'approve' | 'reject', over?: StagedConflict) => void;
  /** The plan waiting for approval, if any: it gets its own tab, opened when it arrives. */
  plan: { request: PlanRequest; pending: boolean; onRespond: Respond } | null;
  /** The reports Madison published in this conversation, oldest first. */
  reports: ReportEvent[];
  onOpenReport: (reportId: string) => void;
  /** Below `xl` the panel has no room beside the chat: it opens as a drawer from the bar above the composer. */
  drawerOpen?: boolean;
  onDrawerOpenChange?: (open: boolean) => void;
}

type Kind = 'knowledge' | 'ads' | 'plan' | 'reports';

type AdsPart = 'pending' | 'pushed';
/** On the way to a confirmed change that failed. */
const FAILED_MARK = { icon: ErrorCircle, title: 'An ad change failed' };

/** Demo changes never reach the real decide call, even when no fake is given. */
const refuseDemo = async () => {
  throw new Error('Demo data cannot be decided.');
};

const NONE_PUBLISHED: PublishedFiles[] = [];

/** The last decision, in one line. */
function decisionSummary(decision: StagedDecision): string {
  const by = decision.by ? ` by ${whoIs(decision.by)}` : '';
  if (decision.kind === 'discarded') return `Discarded ${decision.files.length === 1 ? '1 file' : `${decision.files.length} files`}${by}`;
  const sha = decision.sha ? decision.sha.slice(0, 7) : null;
  if (decision.pushed && sha) return `Published ${sha} to main${by}`;
  // The cloud publishes to the workspace's brain store: a version of the brain, not a git commit, so no sha.
  if (decision.pushed) return `Published to the brain${by}`;
  if (sha) return `Committed ${sha}, push failed${decision.error ? `: ${decision.error}` : ''}`;
  return `Commit failed${decision.error ? `: ${decision.error}` : ''}`;
}

/** The files with their diffs, then one bar to publish or discard them all, as the Ads tab does. */
function KnowledgePanel({
  staged,
  lastDecision,
  published = NONE_PUBLISHED,
  busy,
  deciding,
  decisionError,
  conflict = null,
  conflictAgain = false,
  onDecide,
}: Pick<
  Props,
  'staged' | 'lastDecision' | 'published' | 'busy' | 'deciding' | 'decisionError' | 'conflict' | 'conflictAgain' | 'onDecide'
>) {
  const { canChat } = useAccess();
  // The changed files are shown on their own, against the brain as it is now; the rest as they were staged.
  const changed = new Set(conflict?.files.map(({ path }) => path));
  const rest = staged.filter(({ path }) => !changed.has(path));
  const disabledReason = busy ? 'Madison is still answering' : deciding ? 'Publishing' : staged.length === 0 ? 'Nothing staged' : undefined;
  return (
    <>
      <div role="tabpanel" aria-label="Knowledge" className="relative flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-1.5">
        {conflict && staged.length > 0 ? <ChangedFiles conflict={conflict} again={conflictAgain} /> : null}
        {staged.length === 0 && published.length === 0 ? (
          <EmptyState>Knowledge edits Madison makes in this conversation wait here until you publish or discard them.</EmptyState>
        ) : rest.length > 0 ? (
          <ul className="space-y-1.5" aria-label="Staged files">
            {rest.map((file) => (
              <StagedFileRow key={file.path} file={file} defaultOpen={staged.length <= 3} note={unshownNote(file)} />
            ))}
          </ul>
        ) : null}
        {/* A publish that worked is the first of the list below. */}
        {lastDecision && !(lastDecision.kind === 'committed' && lastDecision.pushed) ? (
          <p className="px-1.5 type-caption text-muted-foreground" role="status">
            {decisionSummary(lastDecision)}
          </p>
        ) : null}
        <PublishedFilesList published={published} />
      </div>
      {decisionError && !conflict && staged.length > 0 ? (
        <div className="shrink-0 border-t border-border p-1.5">
          <Callout tone="danger">{decisionError}</Callout>
        </div>
      ) : null}
      {staged.length > 0 && !canChat ? (
        <div className="shrink-0 border-t border-border p-3">
          <AskForAccess to="let you publish changes of the brain" />
        </div>
      ) : staged.length > 0 ? (
        <div className="flex shrink-0 items-center gap-1.5 border-t border-border p-1.5">
          <Button
            variant="ghost"
            disabled={disabledReason !== undefined}
            onClick={() => (conflict ? onDecide('reject', conflict) : onDecide('reject'))}
            title={disabledReason ?? 'Throw away every staged change'}
          >
            Discard
          </Button>
          <Button
            className="flex-1"
            disabled={disabledReason !== undefined}
            onClick={() => (conflict ? onDecide('approve', conflict) : onDecide('approve'))}
            title={
              disabledReason ??
              (conflict
                ? 'Publish every staged change; the files that changed in the brain get your version'
                : 'Publish every staged change at once')
            }
          >
            <GitCommitHorizontal />
            {deciding ? 'Publishing…' : conflict ? 'Publish my version' : 'Publish'}
          </Button>
        </div>
      ) : null}
    </>
  );
}

function ReportsPanel({ reports, onOpenReport }: Pick<Props, 'reports' | 'onOpenReport'>) {
  return (
    <div role="tabpanel" aria-label="Reports" className="relative flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-1.5">
      {reports.length === 0 ? (
        <EmptyState>Reports Madison publishes in this conversation show here, to open, copy and share.</EmptyState>
      ) : (
        <ul className="space-y-0.5" aria-label="Reports">
          {reports.map((report) => (
            <li key={report.reportId}>
              <Button
                variant="ghost"
                size="sm"
                className="h-auto w-full justify-start gap-2 px-1.5 py-1.5 text-left"
                onClick={() => onOpenReport(report.reportId)}
              >
                <ScrollText className="shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate type-label-14 text-foreground">{report.title}</span>
                  {report.summary ? <span className="block truncate type-body-14 text-muted-foreground">{report.summary}</span> : null}
                </span>
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A plan that arrives opens its own tab; otherwise the tab picked last, or `first`. */
function shownKind({
  picked,
  planId,
  first,
}: {
  picked: { planId: string | null; kind: Kind } | null;
  planId: string | null;
  first: Kind;
}): Kind {
  if (planId && picked?.planId !== planId) return 'plan';
  if (!picked || (picked.kind === 'plan' && !planId)) return first;
  return picked.kind;
}

/** Opens `kind` when its list grows: a change staged while the sidebar shows another tab is not missed. */
function useOpenOnGrowth({
  count,
  kind,
  planId,
  open,
}: {
  count: number;
  kind: Kind;
  planId: string | null;
  open: (picked: { planId: string | null; kind: Kind }) => void;
}) {
  const seen = useRef(0);
  useEffect(() => {
    const grew = count > seen.current;
    seen.current = count;
    if (grew) open({ planId, kind });
  }, [count, kind, planId, open]);
}

/**
 * Changes Madison proposes in the open conversation, by kind: the ad changes it staged (first, the main thing staff
 * decide here), knowledge, the files it edited in the conversation's own worktree, and the plan it waits on approval for. One Publish commits everything staged to main as one commit; Discard throws it all away. Until
 * someone decides, the changes stay with the conversation. The Reports tab lists what Madison published in it.
 */
export function StagedChangesSidebar({
  sessionId,
  demoAdChanges,
  demoDecide,
  onAsk,
  staged,
  lastDecision,
  published = NONE_PUBLISHED,
  loading = false,
  unread = false,
  busy,
  deciding,
  decisionError,
  conflict = null,
  conflictAgain = false,
  width,
  onDecide,
  plan,
  reports,
  onOpenReport,
  drawerOpen = false,
  onDrawerOpenChange = () => {},
}: Props) {
  const { canApprove } = useAccess();
  const planId = plan?.request.requestId ?? null;
  const [picked, setPicked] = useState<{ planId: string | null; kind: Kind } | null>(null);
  const chat = sessionId ?? 'demo';
  const adBatch = useAdBatch(chat);
  const adBatchRunning = adBatch !== null && !adBatch.finished;
  const adChanges = useStagedAdChanges({ sessionId, busy, paused: isSending(adBatch) });
  const pushed = usePushedChanges(demoAdChanges ? null : sessionId);
  const stagedAds = demoAdChanges ?? stillStaged(adChanges.data?.changes, pushed);
  const cameBack = pushed.returned.flatMap(({ changeId, reason }) => (reason ? [{ changeId, reason }] : []));
  const stopped = pushed.returned.flatMap(({ changeId, reason }) => (reason ? [] : [changeId]));
  const standing: Standing = new Map([
    ...cameBack.map(({ changeId }) => [changeId, 'not_sent'] as const),
    ...pushed.pushedIds.map((id) => [id, 'pushed'] as const),
    ...[...pushed.changes, ...pushed.open].map(({ changeId, outcome }) => [changeId, outcome] as const),
  ]);
  useBatchNotice({ chat, standing, stopped });
  const hasFailed = pushed.open.some(({ outcome }) => outcome === 'failed');
  const [pickedAds, setPickedAds] = useState<AdsPart | null>(null);
  // A first read of the staged changes that fails shows under Pending, with its error. A later one leaves the person where they are.
  const onlyPushed =
    stagedAds.length === 0 &&
    pushed.open.length === 0 &&
    !adBatchRunning &&
    !adChanges.isLoadingError &&
    (pushed.changes.length > 0 || pushed.isLoadingError);
  const adsPart = pickedAds ?? (onlyPushed ? 'pushed' : 'pending');
  // Ads has the changes that wait on staff most. A conversation that has only published files opens on them.
  const noAds =
    adChanges.data?.changes.length === 0 &&
    pushed.data !== undefined &&
    pushed.changes.length + pushed.open.length === 0 &&
    !adBatchRunning;
  const kind = shownKind({ picked, planId, first: noAds && published.length > 0 ? 'knowledge' : 'ads' });
  // Another person or tab may have confirmed what waits no more.
  const waiting = useRef(stagedAds.length);
  const { refetch: readPushed } = pushed;
  useEffect(() => {
    if (stagedAds.length < waiting.current && sessionId && !demoAdChanges) void readPushed();
    waiting.current = stagedAds.length;
  }, [stagedAds.length, sessionId, demoAdChanges, readPushed]);
  useOpenOnGrowth({
    count: stagedAds.length,
    kind: 'ads',
    planId,
    open: (next) => {
      setPicked(next);
      setPickedAds(null);
    },
  });
  useOpenOnGrowth({ count: staged.length, kind: 'knowledge', planId, open: setPicked });
  const kinds: SubNavItem<Kind>[] = [
    { value: 'ads', label: 'Ads', ...(hasFailed ? FAILED_MARK : {}) },
    { value: 'knowledge', label: 'Knowledge' },
    ...(plan ? [{ value: 'plan' as const, label: 'Plan' }] : []),
    { value: 'reports', label: 'Reports' },
  ];
  const adsParts: SubNavItem<AdsPart>[] = [
    { value: 'pending', label: 'Pending', ...(hasFailed ? FAILED_MARK : {}) },
    { value: 'pushed', label: 'Pushed' },
  ];
  useCloseAtWidth({ open: drawerOpen, query: WIDE_ENOUGH, close: () => onDrawerOpenChange(false) });
  // With nothing to show there is no panel and no space for one. A failed read of the ad changes still shows, with its error.
  const empty =
    stagedAds.length === 0 &&
    staged.length === 0 &&
    plan === null &&
    reports.length === 0 &&
    pushed.changes.length + pushed.open.length === 0 &&
    (unread || !pushed.isError) &&
    // The first confirm of a conversation empties Pending a moment before Pushed has it.
    !(drawerOpen && pushed.isFetching) &&
    published.length === 0 &&
    (unread || !adChanges.error) &&
    !adBatchRunning;
  // The navigation folds while the panel is beside the chat. It waits with a panel that can come: while the changes are read, and,
  // once the panel was here, until Madison has answered (an approved plan goes, then the changes come, the files after the answer).
  const beside = useMediaQuery(WIDE_ENOUGH);
  const [wasShown, setWasShown] = useState(false);
  if (!empty && !wasShown) setWasShown(true);
  const idle = useLasting(!busy, FILES_COME_MS);
  const canCome = loading || adChanges.isFetching || pushed.isFetching || (wasShown && !idle);
  useSidebarRoomFor(beside && empty && canCome ? null : beside && !empty);
  useEffect(() => {
    if (empty && drawerOpen) onDrawerOpenChange(false);
  }, [empty, drawerOpen, onDrawerOpenChange]);
  // The result of Publish or Discard empties the panel, so it is told in a toast and not left in the panel.
  // A decision that is made now is told in a toast. One that comes with the history of the conversation (a reload, another
  // conversation) is not: it is told only when files were waiting here just before.
  const waited = useRef(staged.length > 0);
  const told = useRef(lastDecision);
  useEffect(() => {
    if (lastDecision && lastDecision !== told.current && waited.current) {
      const say = lastDecision.kind === 'discarded' || lastDecision.pushed ? toast.success : toast.error;
      say(decisionSummary(lastDecision), { duration: 8000 });
    }
    told.current = lastDecision;
    waited.current = staged.length > 0;
  }, [lastDecision, staged.length]);
  const panels = (
    <>
      {/* In the drawer, the close button is in this row. */}
      <SectionHeader className="shrink-0 justify-between max-xl:h-12">
        <h2 className="truncate">Changes</h2>
      </SectionHeader>
      <SubNav
        aria-label="Kinds of changes"
        items={kinds}
        value={kind}
        onChange={(next) => setPicked({ planId, kind: next })}
        className="shrink-0 px-1.5"
      />
      {kind === 'plan' && plan ? (
        <div role="tabpanel" aria-label="Plan" className="relative min-h-0 flex-1 overflow-y-auto">
          <PlanForm request={plan.request} pending={plan.pending} onRespond={plan.onRespond} />
        </div>
      ) : null}
      {kind === 'ads' && !demoAdChanges ? (
        <SubNav
          aria-label="Ad changes"
          variant="pill"
          size="sm"
          items={adsParts}
          value={adsPart}
          onChange={setPickedAds}
          className="shrink-0 px-1.5 pt-1.5"
        />
      ) : null}
      {kind === 'ads' && adsPart === 'pushed' ? <PushedChangesPanel pushed={pushed} /> : null}
      {/* It holds the choice of the person and the batch that runs, so it stays while Pushed is open. */}
      {kind === 'ads' ? (
        <div hidden={adsPart !== 'pending'} className={adsPart === 'pending' ? 'contents' : undefined}>
          <AdChangesPanel
            changes={stagedAds}
            loading={adChanges.isLoading}
            error={adChanges.error ? adChanges.error.message : null}
            busy={busy}
            decide={demoAdChanges ? (demoDecide ?? refuseDemo) : (input) => decideAdChange({ ...input, sessionId })}
            canDecide={demoAdChanges ? true : canApprove && adChanges.data?.canDecide !== false}
            onAsk={onAsk ?? null}
            sessionId={demoAdChanges ? null : sessionId}
            confirmTogether={demoAdChanges || !sessionId ? null : (changes) => confirmAdChanges({ sessionId, changes })}
            confirmed={pushed.open}
            returned={cameBack}
            standing={standing}
          />
        </div>
      ) : null}
      {kind === 'reports' ? <ReportsPanel reports={reports} onOpenReport={onOpenReport} /> : null}
      {kind === 'knowledge' ? (
        <KnowledgePanel
          staged={staged}
          lastDecision={lastDecision}
          published={published}
          busy={busy}
          deciding={deciding}
          decisionError={decisionError}
          conflict={conflict}
          conflictAgain={conflictAgain}
          onDecide={onDecide}
        />
      ) : null}
    </>
  );
  if (empty) return null;
  return (
    <>
      <aside
        aria-label="Changes"
        style={{ width: width.width }}
        className="relative hidden shrink-0 flex-col border-l border-border bg-card xl:flex"
      >
        <ResizeHandle edge="left" label="Resize changes" panel={width} />
        {drawerOpen ? null : panels}
      </aside>
      <Sheet open={drawerOpen} onOpenChange={onDrawerOpenChange}>
        <SheetContent side="right" size="md" className="flex flex-col gap-0 p-0">
          <SheetTitle className="sr-only">Changes</SheetTitle>
          {panels}
        </SheetContent>
      </Sheet>
    </>
  );
}

/** What waits for a person: one that is on its way can still be staged at Zernio, and the list can be older than its end. */
const stillStaged = (
  staged: StagedAdChange[] = [],
  { open, pushedIds }: { open: PushedChange[]; pushedIds: string[] },
): StagedAdChange[] => {
  const decided = new Set([...pushedIds, ...open.filter(isOnItsWay).map(({ changeId }) => changeId)]);
  return staged.filter(({ id }) => !decided.has(id));
};

/** The files of an answer are read after it: this long, the navigation waits for them. */
const FILES_COME_MS = 3000;

/** The width from which the panel sits beside the chat (`xl`). */
const WIDE_ENOUGH = '(min-width: 80rem)';

const changeWords = ({ ads, files }: { ads: number; files: number }) =>
  [
    ads > 0 ? `${ads} ${ads === 1 ? 'ad change' : 'ad changes'}` : null,
    files > 0 ? `${files} ${files === 1 ? 'knowledge edit' : 'knowledge edits'}` : null,
  ]
    .filter(Boolean)
    .join(' and ');

/** Below `xl`, where the panel is hidden: what waits on staff in this conversation, else what was pushed from it, and the way to it. */
export function StagedChangesBar({
  sessionId,
  busy,
  files,
  published,
  plan,
  onReview,
}: {
  sessionId: string;
  busy: boolean;
  files: number;
  /** How many knowledge files were published. */
  published: number;
  plan: boolean;
  onReview: () => void;
}) {
  const { canChat, canApprove } = useAccess();
  const staged = useStagedAdChanges({ sessionId, busy }).data;
  const pushed = usePushedChanges(sessionId);
  const ads = stillStaged(staged?.changes, pushed).length;
  const changes = changeWords({ ads, files });
  const done = pushed.isLoadingError
    ? 'The pushed changes did not load'
    : pushedWords({ changes: pushed.changes, open: pushed.open, more: pushed.hasNextPage, files: published });
  const waits = Boolean(changes) || plan;
  if (!waits && !done) return null;
  // The person decides all that waits: the ad changes with one level, the files and the plan with another.
  const decides = canChat && (ads === 0 || (canApprove && staged?.canDecide !== false));
  const waiting = `${changes ? `${changes}${plan ? ' and a plan' : ''}` : 'A plan'} ${ads + files + (plan ? 1 : 0) === 1 ? 'waits' : 'wait'} for ${decides ? 'your ' : ''}approval`;
  return (
    <section
      aria-label={waits ? 'Waiting for approval' : 'Pushed'}
      className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 py-1 pl-3 pr-1 text-sm xl:hidden"
    >
      <span className="min-w-0 flex-1 truncate">{waits ? waiting : done}</span>
      <Button type="button" variant="outline" size="sm" onClick={onReview} className="shrink-0">
        {waits && decides ? 'Review' : 'View'}
      </Button>
    </section>
  );
}
