'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { APP_KEYS_MAX } from '@madison/core/madison/app-keys/contract';
import { formatDateTime } from '@madison/core/madison/format';

import { Button } from '@/components/ui/button';
import { useConfirm } from '@/components/ui/confirm-context';
import { Plug, Plus, Trash2 } from '@/components/ui/icons';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from '@/components/ui/sonner';
import { useViewerTimeZone } from '@/hooks/use-viewer-time-zone';
import { useWait } from '@/hooks/use-wait';

import { type AppKeyView, readAppKeysAgain, removeAppKey, useAppKeys } from './app-keys-api';
import { AppKeyDrawer } from './AppKeyDrawer';
import { Problem } from './Problem';
import { SettingsPanel } from './SettingsPanel';

function KeyRow({ appKey: { id, name, lastUsedAt } }: { appKey: AppKeyView }) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const timeZone = useViewerTimeZone();
  const { waiting, run } = useWait();
  const remove = async () => {
    const sure = await confirm({
      title: `Remove ${name}?`,
      description: 'The app with this key cannot use Madison any more.',
      confirmLabel: 'Remove',
    });
    if (!sure) return;
    const removed = await run(() => removeAppKey(id), 'The key is not removed.');
    if (!removed) toast.error('The key is not removed. Try again.');
    await readAppKeysAgain(queryClient);
  };
  return (
    <li className="flex items-center gap-3 px-4 py-2.5">
      <Plug aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm text-foreground">{name}</span>
        <span className="block text-xs text-muted-foreground">
          {lastUsedAt ? `Last used ${formatDateTime({ iso: lastUsedAt, timeZone })}` : 'Not used yet'}
        </span>
      </span>
      <Button type="button" size="sm" variant="outline" loading={waiting} aria-label={`Remove ${name}`} onClick={() => void remove()}>
        <Trash2 />
        Remove
      </Button>
    </li>
  );
}

/** The keys of the apps that talk to this Madison at its MCP address (MADISON_MCP_ADDRESS). */
export function AppKeysPanel() {
  const { data: keys, isPending, refetch } = useAppKeys();
  const [making, setMaking] = useState(false);
  if (isPending) return <Skeleton className="h-10 w-full" aria-label="Loading the keys" />;
  return (
    <>
      <SettingsPanel
        title="Connect an app"
        action={
          keys ? (
            <Button type="button" size="sm" variant="outline" disabled={keys.length >= APP_KEYS_MAX} onClick={() => setMaking(true)}>
              <Plus />
              New key
            </Button>
          ) : null
        }
      >
        {!keys ? (
          <div className="px-4 py-3">
            <Problem onRetry={() => void refetch()}>Madison couldn&apos;t read the keys.</Problem>
          </div>
        ) : keys.length > 0 ? (
          <ul className="divide-y divide-border">
            {keys.map((appKey) => (
              <KeyRow key={appKey.id} appKey={appKey} />
            ))}
          </ul>
        ) : null}
      </SettingsPanel>
      <AppKeyDrawer open={making} onClose={() => setMaking(false)} />
    </>
  );
}
