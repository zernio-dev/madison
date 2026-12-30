'use client';

import { useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';

import type { CloudKeys } from '@madison/core/madison/setup/cloud-keys-contract';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { RefreshCw } from '@/components/ui/icons';
import { Callout, RetryCallout } from '@/components/ui/callout';
import { Skeleton } from '@/components/ui/skeleton';
import { WaitStatus } from '@/components/ui/wait-status';
import { useWait } from '@/hooks/use-wait';

import { CloudKeyField } from '../settings/CloudKeyField';
import { CLOUD_KEYS_KEY, useCloudKeys } from '../settings/cloud-keys-api';
import { ZernioLoginField } from '../settings/ZernioLoginField';
import { SETUP_KEY } from './use-setup';

const OWNER_ONLY = 'Only the owner of the workspace can change this. Ask the owner to set it up.';

/** The keys of the workspace, and a change that the set-up reads again: the step's live state follows the saved key. */
function useKeys() {
  const queryClient = useQueryClient();
  const query = useCloudKeys();
  const changed = (next: CloudKeys) => {
    queryClient.setQueryData(CLOUD_KEYS_KEY, next);
    void queryClient.invalidateQueries({ queryKey: SETUP_KEY });
  };
  return { ...query, changed };
}

function Waiting({ pending, onRetry }: { pending: boolean; onRetry: () => void }) {
  return pending ? (
    <Skeleton className="h-9 w-full" aria-label="Loading the keys" />
  ) : (
    <RetryCallout onRetry={onRetry}>Madison couldn&apos;t read the keys.</RetryCallout>
  );
}

/** Zernio's pages that a person with no Zernio account goes through, in order. */
export const ZERNIO_LINKS = {
  signUp: 'https://zernio.com/signup',
  apiKeys: 'https://zernio.com/dashboard/api-keys',
} as const;

function Outside({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="font-medium text-foreground underline underline-offset-2 hover:text-muted-foreground"
    >
      {children}
    </a>
  );
}

/**
 * How a person with no Zernio account gets a key, with Zernio's pages: the account, then the key. The ad platforms are connected
 * here after it, in Zernio's login (the rows below). Shown until the workspace has a key.
 */
function ZernioKeyHowTo() {
  return (
    <div className="space-y-2 px-4 py-3 text-sm">
      <p className="text-muted-foreground">
        Madison reads your Google Ads and Meta ads through Zernio, with this key. No Zernio account yet? It takes two steps:
      </p>
      <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
        <li>
          <Outside href={ZERNIO_LINKS.signUp}>Sign up at zernio.com</Outside>, or log in.
        </li>
        <li>
          In <Outside href={ZERNIO_LINKS.apiKeys}>API keys</Outside>, create a key, then paste it below.
        </li>
      </ol>
      <p className="text-muted-foreground">Then you connect Google Ads, Meta Ads or both here.</p>
    </div>
  );
}

/**
 * Step 1 in the cloud, as in Settings: the workspace's Zernio login. Where there is none to make, its Zernio API key (CLOUDKEYS), and
 * until that is set how to get one (ZernioKeyHowTo). An owner does it; a member sees the state. `refused`: Zernio does not accept what is there.
 */
export function CloudZernioKey({ refused }: { refused: boolean }) {
  const { data: keys, isPending, refetch, changed } = useKeys();
  if (!keys) return <Waiting pending={isPending} onRetry={() => void refetch()} />;
  if (keys.zernioLogin)
    return (
      <Card padding="none" className="divide-y divide-border">
        <ZernioLoginField keys={keys} login={keys.zernioLogin} refused={refused} onChange={changed} />
        {keys.canChange ? null : <p className="px-4 py-3 text-sm text-muted-foreground">{OWNER_ONLY}</p>}
      </Card>
    );
  return (
    <Card padding="none" className="divide-y divide-border">
      {keys.canChange && keys.keys.zernio.state !== 'set' ? <ZernioKeyHowTo /> : null}
      <CloudKeyField name="zernio" keys={keys} refused={refused} onChange={changed} />
      {keys.canChange ? null : <p className="px-4 py-3 text-sm text-muted-foreground">{OWNER_ONLY}</p>}
    </Card>
  );
}

/** Under the ad accounts: the page could not read them (`failed`), or it does not look often any more. It looks seldom by itself, and this does it now. */
export function CheckAgain({ onCheck, failed = true }: { onCheck: () => Promise<unknown>; failed?: boolean }) {
  const { waiting, problem, run } = useWait();
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 px-4 py-3">
      {failed ? <p className="min-w-0 flex-1 basis-56 text-sm text-muted-foreground">Madison could not check your ad accounts.</p> : null}
      <Button
        type="button"
        size="sm"
        variant="outline"
        loading={waiting}
        onClick={() => void run(onCheck, 'Madison could not check. Try again.')}
      >
        {waiting ? null : <RefreshCw />}
        {waiting ? 'Checking…' : 'Check again'}
      </Button>
      {waiting ? <WaitStatus className="basis-full" /> : null}
      {problem ? (
        <Callout tone="danger" className="basis-full">
          {problem}
        </Callout>
      ) : null}
    </div>
  );
}
