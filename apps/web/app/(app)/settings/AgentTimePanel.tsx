'use client';

import { useQuery } from '@tanstack/react-query';

import { timeText } from '@madison/core/limits/agent-time';
import { localMoment } from '@madison/core/limits/retry-time';
import type { AgentTime } from '@madison/core/madison/workspace-chat-rpc';

import { RetryCallout } from '@/components/ui/callout';
import { Skeleton } from '@/components/ui/skeleton';
import { useViewerTimeZone } from '@/hooks/use-viewer-time-zone';

import { getJson, MADISON_QUERY_KEY } from '../paged-list';
import { SettingsPanel } from './SettingsPanel';

/** How much of today's agent time the workspace used, and when a new day starts, in the clock of the person who looks. */
export function AgentTimePanel() {
  const timeZone = useViewerTimeZone();
  const { data, error, refetch } = useQuery({
    queryKey: [...MADISON_QUERY_KEY, 'agent-time'],
    queryFn: () => getJson<AgentTime>('/api/settings/agent-time'),
    retry: false,
    // Runs go on while the page is open, and a new day starts.
    refetchInterval: 60_000,
  });
  return (
    <SettingsPanel title="Agent time">
      <div className="px-4 py-3">
        {data ? (
          <TimeOfToday time={data} timeZone={timeZone} />
        ) : error ? (
          <RetryCallout onRetry={() => void refetch()}>{error.message}</RetryCallout>
        ) : (
          <Skeleton className="h-5 w-64" />
        )}
      </div>
    </SettingsPanel>
  );
}

function TimeOfToday({ time, timeZone }: { time: AgentTime; timeZone: string | undefined }) {
  if (time.totalSeconds <= 0) return <p className="text-sm text-foreground">This workspace has no agent time.</p>;
  const used = Math.min(time.usedSeconds, time.totalSeconds);
  const text = `${timeText(used)} of ${timeText(time.totalSeconds)} used today`;
  return (
    <div className="space-y-2">
      <p className="text-sm text-foreground">
        {text}. <span className="text-muted-foreground">It starts again {localMoment(new Date(time.resetsAt), new Date(), timeZone)}.</span>
      </p>
      <div
        role="progressbar"
        aria-label="Agent time used today"
        aria-valuemin={0}
        aria-valuemax={time.totalSeconds}
        aria-valuenow={used}
        aria-valuetext={text}
        className="h-1.5 max-w-sm overflow-hidden rounded-full bg-muted"
      >
        <div className="h-full bg-primary" style={{ width: `${(used / time.totalSeconds) * 100}%` }} />
      </div>
    </div>
  );
}
