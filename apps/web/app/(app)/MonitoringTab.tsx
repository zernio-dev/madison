'use client';

import type { ReactNode } from 'react';
import type { ChangesPage, FeedResponse, HistoryPage, JobsPage, ProblemsPage } from '@madison/core/madison';
import { Button, mediumControlsInRow } from '@/components/ui/button';
import { type ChangeNarrowing, ChangeFilters, ChangesList, NO_CHANGE_FILTERS } from './ChangesList';
import { clearAllAction, FilterButton, ListActions } from './filters';
import { HistoryFilters, HistoryList } from './HistoryList';
import { JobsTable } from './JobsTable';
import { CARD_BESIDE_LIST, LIST_BESIDE_CARD } from './list-table';
import { ALL, ErrorBanner, isNarrowed, ListSkeleton, usePagedList } from './paged-list';
import { ProblemsByCheck } from './ProblemsByCheck';
import { IMPORTANT, OPEN_ONLY, ProblemFilters, ProblemsPanel } from './ProblemsPanel';
import { DaysFilter, ScopeFields, type Scope } from './ScopeFilters';
import { emptyOf } from './unwatched';
import { useClearSignal } from './use-clear-signal';

export type MonitorView = 'signals' | 'changes' | 'runs';

export interface MonitorState extends Required<Scope> {
  severity: string;
  checkKey: string;
  showCleared: string;
  openOnly: string;
  showHistory: boolean;
  historySeverity: string;
  historyType: string;
  changes: ChangeNarrowing;
}

const MONITOR_DEFAULT_DAYS = '7';
export const DEFAULT_MONITOR: MonitorState = {
  days: MONITOR_DEFAULT_DAYS,
  campaignId: ALL,
  adGroupId: ALL,
  severity: ALL,
  checkKey: ALL,
  showCleared: ALL,
  openOnly: OPEN_ONLY,
  showHistory: false,
  historySeverity: ALL,
  historyType: ALL,
  changes: NO_CHANGE_FILTERS,
};
const PROBLEMS_PER_PAGE = 25;
const HISTORY_PER_PAGE = 50;
const CHANGES_PER_PAGE = 50;
const JOBS_PER_PAGE = 25;
const DEFAULT_SCOPE = { days: MONITOR_DEFAULT_DAYS };
const WHOLE = { campaignId: ALL, adGroupId: ALL };
const REVIEW_POLL_MS = 5000;

const pollWhileSignalReviewed = (page: ProblemsPage | undefined) =>
  page?.items.some((problem) => problem.reviewRequest?.status === 'running') ? REVIEW_POLL_MS : undefined;

/** What the checks found (Signals), what changed in the account (Changes) or what Madison's jobs did (Runs), whichever the page's tab asks for. */
export function MonitoringTab({
  data,
  view,
  state,
  checks,
  onChange,
}: {
  data: FeedResponse;
  view: MonitorView;
  state: MonitorState;
  /** The card of the checks, beside the runs they started. */
  checks: ReactNode;
  onChange: (patch: Partial<MonitorState>) => void;
}) {
  const scope = { days: state.days, campaignId: state.campaignId, adGroupId: state.adGroupId };
  // Cleared signals are never back to normal, so the status narrowing only applies to the open list.
  const problemFilters = {
    ...scope,
    important: IMPORTANT,
    severity: state.severity,
    checkKey: state.checkKey,
    showCleared: state.showCleared,
    openOnly: state.showCleared === ALL ? state.openOnly : ALL,
  };
  const historyFilters = { ...scope, severity: state.historySeverity, type: state.historyType };
  const changeFilters = { ...scope, ...state.changes };
  const problems = usePagedList<ProblemsPage>({
    list: 'problems',
    filters: problemFilters,
    limit: PROBLEMS_PER_PAGE,
    enabled: view === 'signals',
    pollEvery: pollWhileSignalReviewed,
  });
  const clearing = useClearSignal();
  const clearable = (problems.data?.items ?? [])
    .filter((problem) => problem.state === 'open' || problem.state === 'snoozed')
    .map((problem) => problem.id);
  const history = usePagedList<HistoryPage>({
    list: 'history',
    filters: historyFilters,
    limit: HISTORY_PER_PAGE,
    enabled: view === 'signals' && state.showHistory,
  });
  const changes = usePagedList<ChangesPage>({
    list: 'changes',
    filters: changeFilters,
    limit: CHANGES_PER_PAGE,
    enabled: view === 'changes',
  });
  const jobs = usePagedList<JobsPage>({ list: 'jobs', filters: { days: state.days }, limit: JOBS_PER_PAGE, enabled: view === 'runs' });
  const narrowed = isNarrowed(problemFilters, { ...DEFAULT_SCOPE, important: IMPORTANT, openOnly: OPEN_ONLY });
  const error = problems.error ?? history.error ?? changes.error ?? jobs.error;
  const days = <DaysFilter value={state.days} defaultDays={MONITOR_DEFAULT_DAYS} onChange={(value) => onChange({ days: value })} />;
  const scopeFields = <ScopeFields scopes={data.scopes} value={scope} adGroups onChange={onChange} />;
  const setCount = (...values: string[]) => [state.campaignId, state.adGroupId, ...values].filter((value) => value !== ALL).length;
  return (
    <div className="space-y-(--size-page-gutter)">
      {view === 'signals' ? (
        <div className={`flex flex-wrap items-center justify-between gap-2 ${mediumControlsInRow}`}>
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filters">
            {days}
            {state.showHistory ? (
              <FilterButton
                count={setCount(state.historySeverity, state.historyType)}
                onReset={() => onChange({ ...WHOLE, historySeverity: ALL, historyType: ALL })}
              >
                {scopeFields}
                <HistoryFilters
                  severity={state.historySeverity}
                  type={state.historyType}
                  onSeverity={(historySeverity) => onChange({ historySeverity })}
                  onType={(historyType) => onChange({ historyType })}
                />
              </FilterButton>
            ) : (
              <FilterButton
                count={setCount(state.severity, state.checkKey, state.showCleared) + (state.openOnly === OPEN_ONLY ? 0 : 1)}
                onReset={() => onChange({ ...WHOLE, severity: ALL, checkKey: ALL, showCleared: ALL, openOnly: OPEN_ONLY })}
              >
                {scopeFields}
                <ProblemFilters
                  openOnly={state.openOnly}
                  onOpenOnly={(openOnly) => onChange({ openOnly })}
                  severity={state.severity}
                  checkKey={state.checkKey}
                  showCleared={state.showCleared !== ALL}
                  checks={data.status.checks}
                  onSeverity={(severity) => onChange({ severity })}
                  onCheckKey={(checkKey) => onChange({ checkKey })}
                  onShowCleared={(shown) => onChange({ showCleared: shown ? 'true' : ALL })}
                />
              </FilterButton>
            )}
          </div>
          {state.showHistory ? (
            <Button variant="outline" size="sm" onClick={() => onChange({ showHistory: false })}>
              Back to signals
            </Button>
          ) : (
            <ListActions
              actions={[
                { label: 'History', onSelect: () => onChange({ showHistory: true }) },
                ...(state.showCleared === ALL
                  ? [clearAllAction({ count: clearing.pending ? 0 : clearable.length, onClear: () => clearing.clearMany(clearable) })]
                  : []),
              ]}
            />
          )}
        </div>
      ) : null}
      {view === 'changes' ? (
        <div className={`flex flex-wrap items-center justify-between gap-2 ${mediumControlsInRow}`}>
          <ChangeFilters
            days={days}
            scope={scopeFields}
            scopeSet={setCount()}
            value={state.changes}
            options={changes.data?.options}
            filters={changeFilters}
            onChange={(narrowing) => onChange({ changes: narrowing })}
            onReset={() => onChange({ ...WHOLE, changes: NO_CHANGE_FILTERS })}
          />
        </div>
      ) : null}
      {view === 'runs' ? <div className={mediumControlsInRow}>{days}</div> : null}
      {error ? <ErrorBanner message={error.message} /> : null}
      {view === 'signals' ? (
        state.showHistory ? (
          history.data ? (
            <HistoryList history={history.data} pager={history.pager} filtered={isNarrowed(historyFilters, DEFAULT_SCOPE)} />
          ) : history.isPending ? (
            <ListSkeleton shape="rows" />
          ) : null
        ) : problems.data ? (
          <>
            {state.showCleared === ALL ? (
              <ProblemsByCheck
                live={problems.data.matching}
                checks={data.status.checks}
                onCheck={(checkKey) => onChange({ checkKey, openOnly: OPEN_ONLY })}
              />
            ) : null}
            <ProblemsPanel
              page={problems.data}
              pager={problems.pager}
              filtered={narrowed}
              showingCleared={state.showCleared !== ALL}
              empty={emptyOf(data.status)}
              checks={data.status.checks}
              now={data.generatedAt}
            />
          </>
        ) : problems.isPending ? (
          <ListSkeleton shape="rows" />
        ) : null
      ) : null}
      {view === 'changes' ? (
        changes.data ? (
          <ChangesList changes={changes.data} pager={changes.pager} filtered={isNarrowed(changeFilters, DEFAULT_SCOPE)} />
        ) : changes.isPending ? (
          <ListSkeleton shape="rows" />
        ) : null
      ) : null}
      {view === 'runs' ? (
        <div className={LIST_BESIDE_CARD}>
          <div className={CARD_BESIDE_LIST}>{checks}</div>
          {jobs.data ? (
            <JobsTable page={jobs.data} pager={jobs.pager} days={state.days} />
          ) : jobs.isPending ? (
            <ListSkeleton shape="rows" />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
