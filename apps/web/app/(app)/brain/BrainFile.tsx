'use client';

import { useQuery } from '@tanstack/react-query';
import { RetryCallout } from '@/components/ui/callout';
import { Skeleton } from '@/components/ui/skeleton';
import { leaveWhenSignedOut } from '@/libs/auth/signed-out';
import { timedFetch } from '@/libs/timed-fetch';
import { MAX_FILE_BYTES, type CompanyFile } from '@madison/core/madison/brain/company-files-types';
import { readableMarkdown } from '@madison/core/madison/brain/frontmatter';
import { Markdown } from '../Markdown';
import { MADISON_QUERY_KEY } from '../paged-list';
import { formatBytes } from './brain-look';

async function fetchFile(from: 'file' | 'text', path: string): Promise<CompanyFile> {
  const response = await timedFetch(`/api/brain/${from}?path=${encodeURIComponent(path)}`, { cache: 'no-store' });
  leaveWhenSignedOut(response);
  if (!response.ok) throw new Error(`File answered ${response.status}`);
  return response.json() as Promise<CompanyFile>;
}

/**
 * One file of the brain, to read. `from`: `file` takes a path of the company's files (the Files view), `text` the id of a file on the
 * map, Madison's own too. `heading`: with its path and size above it.
 */
export function BrainFile({ path, from, heading = false }: { path: string; from: 'file' | 'text'; heading?: boolean }) {
  const file = useQuery({
    queryKey: [...MADISON_QUERY_KEY, 'brain-file', from, path],
    queryFn: () => fetchFile(from, path),
    staleTime: 30 * 1000,
    retry: false,
  });
  if (file.isPending) return <Skeleton className="h-24 w-full" />;
  if (file.error)
    return (
      <RetryCallout onRetry={() => void file.refetch()}>
        This file did not load. It may have moved: reload the page, or try again.
      </RetryCallout>
    );
  const { data } = file;
  return (
    <article aria-label={path} className="space-y-3">
      {heading ? (
        <header className="flex flex-wrap items-baseline justify-between gap-x-4 border-b border-border pb-2">
          <h2 className="min-w-0 break-all font-mono text-sm font-medium">{path}</h2>
          <span className="text-xs text-muted-foreground tabular-nums">{formatBytes(data.size)}</span>
        </header>
      ) : null}
      {data.kind === 'too_big' ? (
        <p className="text-sm text-muted-foreground">
          This file is {formatBytes(data.size)}. Files over {MAX_FILE_BYTES / 1024 / 1024} MB are not shown.
        </p>
      ) : data.kind === 'binary' ? (
        <p className="text-sm text-muted-foreground">This file is not text, so it is not shown.</p>
      ) : data.markdown ? (
        <Markdown>{readableMarkdown(data.content)}</Markdown>
      ) : (
        <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded-sm bg-muted p-3 font-mono text-xs">{data.content}</pre>
      )}
    </article>
  );
}
