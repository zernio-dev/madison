'use client';

import Link from 'next/link';
import { useCallback, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import type { AdsConnection } from '@madison/core/madison';

import { Button } from '@/components/ui/button';
import { NoticeBar } from '@/components/shell/NoticeBar';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { WaitProblem, WaitStatus } from '@/components/ui/wait-status';
import { useWait } from '@/hooks/use-wait';

import { useZernioLogin } from '../settings/cloud-keys-api';
import { CheckAgain } from '../setup/CloudSteps';
import { ConnectAds } from '../setup/ConnectAds';
import { chosenPlatforms } from '../setup/Connections';
import { LoginReturnStatus } from '../setup/LoginReturnStatus';
import { forPage, useConnectReturn } from '../setup/use-connect-return';
import { useRulesStatus } from '../setup/use-rules-status';
import { SETUP_KEY } from '../setup/use-setup';
import { AccountFacts } from './AccountFacts';
import { type AdAccounts, useAdAccounts } from './use-ad-accounts';

/** A login of the platform is in Zernio, or the settings name an ad account of it. */
const isConnected = ({ state, customerId }: AdsConnection) => customerId !== null || state === 'not_chosen';

/** The states in which Madison cannot read the ad account. With `no_access` it still reads the ads (setup/contract.ts). */
const OUT_OF_REACH = new Set<AdsConnection['state']>(['reconnect', 'not_found']);

/** The words of a failed read after the page's own: its button says "Try again" already. The id of the error stays, for support. */
const reasonOf = (error: string | null) => (error ?? '').replace(/^Something went wrong[^.]*\. Try again[^.]*\.\s*/, '');

/** Why no ad account can be read or connected now, and the one way on. Null when Zernio answers. */
function ZernioProblem({
  zernio,
  cloud,
  canChange,
  onRetry,
}: Omit<AdAccounts, 'connections'> & { canChange: boolean; onRetry: () => Promise<unknown> }) {
  const { waiting, run } = useWait();
  const login = useZernioLogin(cloud && (zernio === 'no_key' || zernio === 'wrong_key'));
  if (zernio === 'connected') return null;
  if (zernio === 'unknown')
    return waiting ? (
      <WaitStatus text="Asking Zernio again…" />
    ) : (
      <WaitProblem onRetry={() => void run(onRetry, 'Zernio does not answer.')}>
        Zernio does not answer, so the state of your ad accounts is not known now.
      </WaitProblem>
    );
  const missing = zernio === 'no_key';
  // A self-hosted install has a key or the owner's Zernio login, and `login` is the connection of a hosted workspace.
  const [none, refused] = cloud
    ? ['Madison has no Zernio key yet.', 'Zernio refuses the key of this Madison.']
    : ['Madison is not connected to Zernio.', 'Zernio does not accept this Madison any more.'];
  const loginText =
    login?.state === 'none' ? 'Madison is not connected to Zernio yet.' : 'Madison’s connection to Zernio does not work any more.';
  const text = login ? loginText : missing ? none : refused;
  if (!canChange)
    return (
      <NoticeBar tone="warning" title={text}>
        The owner of the workspace can change that.
      </NoticeBar>
    );
  return (
    <NoticeBar
      tone="warning"
      title={text}
      action={
        <Button asChild size="sm" variant="outline">
          {missing && (!login || login.state === 'none') ? (
            <Link href="/setup">Open the set-up</Link>
          ) : (
            <Link href={login ? '/settings#zernio-login' : cloud ? '/settings#key-zernio' : '/settings'}>Open Settings</Link>
          )}
        </Button>
      }
    />
  );
}

/**
 * The ad accounts that Madison works on, each on the same row as in step 1 of the set-up (ConnectAds), with what Madison knows of it.
 * Below them, a platform with no login yet can be connected. `canChange`: an owner; a member reads the page and has no buttons.
 */
export function AdAccountsView({ canChange }: { canChange: boolean }) {
  const queryClient = useQueryClient();
  const login = useConnectReturn();
  const { accounts, loading, error, refetch, rests, details } = useAdAccounts({ follows: login.returned !== null });
  const { data: rules } = useRulesStatus(accounts !== null && chosenPlatforms(accounts.connections).length > 0);
  // A look that Zernio does not answer must not take the buttons away in the middle of a save.
  const [holds, setHolds] = useState(0);
  const holdPage = useCallback(() => {
    setHolds((count) => count + 1);
    return () => setHolds((count) => count - 1);
  }, []);
  if (loading)
    return (
      <div className="space-y-3">
        {forPage(login.returned) ? <LoginReturnStatus login={login} /> : <WaitStatus text="Loading your ad accounts…" />}
        <Skeleton className="h-40 w-full" aria-label="Loading the ad accounts" />
      </div>
    );
  if (!accounts)
    return (
      <div className="space-y-3">
        {login.returned?.kind === 'connected' ? null : <LoginReturnStatus login={login} />}
        <WaitProblem onRetry={() => void refetch()}>{`Madison could not load your ad accounts. ${reasonOf(error)}`.trim()}</WaitProblem>
      </div>
    );

  const { zernio, cloud, connections } = accounts;
  const detailsProblem = details.isError && !details.isFetching ? details.error.message : null;
  const keyWorks = zernio !== 'no_key' && zernio !== 'wrong_key';
  const connected = connections.filter(isConnected);
  // An owner connects the other platforms here too, below the accounts. One list, so that a row that changes keeps its open dialog.
  const others = canChange && keyWorks ? connections.filter((connection) => !isConnected(connection)) : [];
  const chosen = connections.filter(({ customerId }) => customerId !== null).length;
  // As in the set-up: the page finds a new login by itself, and only a look that failed needs the button. ZernioProblem has the rest.
  // The first look did not wait for Zernio, and the full one is on its way: each row says that it is checked.
  const checking = connections.some((connection) => connection.checking);
  const unread = !checking && zernio === 'connected' && (error !== null || connections.some(({ state }) => state === 'unknown'));
  return (
    <div className="space-y-3 @container">
      {checking ? null : <ZernioProblem zernio={zernio} cloud={cloud} canChange={canChange} onRetry={refetch} />}
      {/* A login that this browser did not start: only Madison's server knows the platform. */}
      {login.returned?.platform === null ? <LoginReturnStatus login={login} /> : null}
      {detailsProblem && chosen > 0 ? (
        <WaitProblem onRetry={() => void details.refetch()}>
          {`The last checks and the spend are missing here now. ${reasonOf(detailsProblem)}`.trim()}
        </WaitProblem>
      ) : null}
      {connected.length === 0 && zernio === 'connected' ? (
        <p className="text-sm text-foreground">
          {canChange ? 'No ad account is connected yet.' : 'No ad account is connected yet. The owner of the workspace connects them.'}
        </p>
      ) : null}
      {connected.length + others.length > 0 ? (
        <Card padding="none" className="divide-y divide-border">
          {[...connected, ...others].map((connection) => {
            const facts = details.data?.find(({ customerId }) => customerId === connection.customerId);
            // Read, and nothing known of this account: no facts, and no wait for them.
            const known = facts !== undefined || (details.isFetching && !detailsProblem);
            return (
              <ConnectAds
                key={connection.platform}
                connection={connection}
                canChoose={canChange && (zernio === 'connected' || holds > 0)}
                canRemove={chosen > 1}
                holdPage={holdPage}
                from="accounts"
                login={login}
                rules={rules?.find(({ platform }) => platform === connection.platform) ?? null}
                facts={
                  connection.customerId !== null && known ? (
                    <AccountFacts details={facts} paused={!keyWorks || OUT_OF_REACH.has(connection.state)} />
                  ) : null
                }
              />
            );
          })}
          {canChange && ((cloud && unread) || (rests && !checking)) ? (
            <CheckAgain
              failed={cloud && unread}
              onCheck={() => queryClient.refetchQueries({ queryKey: SETUP_KEY }, { throwOnError: true })}
            />
          ) : null}
        </Card>
      ) : null}
    </div>
  );
}
