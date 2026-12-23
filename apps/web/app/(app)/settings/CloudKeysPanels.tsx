'use client';

import { useQueryClient } from '@tanstack/react-query';

import type { CloudKeys } from '@madison/core/madison/setup/cloud-keys-contract';

import { RetryCallout } from '@/components/ui/callout';
import { Skeleton } from '@/components/ui/skeleton';

import { SETUP_KEY } from '../setup/use-setup';
import { CloudKeyField } from './CloudKeyField';
import { CLOUD_KEYS_KEY, useCloudKeys } from './cloud-keys-api';
import { CloudModelChoice } from './CloudModelChoice';
import { SettingsPanel } from './SettingsPanel';
import { ZernioLoginField } from './ZernioLoginField';

const OWNER_ONLY = 'Only an owner of the workspace can change these.';

/**
 * The keys of a hosted workspace, in Settings (CLOUDKEYS): the Zernio login (where there is none, the API key), the model that chats and jobs run on, and the API
 * keys of the model providers. An owner saves, changes and removes them; every member sees the model, and whether each key is set. Each key field has the id `key-<name>`: the link of the notice lands on it.
 */
export function CloudKeysPanels() {
  const queryClient = useQueryClient();
  const { data: keys, isPending, isError, refetch } = useCloudKeys();
  // A key also changes the set-up (its steps, and whether the Rules page has a Zernio key): it is read again, as the set-up's own step does.
  const changed = (next: CloudKeys) => {
    queryClient.setQueryData(CLOUD_KEYS_KEY, next);
    void queryClient.invalidateQueries({ queryKey: SETUP_KEY });
  };
  const ownerNote = keys && !keys.canChange ? OWNER_ONLY : null;

  return (
    <div id="keys" className="scroll-mt-4 space-y-3">
      <SettingsPanel title="Zernio" description={ownerNote}>
        {keys?.zernioLogin ? (
          <ZernioLoginField keys={keys} login={keys.zernioLogin} from="settings" onChange={changed} />
        ) : keys ? (
          <CloudKeyField name="zernio" keys={keys} onChange={changed} />
        ) : (
          <Loading pending={isPending} failed={isError} onRetry={() => void refetch()} />
        )}
      </SettingsPanel>
      <SettingsPanel title="Model and API keys" description={ownerNote}>
        {keys ? (
          <div className="divide-y divide-border">
            <CloudModelChoice keys={keys} onChange={changed} />
            <CloudKeyField name="anthropic" keys={keys} onChange={changed} />
            <CloudKeyField name="openai" keys={keys} onChange={changed} />
            <CloudKeyField name="gemini" keys={keys} onChange={changed} />
          </div>
        ) : (
          <Loading pending={isPending} failed={isError} onRetry={() => void refetch()} />
        )}
      </SettingsPanel>
    </div>
  );
}

function Loading({ pending, failed, onRetry }: { pending: boolean; failed: boolean; onRetry: () => void }) {
  if (failed || !pending)
    return (
      <div className="px-4 py-3">
        <RetryCallout onRetry={onRetry}>Madison couldn&apos;t read the keys.</RetryCallout>
      </div>
    );
  return (
    <div className="px-4 py-3">
      <Skeleton className="h-9 w-full" aria-label="Loading the keys" />
    </div>
  );
}
