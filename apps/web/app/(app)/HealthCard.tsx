'use client';

import { useViewerTimeZone } from '@/hooks/use-viewer-time-zone';
import { withLocalMoments } from '@madison/core/limits/retry-time';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Play, TriangleAlert } from '@/components/ui/icons';
import { LoaderCircle } from '@/components/shell/madison-icons';
import type { CheckStatus, FeedResponse, SweepKind, SweepReviewJob } from '@madison/core/madison';
import type { MadisonPlatform } from '@madison/core/madison/config';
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
  onForce,
}: {
  schedule: (typeof SCHEDULES)[number];
  status: Status;
  generatedAt: string;
  timeZone: string;
  forcing: SweepKind | null;
  onForce: (kind: SweepKind) => void;
}) {
  const info = status.kinds[schedule.kind];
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
          <Tooltip content={`Run the ${schedule.label.toLowerCase()} checks now`}>
            <Button
              ref={button}
              size="icon"
              variant="outline"
              className="h-7 w-7 shrink-0 disabled:opacity-100 @max-md:row-span-2"
              disabled={forcing !== null}
              onClick={() => {
                pressed.current = true;
                onForce(schedule.kind);
              }}
              aria-label={`Run the ${schedule.kind} checks now`}
            >
              <Play className={`h-3.5 w-3.5 transition-opacity ${forcing ? 'opacity-40' : ''}`} />
            </Button>
          </Tooltip>
        </>
      )}
    </div>
  );
}

/** A figure with `problems` is bold with a warning sign beside it, and says them on hover. */
function Stat({ value, label, problems = [] }: { value: string; label: string; problems?: string[] }) {
  const stat = (
    <div
      className="px-3 py-2.5"
      role={problems.length ? 'group' : undefined}
      aria-label={problems.length ? `${value} ${label}: ${problems.join(' ')}` : undefined}
    >
      <dd
        className={`flex items-center gap-0.5 whitespace-nowrap text-lg tabular-nums tracking-tight text-foreground ${problems.length ? 'font-bold' : 'font-medium'}`}
      >
        {value}
        {problems.length ? <TriangleAlert aria-hidden className="size-3.5 shrink-0" /> : null}
      </dd>
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
    </div>
  );
  if (!problems.length) return stat;
  return (
    <Tooltip
      className="max-w-md"
      content={
        <ul className="space-y-1 text-left">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      }
    >
      {stat}
    </Tooltip>
  );
}

/** One line per check that did not run, review that did not deliver and source that could not be read on the last runs. */
function problemsOf(status: Status): string[] {
  const label = (kind: SweepKind) => SCHEDULES.find((schedule) => schedule.kind === kind)?.label ?? kind;
  return [
    ...status.checks
      .filter((check) => check.state === 'skipped' || check.state === 'not-set-up')
      .map((check) => `${check.label}: ${check.reason ?? 'did not run.'}`),
    ...SCHEDULES.flatMap(({ kind }) => {
      const job = status.kinds[kind].lastJob;
      return failedReview(job)
        ? [`Madison's ${label(kind).toLowerCase()} review: ${job.error ? withLocalMoments(job.error) : JOB_STATUS[job.status].label}`]
        : [];
    }),
    ...status.failedSources.map((failure) => `${label(failure.kind)} run: ${failure.reason}`),
  ];
}

function StatusOverview({ status }: { status: Status }) {
  const nextHourly = useMinutesUntil(status.kinds.hourly.nextAt);
  const ran = status.checks.filter((check) => check.state === 'ok').length;
  const possible = status.checks.filter((check) => check.state !== 'not-available' && check.state !== 'not-used').length;
  const problems = problemsOf(status);
  return (
    <dl className="grid grid-cols-3 divide-x divide-border border border-border">
      <Stat value={status.campaignsWatched === null ? '-' : String(status.campaignsWatched)} label="active campaigns watched" />
      <Stat value={`${ran} of ${possible}`} label="checks ran" problems={problems} />
      <Stat value={nextHourly || '-'} label="until the next check" />
    </dl>
  );
}

type HealthView = 'schedule' | 'status';

const HEALTH_VIEWS: SubNavItem<HealthView>[] = [
  { value: 'schedule', label: 'Schedule' },
  { value: 'status', label: 'Status' },
];

export function HealthCard({
  platform,
  status,
  generatedAt,
  forcing,
  onForce,
}: {
  /** Whose checks these are, where Madison watches more than one ad account. */
  platform?: MadisonPlatform;
  status: Status;
  generatedAt: string;
  /** The sweep this tab asked for and is still waiting on. */
  forcing: SweepKind | null;
  onForce: (kind: SweepKind) => void;
}) {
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
        info="Schedule shows each check as a dot (grey ran, black did not run, an empty ring is not set up, light grey is waiting for its first run, or not used or not available on this ad account), then Madison's review of that run after the bar (an empty ring while it runs), and lets you start a run now. Status sums up the last runs; hover the checks figure for what did not run and why."
        aside={<SubNav size="sm" items={HEALTH_VIEWS} value={view} onChange={setView} />}
      >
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
                onForce={onForce}
              />
            ))}
          </div>
        ) : (
          <div className="flex flex-1 flex-col justify-center">
            <StatusOverview status={status} />
          </div>
        )}
      </Widget>
    </div>
  );
}
