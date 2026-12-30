'use client';

import { useState, type ReactNode } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { isPausedText } from '@madison/errors/paused';
import { Button } from '@/components/ui/button';
import { ErrorMark } from '@/components/ui/marks';
import { Pagination } from '@/components/ui/pagination';
import { Skeleton } from '@/components/ui/skeleton';
import { ContactSupport, ERROR_ID } from '@/components/ui/wait-status';
import { leaveWhenSignedOut } from '@/libs/auth/signed-out';
import { failedRequest } from '@/libs/failed-request';
import { timedFetch } from '@/libs/timed-fetch';
import { useViewerTimeZone } from '@/hooks/use-viewer-time-zone';
import { usePlatform } from './platform';

export const MADISON_QUERY_KEY = ['madison'];
export const ALL = 'all';

const REFRESHING = { staleTime: 30 * 1000, refetchInterval: 60 * 1000, retry: false } as const;
export const POLLING = { ...REFRESHING, placeholderData: keepPreviousData } as const;

/** Every filter but `days` is left out of the request while it holds `ALL`; a list with no date window leaves `days` out. */
export type ListFilters = { days?: string } & Record<string, string>;

export interface Pager {
  page: number;
  limit: number;
  loading: boolean;
  onPageChange: (page: number) => void;
}

/** An error with an id, and a paused workspace, are what the person cannot solve alone: support gets the id. `leave`: closes the dialog that it is in. */
export function ErrorBanner({ message, leave, onRetry }: { message: string; leave?: () => void; onRetry?: () => void }) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-md border border-border bg-muted/40 px-4 py-3 text-sm text-foreground"
    >
      <span className="min-w-0">
        <ErrorMark />
        {message}
      </span>
      <div className="flex flex-wrap items-center gap-2 empty:hidden">
        {onRetry ? (
          <Button size="sm" variant="outline" onClick={onRetry}>
            Try again
          </Button>
        ) : null}
        {ERROR_ID.test(message) || isPausedText(message) ? <ContactSupport problem={message} leave={leave} /> : null}
      </div>
    </div>
  );
}

/** The page's one empty state: a dashed box, with an optional headline over the text and an action under it. */
export function EmptyState({ title, action, children }: { title?: ReactNode; action?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border p-8 text-center">
      {title ? <p className="text-sm font-medium text-foreground">{title}</p> : null}
      {children ? <div className="max-w-md text-sm text-muted-foreground">{children}</div> : null}
      {action}
    </div>
  );
}

const SKELETON_ROWS = 5;

/** Loading shapes that match what arrives, so nothing jumps: report and alert cards, or the rows of a table. */
export function ListSkeleton({ shape }: { shape: 'cards' | 'rows' }) {
  if (shape === 'cards') {
    return (
      <div className="space-y-(--size-page-gutter)" role="status" aria-label="Loading">
        {[0, 1].map((card) => (
          <div
            key={card}
            className="grid gap-x-8 gap-y-4 rounded-lg border border-border bg-card px-6 py-5 lg:grid-cols-[minmax(0,1fr)_17rem]"
          >
            <div className="space-y-3">
              <Skeleton className="h-3 w-32" />
              <Skeleton className="h-5 w-2/3" />
              <Skeleton className="h-3 w-full" />
              <Skeleton className="h-3 w-5/6" />
            </div>
            <Skeleton className="h-24 w-full rounded-md" />
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="space-y-3 rounded-lg border border-border bg-card p-3" role="status" aria-label="Loading">
      <Skeleton className="h-6 w-full rounded-sm" />
      {Array.from({ length: SKELETON_ROWS }, (_, row) => (
        <div key={row} className="flex items-center gap-4 px-1">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-4 w-1/4" />
          <Skeleton className="ml-auto h-4 w-12" />
          <Skeleton className="h-4 w-16" />
        </div>
      ))}
    </div>
  );
}

export const readError = async (response: Response, fallback: string): Promise<string> =>
  (await failedRequest(response, { fallback })).message;

/** A request that a route refused, with what the refusal gives to act on. */
class RefusedError extends Error {
  constructor(
    message: string,
    readonly details: unknown,
  ) {
    super(message);
  }
}

/** `limitMs` and `next`: a time limit of its own, and what the person does when it passes (libs/timed-fetch.ts). */
export const postJson = <T = void,>(url: string, body: unknown, limit: { limitMs?: number; next?: string } = {}): Promise<T> =>
  sendJson<T>('POST', url, body, limit);

export const putJson = <T = void,>(url: string, body: unknown): Promise<T> => sendJson<T>('PUT', url, body);

export const patchJson = <T = void,>(url: string, body: unknown): Promise<T> => sendJson<T>('PATCH', url, body);

async function sendJson<T>(
  method: 'POST' | 'PUT' | 'PATCH',
  url: string,
  body: unknown,
  limit: { limitMs?: number; next?: string } = {},
): Promise<T> {
  const response = await timedFetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    ...limit,
  });
  leaveWhenSignedOut(response);
  if (!response.ok) {
    const { message, details } = await failedRequest(response, { writes: true });
    throw new RefusedError(message, details);
  }
  return response.json().catch(() => undefined) as Promise<T>;
}

export async function deleteJson<T = void>(url: string): Promise<T> {
  const response = await timedFetch(url, { method: 'DELETE' });
  leaveWhenSignedOut(response);
  if (!response.ok) throw new Error((await failedRequest(response, { writes: true })).message);
  return response.json().catch(() => undefined) as Promise<T>;
}

export async function getJson<T>(url: string, limit: { limitMs?: number } = {}): Promise<T> {
  const response = await timedFetch(url, { cache: 'no-store', ...limit });
  leaveWhenSignedOut(response);
  if (!response.ok) throw new Error((await failedRequest(response)).message);
  return response.json() as Promise<T>;
}

/** Whether any filter sits away from its default, which picks the empty state. */
export function isNarrowed(filters: ListFilters, defaults: Record<string, string> = {}): boolean {
  return Object.entries(filters).some(([name, value]) => value !== (defaults[name] ?? ALL));
}

export function filterParams(filters: ListFilters): URLSearchParams {
  const { days, ...narrowing } = filters;
  const params = new URLSearchParams(days ? { days } : {});
  for (const [name, value] of Object.entries(narrowing)) if (value !== ALL) params.set(name, value);
  return params;
}

function listUrl({ list, filters, page, limit }: { list: string; filters: ListFilters; page: number; limit: number }): string {
  const params = filterParams(filters);
  params.set('limit', String(limit));
  params.set('skip', String((page - 1) * limit));
  return `/api/${list}?${params}`;
}

/**
 * The page belongs to the filters it was picked under, so changing a filter lands on page 1 without a wasted fetch.
 * A page the list no longer reaches (rows left the window while the tab polled) falls back to the last one.
 */
export function usePagedList<TPage extends { total: number }>({
  list,
  filters,
  limit,
  enabled = true,
  pollEvery,
}: {
  list: 'stream' | 'problems' | 'history' | 'changes' | 'jobs' | 'keyword-items';
  filters: ListFilters;
  limit: number;
  enabled?: boolean;
  /** A faster poll than the default while the page says something is still running; undefined keeps the default. */
  pollEvery?: (page: TPage | undefined) => number | undefined;
}) {
  const platform = usePlatform();
  // "Today" is the day of the person who looks: the rows say each time in that clock.
  const timeZone = useViewerTimeZone();
  const scoped: ListFilters = PLATFORM_LISTS.has(list) ? { ...filters, platform, timeZone } : filters;
  return usePagedPage<TPage>({ list, filters: scoped, limit, enabled, pollEvery });
}

/** The lists that read either account; the keyword ones are Google's only. */
const PLATFORM_LISTS = new Set(['stream', 'problems', 'history', 'changes', 'jobs']);

function usePagedPage<TPage extends { total: number }>({
  list,
  filters,
  limit,
  enabled,
  pollEvery,
}: {
  list: string;
  filters: ListFilters;
  limit: number;
  enabled: boolean;
  pollEvery?: (page: TPage | undefined) => number | undefined;
}) {
  const filterKey = JSON.stringify(filters);
  const [position, setPosition] = useState({ filterKey, page: 1 });
  const page = position.filterKey === filterKey ? position.page : 1;
  const query = useQuery({
    queryKey: [...MADISON_QUERY_KEY, list, filters, page],
    queryFn: () => getJson<TPage>(listUrl({ list, filters, page, limit })),
    enabled,
    ...POLLING,
    refetchInterval: (current) => pollEvery?.(current.state.data) ?? POLLING.refetchInterval,
  });
  const lastPage = query.data && !query.isPlaceholderData ? Math.max(1, Math.ceil(query.data.total / limit)) : page;
  if (page > lastPage) setPosition({ filterKey, page: lastPage });
  const pager: Pager = { page, limit, loading: query.isFetching, onPageChange: (next) => setPosition({ filterKey, page: next }) };
  return { data: query.data, error: query.error, isPending: query.isPending, isPlaceholderData: query.isPlaceholderData, pager };
}

export function ListPager({ pager, total }: { pager: Pager; total: number }) {
  return (
    <Pagination
      page={pager.page}
      pages={Math.ceil(total / pager.limit)}
      total={total}
      limit={pager.limit}
      loading={pager.loading}
      onPageChange={pager.onPageChange}
      className="pt-3"
    />
  );
}
