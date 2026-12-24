'use client';

import type { ReactNode } from 'react';
import { Ban, Check, Loader2 } from '@/components/ui/icons';
import { ErrorMark } from '@/components/ui/marks';
import { cn } from '@/libs/utils/cn';
import type { Subagent, Subagents } from './transcript';

const STATUS: Record<Subagent['status'], { word: string; icon: ReactNode }> = {
  running: { word: 'running', icon: <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" /> },
  completed: { word: 'done', icon: <Check className="size-3.5 shrink-0 text-foreground" /> },
  failed: { word: 'failed', icon: <ErrorMark className="mr-0 size-3.5" /> },
  stopped: { word: 'stopped', icon: <Ban className="size-3.5 shrink-0 text-muted-foreground" /> },
};

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** One line that says what the subagents of the turn are doing, and that the turn is not over while one still runs. */
export function describeSubagents({ tasks, replyDone }: Subagents): string {
  const running = tasks.filter((task) => task.status === 'running');
  const background = running.filter((task) => task.background).length;
  if (replyDone && background > 0) return `Reply done; ${count(background, 'background agent')} still running`;
  if (running.length === 0) return tasks.length === 1 ? 'Subagent finished' : `All ${tasks.length} subagents finished`;
  if (running.length === tasks.length) return `${count(running.length, 'subagent')} running`;
  return `${running.length} of ${tasks.length} subagents running`;
}

/**
 * The subagents of the running turn: how many still run, one row per label, and how each one ended. `listOnly`: the line above says already
 * that work goes on in the background.
 */
export function SubagentsMarker({
  subagents,
  listOnly = false,
  className,
}: {
  subagents: Subagents;
  listOnly?: boolean;
  className?: string;
}) {
  const working = subagents.tasks.some((task) => task.status === 'running');
  return (
    <section aria-label="Subagents" className={cn('max-w-md rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-xs', className)}>
      {listOnly ? null : (
        <p className="mb-1.5 flex items-center gap-2 font-medium text-foreground" role="status">
          {working ? null : <Check className="size-3.5 shrink-0 text-foreground" />}
          <span>{describeSubagents(subagents)}</span>
        </p>
      )}
      <ul className="space-y-1">
        {subagents.tasks.map((task) => (
          <li key={task.taskId} className="flex min-w-0 items-center gap-2 text-muted-foreground">
            {STATUS[task.status].icon}
            <span className="truncate" title={task.description}>
              {task.description}
            </span>
            <span className="sr-only">{`, ${STATUS[task.status].word}`}</span>
            {!listOnly && task.background && task.status === 'running' ? (
              <span className="shrink-0 text-2xs uppercase tracking-wider">background</span>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
