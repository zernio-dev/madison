'use client';

import { useMemo, useState } from 'react';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { NoticeBar } from '@/components/shell/NoticeBar';
import { Callout, RetryCallout } from '@/components/ui/callout';
import { Checkbox } from '@/components/ui/checkbox';
import ConfirmDialog from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Folder, Trash2, Undo2 } from '@/components/ui/icons';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from '@/components/ui/sonner';
import { WarningMark } from '@/components/ui/marks';
import { leaveWhenSignedOut } from '@/libs/auth/signed-out';
import { cn } from '@/libs/design-system';
import { LONG_LIMIT_MS, timedFetch } from '@/libs/timed-fetch';
import { failureOf } from '@/libs/download';
import type { Brain } from '@madison/core/madison/brain/contract';
import type { BrainStorage, PublishResult } from '@madison/core/madison/brain/store/types';
import { MADISON_QUERY_KEY } from '../paged-list';
import { endImport, ExportFirst, stoppedHere } from './BrainTransfer';

/** `owner`: this person may delete files. */
export type StorageAnswer = BrainStorage & { owner: boolean };
type LargeFile = BrainStorage['largest'][number];

const STORAGE_URL = '/api/brain/storage';
/** The share of a limit past which the page asks for room. */
const NEAR_LIMIT = 0.8;
/** The most files that link to one file, by name; the rest is a number. */
const LINKS_SHOWN = 5;

/** In MB of 1,024 × 1,024 bytes, as the limit counts them. */
export function storageSize(bytes: number): string {
  const mb = bytes / 1024 / 1024;
  if (mb >= 1) return `${mb.toLocaleString('en-US', { maximumFractionDigits: mb < 100 ? 1 : 0 })} MB`;
  return bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} B`;
}
const count = (n: number) => n.toLocaleString('en-US');
const filesText = (n: number) => `${count(n)} ${n === 1 ? 'file' : 'files'}`;

async function fetchStorage(): Promise<StorageAnswer> {
  const response = await timedFetch(STORAGE_URL, { cache: 'no-store' });
  leaveWhenSignedOut(response);
  if (!response.ok) throw await failureOf(response, false);
  return response.json() as Promise<StorageAnswer>;
}

async function changeStorage(body: { files: Array<Pick<LargeFile, 'path' | 'version'>> } | { undo: string }): Promise<PublishResult> {
  const response = await timedFetch(STORAGE_URL, {
    limitMs: LONG_LIMIT_MS,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  leaveWhenSignedOut(response);
  if (!response.ok) throw Object.assign(await failureOf(response, true), { refused: response.status < 500 });
  return ((await response.json()) as { result: PublishResult }).result;
}

/** The share of a limit that is used. A limit of 0 is full. */
const shareOf = (used: number, max: number) => (max > 0 ? used / max : 1);

/** What the brain takes of its limits (the cloud). */
export const useBrainStorage = ({ enabled }: { enabled: boolean }) =>
  useQuery({
    queryKey: [...MADISON_QUERY_KEY, 'brain-storage'],
    queryFn: fetchStorage,
    enabled,
    staleTime: 60 * 1000,
    // The files of an import that runs come in from another page.
    refetchInterval: ({ state }) => (state.data?.importing.some(({ running }) => running) ? 15_000 : false),
  });

/** From 80% of a limit on: how full the brain is, what to do, and the way to the largest files. */
export function StorageCallout({ storage, onOpen }: { storage: StorageAnswer; onOpen?: () => void }) {
  const { bytes, maxBytes, files, maxFiles, owner } = storage;
  const byFiles = shareOf(files, maxFiles) > shareOf(bytes, maxBytes);
  const share = byFiles ? shareOf(files, maxFiles) : shareOf(bytes, maxBytes);
  if (!(share >= NEAR_LIMIT)) return null;
  const full = share >= 1;
  const used = byFiles ? `${count(files)} of ${filesText(maxFiles)}` : `${storageSize(bytes)} of ${storageSize(maxBytes)}`;
  return (
    <NoticeBar
      tone={full ? 'danger' : 'warning'}
      title={full ? `The brain is full: ${used}.` : `The brain is ${Math.floor(share * 100)}% full: ${used}.`}
      action={
        onOpen ? (
          <Button size="sm" variant="outline" onClick={onOpen}>
            See the largest files
          </Button>
        ) : undefined
      }
    >
      {full ? 'Nothing new can be saved in it. ' : null}
      {owner ? "Delete files that you don't need." : 'Ask an owner of the workspace to delete files.'}
    </NoticeBar>
  );
}

/** An import of a big zip that is not finished: nobody takes the brain for complete. */
export function ImportCallout({ importing: { id, done, total, running } }: { importing: BrainStorage['importing'][number] }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const keep = async () => {
    setBusy(true);
    try {
      await endImport(id);
      await queryClient.invalidateQueries({ queryKey: MADISON_QUERY_KEY });
    } catch (error) {
      toast.error('Try again', { description: error instanceof Error ? error.message : undefined });
    } finally {
      setBusy(false);
    }
  };
  const files = `${count(done)} of ${filesText(total)} are in the brain.`;
  if (running && !stoppedHere.has(id)) return <NoticeBar tone="info" title={`An import is running: ${files}`} />;
  return (
    <NoticeBar
      tone="warning"
      title={`An import is not finished: ${files}`}
      action={
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void keep()}>
          Keep the brain as it is
        </Button>
      }
    >
      Import the same zip again to add the rest.
    </NoticeBar>
  );
}

function Meter({ label, share, text }: { label: string; share: number; text: string }) {
  const percent = Math.min(Math.round(share * 100), 100);
  return (
    <span className="flex items-center gap-2 text-sm tabular-nums">
      <span
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={text}
        className="h-1.5 w-24 overflow-hidden rounded-full bg-border"
      >
        <span className="block h-full bg-foreground" style={{ width: `${percent}%` }} />
      </span>
      {text}
    </span>
  );
}

/** The company's files that link to `path`, but for the ones that go too. */
function linksTo(path: string, { nodes, edges, fileLinks = [] }: Brain, going: ReadonlySet<string>): string[] {
  const own = new Set(nodes.filter((node) => node.own).map((node) => node.id));
  const links = [...edges, ...fileLinks].filter(({ from, to }) => to === path && from !== path && !going.has(from) && !own.has(from));
  return [...new Set(links.map(({ from }) => from))].sort();
}
/** A path that the map finds in a text. One with a space, for example, it does not. */
const FOUND_IN_TEXTS = /^(?:knowledge|assets|skills)\/[A-Za-z0-9._/-]+\.[a-z0-9]+$/;
const skillOf = (path: string) => /^skills\/([^/]+)\//.exec(path)?.[1];

/** The confirm: every file by its name and size, and what links to it. */
function DeleteDialog({
  files,
  brain,
  brainPending,
  busy,
  onCancel,
  onDelete,
}: {
  files: LargeFile[];
  /** The brain's map, for its links; null when it could not be read. */
  brain: Brain | null;
  brainPending: boolean;
  busy: boolean;
  onCancel: () => void;
  onDelete: () => void;
}) {
  const going = new Set(files.map(({ path }) => path));
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => (open ? undefined : onCancel())}
      title={`Delete ${filesText(files.length)}?`}
      description={`This frees ${storageSize(files.reduce((sum, { size }) => sum + size, 0))}. You can undo it only until the brain changes again.`}
      confirmLabel="Delete"
      loading={busy}
      confirmDisabled={brainPending}
      onConfirm={onDelete}
      extra={
        <>
          <ul aria-label="Files to delete" className="max-h-64 space-y-2 overflow-y-auto rounded-md border border-border p-3 text-sm">
            {files.map(({ path, size }) => {
              const links = brain ? linksTo(path, brain, going) : [];
              const skill = skillOf(path);
              return (
                <li key={path}>
                  <span className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0 break-all font-mono text-xs">{path}</span>
                    <span className="shrink-0 tabular-nums">{storageSize(size)}</span>
                  </span>
                  {links.length > 0 ? (
                    <span className="block break-words text-foreground">
                      <WarningMark />
                      Linked from {links.slice(0, LINKS_SHOWN).join(', ')}
                      {links.length > LINKS_SHOWN ? ` and ${filesText(links.length - LINKS_SHOWN)} more` : ''}
                    </span>
                  ) : null}
                  {skill ? (
                    <span className="block break-words text-foreground">
                      <WarningMark />
                      Part of the skill {skill}
                    </span>
                  ) : null}
                  {brain && !FOUND_IN_TEXTS.test(path) ? (
                    <span className="block text-foreground">
                      <WarningMark />
                      Links to this file are not known
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {brainPending ? (
            <p role="status" className="text-sm">
              Looking for links to these files…
            </p>
          ) : !brain ? (
            <Callout tone="warning">The links between the files could not be read. Another file can link to one of these.</Callout>
          ) : (
            <>
              {brain.textsUnread ? (
                <Callout tone="warning">Not every file was searched for links. Another file can link to one of these.</Callout>
              ) : null}
              {brain.partial ? (
                <Callout tone="warning">This brain has more than its map can show. Another file can link to one of these.</Callout>
              ) : null}
            </>
          )}
          <ExportFirst />
        </>
      }
    />
  );
}

/** What the brain takes of its limits and its largest files, which an owner of the workspace can delete. */
export function StorageView({
  storage,
  brain,
  brainPending = false,
}: {
  storage: UseQueryResult<StorageAnswer>;
  brain: Brain | null;
  brainPending?: boolean;
}) {
  const queryClient = useQueryClient();
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  /** The files as the person saw them when they pressed Delete: these versions are deleted, and no other. */
  const [asking, setAsking] = useState<LargeFile[] | null>(null);
  const [busy, setBusy] = useState(false);
  const { data } = storage;
  const selected = useMemo(() => data?.largest.filter(({ path }) => chosen.has(path)) ?? [], [data, chosen]);

  if (storage.isPending) return <Skeleton className="h-40 w-full" />;
  if (!data) return <RetryCallout onRetry={() => void storage.refetch()}>The storage of the brain did not load.</RetryCallout>;

  const change = async (work: () => Promise<void>, failed: string, unsure: string) => {
    setBusy(true);
    try {
      await work();
    } catch (error) {
      // Without a clear no from the server (no answer, or an error of its own), files can be gone.
      const refused = error instanceof Error && 'refused' in error && error.refused === true;
      toast.error(refused ? failed : unsure, { description: error instanceof Error ? error.message : undefined });
    } finally {
      setAsking(null);
      setBusy(false);
      await queryClient.invalidateQueries({ queryKey: MADISON_QUERY_KEY });
    }
  };
  const undo = (id: string) =>
    change(
      async () => {
        const { added } = await changeStorage({ undo: id });
        toast.success(`Undone: ${filesText(added)} back in the brain`);
      },
      "The delete wasn't undone",
      'The undo may not have finished. Look at the list',
    );
  const remove = (files: LargeFile[]) =>
    change(
      async () => {
        const { id, removed } = await changeStorage({ files: files.map(({ path, version }) => ({ path, version })) });
        setChosen(new Set());
        toast.success(`Deleted ${filesText(removed)}`, {
          duration: 15_000,
          action: id ? { label: 'Undo', onClick: () => void undo(id) } : undefined,
        });
      },
      'Nothing was deleted',
      'The delete may not have finished. Look at the list',
    );
  const toggle = (path: string) =>
    setChosen((now) => {
      const next = new Set(now);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  return (
    <section aria-label="Storage" className="flex flex-col gap-3">
      <StorageCallout storage={data} />
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <Meter
            label="Storage used"
            share={shareOf(data.bytes, data.maxBytes)}
            text={`${storageSize(data.bytes)} of ${storageSize(data.maxBytes)}`}
          />
          <span className="text-sm tabular-nums">
            {count(data.files)} of {filesText(data.maxFiles)}
          </span>
        </div>
        {data.owner ? (
          <div className="flex items-center gap-2">
            {data.undo ? (
              <Button variant="outline" size="sm" disabled={busy} onClick={() => void undo(data.undo!.id)}>
                <Undo2 aria-hidden /> Undo the delete of {filesText(data.undo.files)}
              </Button>
            ) : null}
            {selected.length > 0 ? (
              <Button variant="destructive" size="sm" disabled={busy} onClick={() => setAsking(selected)}>
                <Trash2 aria-hidden /> Delete {filesText(selected.length)}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      {data.largest.length === 0 ? (
        <EmptyState icon={Folder} title="No files yet" />
      ) : (
        <ul aria-label="Largest files" className="divide-y divide-border rounded-lg border border-border bg-card">
          {data.largest.map(({ path, size }) => {
            const row = (
              <>
                {data.owner ? (
                  <Checkbox checked={chosen.has(path)} disabled={busy} onCheckedChange={() => toggle(path)} aria-label={path} />
                ) : null}
                <span className="min-w-0 flex-1 truncate font-mono text-xs" title={path}>
                  {path}
                </span>
                <span className="shrink-0 text-sm tabular-nums">{storageSize(size)}</span>
              </>
            );
            const look = 'flex items-center gap-3 px-3 py-2';
            return (
              <li key={path}>
                {data.owner ? (
                  <label className={cn(look, 'cursor-pointer hover:bg-muted')}>{row}</label>
                ) : (
                  <div className={look}>{row}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {asking ? (
        <DeleteDialog
          files={asking}
          brain={brain}
          brainPending={brainPending}
          busy={busy}
          onCancel={() => setAsking(null)}
          onDelete={() => void remove(asking)}
        />
      ) : null}
    </section>
  );
}
