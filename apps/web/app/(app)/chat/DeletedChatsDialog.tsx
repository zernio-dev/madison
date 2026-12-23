'use client';

import { useState } from 'react';
import { RotateCcw, Trash2 } from '@/components/ui/icons';
import { Button } from '@/components/ui/button';
import { RetryCallout } from '@/components/ui/callout';
import ConfirmDialog from '@/components/ui/confirm-dialog';
import { DrawerBody, DrawerShell } from '@/components/ui/drawer-shell';
import { toast } from '@/components/ui/sonner';
import { Spinner } from '@/components/ui/spinner';
import type { DeletedChatSession } from '@madison/core/madison';
import { formatDateTime } from '@madison/core/madison/format';
import { browserTimeZone } from './chat-api';
import { EmptyState } from '../paged-list';
import { useDeletedConversations } from './use-conversations';

const DAY_MS = 24 * 60 * 60 * 1000;
const UNTITLED = 'New chat';

/** "today" on the last day, so a chat is never shown as gone while it is still listed. */
export function daysLeft({ purgeAt, now }: { purgeAt: string; now: Date }): string {
  const days = Math.floor((new Date(purgeAt).getTime() - now.getTime()) / DAY_MS);
  if (days < 1) return 'Removed for good today';
  return `Removed for good in ${days} day${days === 1 ? '' : 's'}`;
}

function DeletedRow({
  chat,
  busy,
  onRestore,
  onPurge,
}: {
  chat: DeletedChatSession;
  busy: boolean;
  onRestore: () => void;
  onPurge: () => void;
}) {
  const title = chat.title ?? UNTITLED;
  return (
    <li className="flex items-center gap-3 py-2">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm text-foreground">{title}</p>
        <p className="truncate text-xs text-muted-foreground">
          Deleted {formatDateTime({ iso: chat.deletedAt, timeZone: browserTimeZone() })} ·{' '}
          {daysLeft({ purgeAt: chat.purgeAt, now: new Date() })}
        </p>
      </div>
      {busy ? <Spinner /> : null}
      <Button variant="outline" size="sm" disabled={busy} aria-label={`Restore ${title}`} onClick={onRestore}>
        <RotateCcw /> Restore
      </Button>
      {chat.canPurge ? (
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          aria-label={`Delete ${title} forever`}
          className="text-danger hover:text-danger"
          onClick={onPurge}
        >
          <Trash2 /> Delete forever
        </Button>
      ) : null}
    </li>
  );
}

/** Deleted conversations: each stays 30 days, then the daily purge removes it. Staff can restore one, or delete it for good now. */
export function DeletedChatsDialog({ onClose }: { onClose: () => void }) {
  const deleted = useDeletedConversations({ open: true });
  const [purging, setPurging] = useState<DeletedChatSession | null>(null);
  const titleOf = (chat: DeletedChatSession) => chat.title ?? UNTITLED;
  const restore = (chat: DeletedChatSession) => {
    deleted.restore(chat.id).then(
      () => toast.success(`"${titleOf(chat)}" restored`),
      (error: Error) => toast.error(error.message),
    );
  };
  const purge = (chat: DeletedChatSession) => {
    deleted.purge(chat.id).then(
      () => toast.success(`"${titleOf(chat)}" deleted for good`),
      (error: Error) => toast.error(error.message),
    );
  };
  return (
    <DrawerShell
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="lg"
      title="Deleted conversations"
      description={
        <span className="sr-only">
          A deleted conversation stays here for 30 days. Restore it to get back its messages, reports and staged edits.
        </span>
      }
    >
      <DrawerBody>
        {deleted.failed ? <RetryCallout onRetry={deleted.retry}>Madison couldn&apos;t load the deleted conversations.</RetryCallout> : null}
        {!deleted.failed && !deleted.items ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner /> Loading…
          </p>
        ) : null}
        {deleted.items?.length === 0 ? <EmptyState>No deleted conversations.</EmptyState> : null}
        {deleted.items && deleted.items.length > 0 ? (
          <ul aria-label="Deleted conversations" className="divide-y divide-border">
            {deleted.items.map((chat) => (
              <DeletedRow
                key={chat.id}
                chat={chat}
                busy={deleted.busyId === chat.id}
                onRestore={() => restore(chat)}
                onPurge={() => setPurging(chat)}
              />
            ))}
          </ul>
        ) : null}
        <ConfirmDialog
          open={purging !== null}
          onOpenChange={(open) => {
            if (!open) setPurging(null);
          }}
          title="Delete forever?"
          description={
            purging
              ? `"${titleOf(purging)}" is removed for good, with its messages, reports and staged edits. You cannot restore it.`
              : undefined
          }
          confirmLabel="Delete forever"
          onConfirm={() => {
            if (purging) purge(purging);
            setPurging(null);
          }}
        />
      </DrawerBody>
    </DrawerShell>
  );
}
