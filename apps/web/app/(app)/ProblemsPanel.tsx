'use client';

import { useState, type ReactNode } from 'react';
import { CheckCircle2 } from '@/components/ui/icons';
import type { CheckStatus, Problem, ProblemsPage } from '@madison/core/madison';
import { DataTable, type DataTableColumn } from '@/components/ui/DataTable';
import { FilterField, SeverityFilter, ShowClearedToggle } from './filters';
import { age, withoutSubject } from './focus-rows';
import { LIST_TABLE } from './list-table';
import { ALL, EmptyState, ListPager, type Pager } from './paged-list';
import { ALL_PLATFORMS, PlatformLogo, usePlatform } from './platform';
import { endedLabel, ruledOut, stateNote } from './problem-notes';
import { problemWords } from './problem-words';
import { ProblemDrawer } from './ProblemDrawer';
import { sortRules } from './rules/rule-order';
import { SEVERITY_TAG } from './severity-tag';
import { Dot, Tag } from './tone';
import type { Empty } from './unwatched';
import { useMoment } from './use-moment';
import { useOpenedProblem } from './use-opened-problem';

/** The Signals list only ever holds what Madison's review did not rule out. */
export const IMPORTANT = 'true';

export const OPEN_ONLY = 'true';
const STATUS_OPTIONS = [
  { value: OPEN_ONLY, label: 'Open now' },
  { value: ALL, label: 'Include back to normal' },
];

/** The fields of the Signals list; `ProblemsPanel` draws what they let through. */
export function ProblemFilters({
  openOnly,
  severity,
  checkKey,
  showCleared,
  checks,
  onOpenOnly,
  onSeverity,
  onCheckKey,
  onShowCleared,
}: {
  openOnly: string;
  severity: string;
  checkKey: string;
  showCleared: boolean;
  checks: CheckStatus[];
  onOpenOnly: (openOnly: string) => void;
  onSeverity: (severity: string) => void;
  onCheckKey: (checkKey: string) => void;
  onShowCleared: (shown: boolean) => void;
}) {
  const typeOptions = [
    { value: ALL, label: 'All types' },
    ...sortRules(
      checks.map((check) => ({ value: check.key, label: check.label })),
      (option) => ({ name: option.label }),
    ),
  ];
  return (
    <>
      <SeverityFilter value={severity} onChange={onSeverity} />
      <FilterField label="Type" value={checkKey} options={typeOptions} onChange={onCheckKey} />
      {showCleared ? null : (
        <FilterField label="Status" value={openOnly} unset={OPEN_ONLY} options={STATUS_OPTIONS} onChange={onOpenOnly} />
      )}
      <ShowClearedToggle shown={showCleared} onChange={onShowCleared} />
    </>
  );
}

/** A problem in a short list that leads to Signals. */
export function ProblemRow({ problem, onSelect }: { problem: Problem; onSelect: () => void }) {
  const moment = useMoment();
  const note = stateNote(problem, moment);
  const verdict = ruledOut(problem);
  const everyPlatform = usePlatform() === ALL_PLATFORMS;
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        className={`flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-accent ${problem.state === 'resolved' || problem.state === 'acked' ? 'opacity-70' : ''}`}
      >
        <Dot tone={verdict ? 'neutral' : SEVERITY_TAG[problem.severity].tone} className="mt-1.5" />
        {everyPlatform ? <PlatformLogo platform={problem.platform} size="md" /> : null}
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 text-sm font-medium leading-snug text-foreground">{problemWords(problem).headline}</span>
          <span className="mt-0.5 block text-xs text-muted-foreground">
            {verdict ? `${verdict.label} · ` : ''}
            {note}
          </span>
        </span>
      </button>
    </li>
  );
}

/** How long it has been going on, or how it ended. */
const sinceOf = (problem: Problem, now: string) =>
  problem.state === 'resolved' ? endedLabel(problem) : problem.state === 'acked' ? 'Cleared' : age({ iso: problem.firstSeenAt, now });

function problemColumns({
  numbers,
  labels,
  now,
  moment,
}: {
  numbers: Map<string, number>;
  labels: Map<string, string>;
  now: string;
  moment: ReturnType<typeof useMoment>;
}): DataTableColumn<Problem>[] {
  return [
    {
      id: 'number',
      header: '#',
      hideBelow: 'sm',
      headerClassName: 'w-14',
      className: 'tabular-nums text-muted-foreground',
      cell: (problem) => numbers.get(problem.id),
    },
    {
      id: 'problem',
      header: 'Problem',
      className: 'look-v2:max-sm:whitespace-normal',
      cell: (problem) => (
        <span className="flex min-w-0 items-center gap-3">
          <PlatformLogo platform={problem.platform} size="md" />
          <span className="min-w-0">
            {/* A click on it is a click on its row, which opens the problem. */}
            <button
              type="button"
              className={`block max-w-full text-left font-medium focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring sm:truncate ${ruledOut(problem) ? 'text-muted-foreground' : 'text-foreground'}`}
              title={problemWords(problem).headline}
            >
              {withoutSubject(problemWords(problem).headline, problem.scope.campaignName ?? null)}
            </button>
            {problem.scope.campaignName ? (
              <span className="block truncate text-xs text-muted-foreground lg:hidden">{problem.scope.campaignName}</span>
            ) : null}
          </span>
        </span>
      ),
    },
    {
      id: 'campaign',
      header: 'Campaign',
      hideBelow: 'lg',
      headerClassName: 'w-60',
      className: 'text-muted-foreground',
      cell: (problem) => <span title={problem.scope.campaignName ?? undefined}>{problem.scope.campaignName}</span>,
    },
    {
      id: 'type',
      header: 'Type',
      hideBelow: 'xl',
      headerClassName: 'w-40',
      className: 'text-muted-foreground',
      cell: (problem) => labels.get(problem.checkKey) ?? problem.checkKey,
    },
    {
      id: 'severity',
      header: 'Severity',
      headerClassName: 'w-28',
      cell: (problem) => {
        const tag = ruledOut(problem) ?? SEVERITY_TAG[problem.severity];
        return <Tag tone={ruledOut(problem) ? 'neutral' : tag.tone}>{tag.label}</Tag>;
      },
    },
    {
      id: 'since',
      header: 'Since',
      hideBelow: 'sm',
      headerClassName: 'w-32',
      className: 'tabular-nums text-muted-foreground',
      cell: (problem) => <span title={stateNote(problem, moment)}>{sinceOf(problem, now)}</span>,
    },
  ];
}

function AllClear({ children }: { children: ReactNode }) {
  return (
    <span className="flex flex-col items-center gap-2">
      <CheckCircle2 className="h-6 w-6 text-foreground" aria-hidden />
      {children}
    </span>
  );
}

interface ProblemsListProps {
  page: ProblemsPage;
  pager: Pager;
  filtered: boolean;
  /** The list holds only cleared signals. */
  showingCleared?: boolean;
  /** What an empty list says. */
  empty: Empty;
  checks: CheckStatus[];
  /** When the page was read, for how long a problem has been going on. */
  now: string;
}

function ProblemsList({
  page,
  pager,
  filtered,
  showingCleared = false,
  empty,
  checks,
  now,
  openId,
  onOpen,
}: ProblemsListProps & { openId: string | null; onOpen: (id: string) => void }) {
  const moment = useMoment();
  // What Madison ruled out goes last, whatever the check rated it, so the list starts with something to fix.
  const problems = page.items.toSorted((a, b) => Number(ruledOut(a) !== null) - Number(ruledOut(b) !== null));
  if (problems.length === 0 && showingCleared) {
    return <EmptyState>Nothing cleared here.</EmptyState>;
  }
  if (problems.length === 0 && filtered) {
    return <EmptyState>No problems match these filters.</EmptyState>;
  }
  // `live` counts every live problem under the other filters, so it still sees the ones Madison judged unimportant.
  const unimportant = page.live.reduce((sum, count) => sum + count.count, 0);
  if (problems.length === 0 && unimportant > 0) {
    return (
      <EmptyState title={empty.checked ? <AllClear>Nothing important right now</AllClear> : 'Nothing important right now'}>
        Madison judged the {unimportant === 1 ? 'one live problem' : `${unimportant} live problems`} not important.
      </EmptyState>
    );
  }
  if (problems.length === 0) {
    if (empty.checked && !empty.soFar) return <EmptyState title={<AllClear>No open problems</AllClear>} />;
    if (!empty.checked && !empty.only) return <EmptyState>No results yet.</EmptyState>;
    return <EmptyState>{`No open problems${empty.only ? ` on ${empty.only}` : ''}${empty.soFar ? ' so far' : ''}.`}</EmptyState>;
  }
  const labels = new Map(checks.map((check) => [check.key, check.label]));
  const firstNumber = (pager.page - 1) * pager.limit + 1;
  const numbers = new Map(problems.map((problem, index) => [problem.id, firstNumber + index]));
  return (
    <div>
      <DataTable
        columns={problemColumns({ numbers, labels, now, moment })}
        rows={problems}
        rowKey={(problem) => problem.id}
        onRowClick={(problem) => onOpen(problem.id)}
        activeRowKey={openId}
        fitsPhone
        rowClassName={(problem) => (problem.state === 'resolved' || problem.state === 'acked' ? 'opacity-70' : undefined)}
        empty={{ icon: CheckCircle2, title: 'No open problems' }}
        className={LIST_TABLE}
      />
      <ListPager pager={pager} total={page.total} />
    </div>
  );
}

export function ProblemsPanel(list: ProblemsListProps) {
  const [openId, setOpenId] = useState<string | null>(null);
  const open = useOpenedProblem({ items: list.page.items, openId });
  return (
    <>
      <ProblemsList {...list} openId={openId} onOpen={setOpenId} />
      {/* Also over an empty list: the review of the last problem on it can take that one off. */}
      <ProblemDrawer problem={open} checks={list.checks} onClose={() => setOpenId(null)} />
    </>
  );
}
