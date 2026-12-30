'use client';

import { useAccess } from './access';
import { useViewerTimeZone } from '@/hooks/use-viewer-time-zone';
import { withLocalMoments } from '@madison/core/limits/retry-time';
import Link from 'next/link';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Play, TriangleAlert } from '@/components/ui/icons';
import { LoaderCircle } from '@/components/shell/madison-icons';
import type { CheckStatus, FeedResponse, SweepKind, SweepReviewJob } from '@madison/core/madison';
import type { SourceKey } from '@madison/core/madison/types';
import type { MadisonPlatform } from '@madison/core/madison/config';
import type { AccountMessage } from '@madison/core/madison/feed/account-message';
import { formatClock, formatDate } from '@madison/core/madison/format';
import { Tooltip } from '@/components/ui/tooltip';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { SubNav, type SubNavItem } from '@/components/ui/sub-nav';
import { PlatformTile } from '@/libs/platform-icons';
import { DID_NOT_DELIVER, JOB_STATUS, JobError } from './job-status';
import { MADISON_PLATFORM_ICONS, MADISON_PLATFORM_LABELS } from './platform';
import { sortRules } from './rules/rule-order';
import { Widget } from './Widget';

type Status = FeedResponse['status'];

const SCHEDULES: Array<{ kind: SweepKind; label: string }> = [
  { kind: 'hourly', label: 'Hourly' },
  { kind: 'daily', label: 'Daily' },
  { kind: 'weekly', label: 'Weekly' },
];
const DOT: Record<CheckStatus['state'], string> = {
  ok: 'bg-muted-foreground',
  skipped: 'bg-foreground',
  'not-set-up': 'border border-foreground bg-transparent',
  'not-available': 'bg-muted-foreground/30',
  'not-used': 'bg-muted-foreground/30',
  'not-run': 'bg-muted-foreground/30',
};

/** Empty until the first tick, and for a null `target`: that schedule is off. */
function useMinutesUntil(target: string | null): string {
  const [label, setLabel] = useState('');
  useEffect(() => {
    if (target === null) {
      setLabel('');
      return undefined;
    }
    const tick = () => {
      const minutes = Math.max(0, Math.round((new Date(target).getTime() - Date.now()) / 60_000));
      setLabel(minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`);
    };
    tick();
    const timer = setInterval(tick, 30_000);
    return () => clearInterval(timer);
  }, [target]);
  return label;
}

function formatLastRun({ iso, now, timeZone }: { iso: string; now: string; timeZone: string }): string {
  const day = formatDate({ iso, timeZone });
  return day === formatDate({ iso: now, timeZone }) ? formatClock({ iso, timeZone }) : day;
}

function checkTooltip({ check, now, timeZone }: { check: CheckStatus; now: string; timeZone: string }): string {
  if (!check.lastRunAt) return check.reason ?? 'Not run yet';
  const at = formatLastRun({ iso: check.lastRunAt, now, timeZone });
  return check.reason ? `${at}: ${check.reason}` : at;
}

const failedReview = (job: SweepReviewJob | null): job is SweepReviewJob => job !== null && DID_NOT_DELIVER.includes(job.status);

const REVIEW_DOT: Record<SweepReviewJob['status'], string> = {
  requested: 'border-2 border-muted-foreground bg-transparent animate-pulse motion-reduce:animate-none',
  succeeded: DOT.ok,
  'not-accepted': DOT.skipped,
  failed: DOT.skipped,
  'invalid-result': DOT.skipped,
};

/** The step after the checks: how Madison's review of the last run of this kind went, with why in words when it did not deliver. */
function ReviewDot({ job, label, now, timeZone }: { job: SweepReviewJob | null; label: string; now: string; timeZone: string }) {
  const when = job?.finishedAt ? formatLastRun({ iso: job.finishedAt, now, timeZone }) : null;
  const summary = !job
    ? `Madison has not reviewed the ${label.toLowerCase()} checks yet`
    : `Madison's review: ${JOB_STATUS[job.status].label}${when ? `, ${when}` : ''}`;
  return (
    <Tooltip
      className="max-w-md"
      content={
        <span className="block space-y-1 text-left">
          <span className="block">{summary}</span>
          {failedReview(job) ? <JobError error={job.error} /> : null}
        </span>
      }
    >
      <span className="flex items-center gap-1.5">
        <span aria-hidden className="h-3 w-px bg-border" />
        <span className={`size-2.5 rounded-full ${job ? REVIEW_DOT[job.status] : DOT['not-run']}`} aria-label={summary} role="img" />
      </span>
    </Tooltip>
  );
}

/** The dots light up one after another while their sweep runs, a wave rather than a blink. */
const WAVE_STEP_MS = 200;

function ScheduleRow({
  schedule,
  status,
  generatedAt,
  timeZone,
  forcing,
  stopped,
  onForce,
}: {
  schedule: (typeof SCHEDULES)[number];
  status: Status;
  generatedAt: string;
  timeZone: string;
  forcing: SweepKind | null;
  /** No check can run on the ad account now. */
  stopped: boolean;
  onForce: (kind: SweepKind) => void;
}) {
  const info = status.kinds[schedule.kind];
  const { canChat } = useAccess();
  const running = info.running || forcing === schedule.kind;
  const notRun = status.checks.filter(
    ({ kind, state }) => kind === schedule.kind && (state === 'skipped' || state === 'not-set-up'),
  ).length;
  // Why a review did not deliver is in Status.
  const review = !failedReview(info.lastJob) ? null : info.lastJob.status === 'not-accepted' ? 'no review' : 'review failed';
  const missing = [notRun > 0 && `${notRun} did not run`, review].filter(Boolean).join(', ');
  // The pressed button goes away while its check runs: the keyboard waits on the line that says so, and gets the button back after.
  const button = useRef<HTMLButtonElement>(null);
  const line = useRef<HTMLSpanElement>(null);
  const pressed = useRef(false);
  useEffect(() => {
    if (running) {
      if (pressed.current && document.activeElement === document.body) line.current?.focus();
      pressed.current = false;
    } else if (document.activeElement === line.current) button.current?.focus();
  }, [running]);
  const checks = sortRules(
    status.checks.filter((check) => check.kind === schedule.kind),
    (check) => ({ name: check.label }),
  );
  return (
    <div
      className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-1.5 py-3 @md:grid-cols-[4rem_minmax(0,1fr)_auto_auto] @md:py-1.5"
      aria-busy={running}
    >
      <span className="text-sm text-foreground">{schedule.label}</span>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 @max-md:col-span-2 @max-md:col-start-1 @max-md:row-start-2">
        {checks.map((check, index) => {
          const tooltip = checkTooltip({ check, now: generatedAt, timeZone });
          return (
            <Tooltip key={check.key} content={`${check.label}: ${tooltip}`} className="max-w-xs">
              <span
                className={`size-2.5 rounded-full transition-colors duration-700 ${DOT[check.state]} ${running ? 'animate-pulse motion-reduce:animate-none' : ''}`}
                style={running ? { animationDelay: `${index * WAVE_STEP_MS}ms` } : undefined}
                aria-label={`${check.label}: ${tooltip}`}
                role="img"
              />
            </Tooltip>
          );
        })}
        <ReviewDot job={info.lastJob} label={schedule.label} now={generatedAt} timeZone={timeZone} />
        {/* A phone has no mouse for the words of a dot. A screen reader has them at each one. */}
        {missing && !running ? (
          <span aria-hidden className="text-xs text-foreground first-letter:uppercase @md:hidden">
            {missing}
          </span>
        ) : null}
      </div>
      {/* Always there, so a screen reader hears its text change. */}
      <span
        ref={line}
        tabIndex={-1}
        className={
          running
            ? 'col-span-2 flex h-7 items-center justify-end gap-1.5 rounded-md text-xs font-medium text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring'
            : 'sr-only'
        }
        role="status"
      >
        {running ? (
          <>
            <LoaderCircle className="size-3.5 shrink-0 animate-spin" aria-hidden />
            {status.firstCheck === 'running' && !status.hadResults ? 'Your first check is running' : 'The check is running'}
          </>
        ) : null}
      </span>
      {running ? null : (
        <>
          <span className="w-[4.5rem] shrink-0 text-right text-xs tabular-nums text-muted-foreground">
            {info.nextAt ? `next ${info.nextAt <= generatedAt ? 'soon' : formatClock({ iso: info.nextAt, timeZone })}` : 'off'}
          </span>
          {canChat ? (
            <Tooltip content={`Run the ${schedule.label.toLowerCase()} checks now`}>
              <Button
                ref={button}
                size="icon"
                variant="outline"
                className="h-7 w-7 shrink-0 disabled:opacity-100 @max-md:row-span-2"
                disabled={forcing !== null || stopped}
                onClick={() => {
                  pressed.current = true;
                  onForce(schedule.kind);
                }}
                aria-label={`Run the ${schedule.kind} checks now`}
              >
                <Play className={`h-3.5 w-3.5 transition-opacity ${forcing || stopped ? 'opacity-40' : ''}`} />
              </Button>
            </Tooltip>
          ) : null}
        </>
      )}
    </div>
  );
}

/** A figure with a `problem` is bold with a warning sign beside it. */
function Stat({ value, label, problem = false }: { value: string; label: string; problem?: boolean }) {
  return (
    <div className="px-3 py-2.5">
      <dd
        className={`flex items-center gap-0.5 whitespace-nowrap text-lg tabular-nums tracking-tight text-foreground ${problem ? 'font-bold' : 'font-medium'}`}
      >
        {value}
        {problem ? <TriangleAlert aria-hidden className="size-3.5 shrink-0" /> : null}
      </dd>
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
    </div>
  );
}

/** What the ad platform itself answers in the hourly check. */
const LIVE_READS: string[] = ['campaigns', 'change-events'] satisfies SourceKey[];
const DAILY_NUMBERS: string[] = ['campaign-economics', 'campaign-inventory'] satisfies SourceKey[];

/** One line per check that did not run, review that did not deliver and source that could not be read on the last runs, but not what `told` or the bar of a login that ended says over them. */
function problemsOf(status: Status, { told, ended }: { told: AccountMessage | null; ended: boolean }): string[] {
  const saysNotActive = told?.kind === 'not-active';
  const saysNoNumbers = told?.kind === 'no-report' || told?.kind === 'missing-days';
  const label = (kind: SweepKind) => SCHEDULES.find((schedule) => schedule.kind === kind)?.label ?? kind;
  return [
    ...status.checks
      .filter((check) => check.state === 'skipped' || check.state === 'not-set-up')
      .filter(({ notActive }) => !(saysNotActive && notActive))
      .map((check) => `${check.label}: ${check.reason ?? 'did not run.'}`),
    ...SCHEDULES.flatMap(({ kind }) => {
      const job = status.kinds[kind].lastJob;
      return failedReview(job) && !(kind === 'daily' && told?.kind === 'no-review')
        ? [`Madison's ${label(kind).toLowerCase()} review: ${job.error ? withLocalMoments(job.error) : JOB_STATUS[job.status].label}`]
        : [];
    }),
    ...status.failedSources
      .filter(
        ({ source, notActive }) =>
          !(saysNotActive && notActive) && !(saysNoNumbers && DAILY_NUMBERS.includes(source)) && !(ended && LIVE_READS.includes(source)),
      )
      .map((failure) => `${label(failure.kind)} run: ${failure.reason}`),
  ];
}

function StatusOverview({ status, told, ended }: { status: Status; told: AccountMessage | null; ended: boolean }) {
  const nextHourly = useMinutesUntil(status.kinds.hourly.nextAt);
  const ran = status.checks.filter((check) => check.state === 'ok').length;
  const possible = status.checks.filter((check) => check.state !== 'not-available' && check.state !== 'not-used').length;
  const problems = problemsOf(status, { told, ended });
  // Also where the message says why.
  const notRun = status.checks.some(({ state }) => state === 'skipped' || state === 'not-set-up');
  return (
    <>
      <dl className="grid grid-cols-3 divide-x divide-border border border-border">
        <Stat value={status.campaignsWatched === null ? '-' : String(status.campaignsWatched)} label="active campaigns watched" />
        <Stat value={`${ran} of ${possible}`} label="checks ran" problem={notRun || problems.length > 0} />
        <Stat value={nextHourly || '-'} label="until the next check" />
      </dl>
      {problems.length ? (
        <ul className="mt-3 space-y-1 text-sm text-foreground">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

type HealthView = 'schedule' | 'status';

const HEALTH_VIEWS: SubNavItem<HealthView>[] = [
  { value: 'schedule', label: 'Schedule' },
  { value: 'status', label: 'Status' },
];

export function HealthCard({
  platform,
  message = null,
  status,
  generatedAt,
  forcing,
  stopped = false,
  ended = false,
  onForce,
}: {
  /** Whose checks these are, where Madison watches more than one ad account. */
  platform?: MadisonPlatform;
  /** What keeps Madison from the numbers of this ad account. `isBack`: nothing does any more, and the next check says so. */
  message?: { message: AccountMessage; title: string; text: string | null; action?: ReactNode; isBack?: boolean } | null;
  status: Status;
  generatedAt: string;
  /** The sweep this tab asked for and is still waiting on. */
  forcing: SweepKind | null;
  /** The checks of each ad account in view are stopped. A start is for all of them, so with one that can run it is of use. */
  stopped?: boolean;
  /** The login of this ad account ended. */
  ended?: boolean;
  onForce: (kind: SweepKind) => void;
}) {
  const { canChat } = useAccess();
  const [view, setView] = useState<HealthView>('schedule');
  // Runs are moments, not days of the ad account: the card says them in the time of the person who looks, as the set-up does.
  const timeZone = useViewerTimeZone();
  const labelsOf = (state: CheckStatus['state'], { gone = false } = {}) =>
    status.checks
      .filter((check) => check.state === state && (check.gone ?? false) === gone)
      .map(({ label }) => label)
      .join(', ');
  const notSetUp = labelsOf('not-set-up');
  const gone = labelsOf('not-set-up', { gone: true });
  const notAvailable = labelsOf('not-available');
  return (
    <div className="h-full">
      <Widget
        title={platform ? `Checks of ${MADISON_PLATFORM_LABELS[platform]}` : 'Checks'}
        shortTitle={platform && MADISON_PLATFORM_LABELS[platform]}
        logo={platform && <PlatformTile platform={MADISON_PLATFORM_ICONS[platform]} size="sm" />}
        info={`Schedule shows each check as a dot (grey ran, black did not run, an empty ring is not set up, light grey is waiting for its first run, stopped, or not used or not available on this ad account), then Madison's review of that run after the bar (an empty ring while it runs)${canChat ? ', and lets you start a run now' : ''}. Status sums up the last runs, with what did not run and why.`}
        aside={<SubNav size="sm" items={HEALTH_VIEWS} value={view} onChange={setView} />}
      >
        {message ? (
          <Callout tone={message.isBack ? 'info' : 'warning'} className="mb-2" title={message.title} action={message.action} actionBelow>
            {message.text}
          </Callout>
        ) : null}
        {notSetUp ? (
          <Callout
            tone="warning"
            className="mb-2"
          >{`Checks not set up at their last run: ${notSetUp}. Madison does not watch these. After you set them up, their next run updates this.`}</Callout>
        ) : null}
        {gone ? (
          <Callout
            className="mb-2"
            action={
              <Button asChild size="sm" variant="outline">
                <Link href="/rules">Open Rules</Link>
              </Button>
            }
          >{`Turned off or deleted in Zernio: ${gone}. Madison does not watch these. After a change there, their next run updates this.`}</Callout>
        ) : null}
        {notAvailable ? (
          <Callout className="mb-2">{`Not available: ${notAvailable}. Zernio does not keep hourly numbers for this ad account yet.`}</Callout>
        ) : null}
        {view === 'schedule' ? (
          <div className="@container flex flex-1 flex-col justify-center divide-y divide-border">
            {SCHEDULES.map((schedule) => (
              <ScheduleRow
                key={schedule.kind}
                schedule={schedule}
                status={status}
                generatedAt={generatedAt}
                timeZone={timeZone}
                forcing={forcing}
                stopped={stopped}
                onForce={onForce}
              />
            ))}
          </div>
        ) : (
          <div className="flex flex-1 flex-col justify-center">
            <StatusOverview status={status} told={message?.message ?? null} ended={ended} />
          </div>
        )}
      </Widget>
    </div>
  );
}
