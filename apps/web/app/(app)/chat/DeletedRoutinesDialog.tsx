'use client';

import { useState } from 'react';
import { RotateCcw, Trash2 } from '@/components/ui/icons';
import { Button } from '@/components/ui/button';
import { RetryCallout } from '@/components/ui/callout';
import ConfirmDialog from '@/components/ui/confirm-dialog';
import { DrawerBody, DrawerShell } from '@/components/ui/drawer-shell';
import { toast } from '@/components/ui/sonner';
import { Spinner } from '@/components/ui/spinner';
import type { DeletedChatRoutine } from '@madison/core/madison';
import { formatDateTime } from '@madison/core/madison/format';
import { browserTimeZone } from './chat-api';
import { daysLeft } from './DeletedChatsDialog';
import { EmptyState } from '../paged-list';
import { useDeletedRoutines } from './use-routines';

function DeletedRow({
  routine,
  busy,
  onRestore,
  onPurge,
}: {
  routine: DeletedChatRoutine;
  busy: boolean;
  onRestore: () => void;
  onPurge: () => void;
}) {
  return (
    <li className="flex items-center gap-3 py-2">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm text-foreground">{routine.name}</p>
        <p className="truncate text-xs text-muted-foreground">
          Deleted {formatDateTime({ iso: routine.deletedAt, timeZone: browserTimeZone() })} ·{' '}
          {daysLeft({ purgeAt: routine.purgeAt, now: new Date() })}
        </p>
      </div>
      {busy ? <Spinner /> : null}
      <Button variant="outline" size="sm" disabled={busy} aria-label={`Restore ${routine.name}`} onClick={onRestore}>
        <RotateCcw /> Restore
      </Button>
      {routine.canPurge ? (
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          aria-label={`Delete ${routine.name} forever`}
          className="text-danger hover:text-danger"
          onClick={onPurge}
        >
          <Trash2 /> Delete forever
        </Button>
      ) : null}
    </li>
  );
}

/** Deleted routines: each stays 30 days, then the daily purge removes it. Staff can restore one (it comes back paused), or delete it for good now. */
export function DeletedRoutinesDialog({ onClose }: { onClose: () => void }) {
  const deleted = useDeletedRoutines();
  const [purging, setPurging] = useState<DeletedChatRoutine | null>(null);
  const restore = (routine: DeletedChatRoutine) => {
    deleted.restore(routine.id).then(
      () => toast.success(`"${routine.name}" restored, paused`),
      (error: Error) => toast.error(error.message),
    );
  };
  const purge = (routine: DeletedChatRoutine) => {
    deleted.purge(routine.id).then(
      () => toast.success(`"${routine.name}" deleted for good`),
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
      title="Deleted routines"
      description={
        <span className="sr-only">
          A deleted routine stays here for 30 days and does not run. A restored routine comes back paused: resume it to run it on its
          schedule again.
        </span>
      }
    >
      <DrawerBody>
        {deleted.failed ? <RetryCallout onRetry={deleted.retry}>Madison couldn&apos;t load the deleted routines.</RetryCallout> : null}
        {!deleted.failed && !deleted.items ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner /> Loading…
          </p>
        ) : null}
        {deleted.items?.length === 0 ? <EmptyState>No deleted routines.</EmptyState> : null}
        {deleted.items && deleted.items.length > 0 ? (
          <ul aria-label="Deleted routines" className="divide-y divide-border">
            {deleted.items.map((routine) => (
              <DeletedRow
                key={routine.id}
                routine={routine}
                busy={deleted.busyId === routine.id}
                onRestore={() => restore(routine)}
                onPurge={() => setPurging(routine)}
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
          description={purging ? `"${purging.name}" is removed for good. You cannot restore it. Conversations it started stay.` : undefined}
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
