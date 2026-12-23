'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { RetryCallout } from '@/components/ui/callout';
import { Skeleton } from '@/components/ui/skeleton';
import { keepAskedPage, takeAskedPage } from '@/libs/setup/after-setup';
import { skipSetupForNow } from '@/libs/setup/setup-skip';

import { EarlierData } from './EarlierData';
import { LoginReturnStatus } from './LoginReturnStatus';
import { SetupStory } from './SetupStory';
import { useConnectReturn } from './use-connect-return';
import { useSetup } from './use-setup';

/**
 * The set-up page of a self-hosted Madison (`/setup`, its own tab): the set-up story. "Open Madison" on its last step stores
 * the end of the set-up and opens the page that the person asked for before it (`asked`), else Monitoring. The page never leaves by
 * itself: the person may add the other ad platform. `firstRun`: the set-up was never done. Then a state that cannot be read offers
 * "Open Monitoring", which opens the app for this browser session, with a cookie. Later (from the nav or Settings) the page only shows the steps.
 */
export function SetupPage({ firstRun, asked = null }: { firstRun: boolean; asked?: string | null }) {
  const router = useRouter();
  // The Done button waits while a save runs, and until the person read its result.
  const [held, setHeld] = useState(false);
  const login = useConnectReturn();
  // Back from a login: Zernio can have the new connection only later, also where another ad account is chosen already.
  const { data: setup, isPending, isError, refetch } = useSetup({ showsSteps: true, follows: login.returned !== null });
  const skip = () => {
    skipSetupForNow();
    router.push('/');
    // The layout is read again too: the app gets its navigation.
    router.refresh();
  };
  useEffect(() => keepAskedPage(asked), [asked]);
  const openApp = firstRun ? (
    <Button type="button" size="sm" variant="outline" onClick={skip}>
      Open Monitoring
    </Button>
  ) : null;

  if (isPending) {
    return (
      <div className="mx-auto w-full max-w-lg space-y-3 py-4">
        <LoginReturnStatus login={login} />
        <Skeleton className="h-64 w-full" aria-label="Loading the set-up" />
      </div>
    );
  }
  if (!setup) {
    return (
      <div className="mx-auto w-full max-w-lg space-y-3 py-4">
        {/* No list of ad accounts loads here: the retry says what to do. */}
        {login.returned?.kind === 'connected' ? null : <LoginReturnStatus login={login} />}
        <RetryCallout onRetry={() => void refetch()}>Madison couldn&apos;t read its set-up.</RetryCallout>
        {openApp}
      </div>
    );
  }
  return (
    <div className="mx-auto w-full max-w-lg space-y-6">
      {/* The title of each step is the one that shows. */}
      <h1 className="sr-only">Set up Madison</h1>
      {setup.earlierData ? <EarlierData earlierData={setup.earlierData} guided /> : null}
      <SetupStory
        setup={setup}
        unread={isError}
        held={held}
        onHeld={setHeld}
        login={login}
        firstRun={firstRun}
        onDone={() => {
          // The layout is read again too: the app gets its navigation.
          router.replace(takeAskedPage());
          router.refresh();
        }}
      />
    </div>
  );
}
