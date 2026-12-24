'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { RetryCallout } from '@/components/ui/callout';
import { Skeleton } from '@/components/ui/skeleton';
import { WaitStatus } from '@/components/ui/wait-status';
import { keepAskedPage, takeAskedPage } from '@/libs/setup/after-setup';
import { skipSetupForNow } from '@/libs/setup/setup-skip';

import { EarlierData } from './EarlierData';
import { LoginReturnStatus } from './LoginReturnStatus';
import { SetupStory } from './SetupStory';
import { useConnectReturn } from './use-connect-return';
import { useSetupLooks } from './use-setup';

/**
 * A full load: the server draws the frame of the app, with its menu. A move of the router keeps the frame of the set-up, and the router of
 * the hosted app drops a `refresh()` that comes right after it.
 */
const leaveFor = (page: string) => window.location.replace(page);

/**
 * The set-up page of a self-hosted Madison (`/setup`, its own tab): the set-up story. "Open Madison" on its last step stores
 * the end of the set-up and opens the page that the person asked for before it (`asked`), else Monitoring. The page never leaves by
 * itself: the person may add the other ad platform. `firstRun`: the set-up was never done. Then a state that cannot be read offers
 * "Open Monitoring", which opens the app for this browser session, with a cookie. Later (from the nav or Settings) the page only shows the steps.
 */
export function SetupPage({ firstRun, asked = null }: { firstRun: boolean; asked?: string | null }) {
  // The Done button waits while a save runs, and until the person read its result.
  const [held, setHeld] = useState(false);
  const login = useConnectReturn();
  // Back from a login: Zernio can have the new connection only later, also where another ad account is chosen already.
  const { setup: look, rests } = useSetupLooks({ showsSteps: true, follows: login.returned !== null, opens: true });
  const { data: setup, isPending, isError, refetch } = look;
  const skip = () => {
    skipSetupForNow();
    leaveFor('/');
  };
  useEffect(() => keepAskedPage(asked), [asked]);
  // Finished in another window: the server draws the frame of a set-up that can be closed, with the way into the app.
  const router = useRouter();
  useEffect(() => {
    if (!firstRun) return;
    const back = () => router.refresh();
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, [firstRun, router]);
  const openApp = firstRun ? (
    <Button type="button" size="sm" variant="outline" onClick={skip}>
      Open Monitoring
    </Button>
  ) : null;

  if (isPending) {
    return (
      <div className="mx-auto w-full max-w-lg space-y-3 py-4">
        {login.returned ? <LoginReturnStatus login={login} /> : <WaitStatus text="Loading your set-up…" />}
        <Skeleton className="h-64 w-full" aria-label="Loading the set-up" />
      </div>
    );
  }
  if (!setup) {
    return (
      <div className="mx-auto w-full max-w-lg space-y-3 py-4">
        {/* No list of ad accounts loads here: the retry says what to do. */}
        {login.returned?.kind === 'connected' ? null : <LoginReturnStatus login={login} />}
        <RetryCallout onRetry={() => void refetch()}>Madison could not load your set-up.</RetryCallout>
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
        rests={rests}
        held={held}
        onHeld={setHeld}
        login={login}
        firstRun={firstRun}
        onDone={() => leaveFor(takeAskedPage())}
      />
    </div>
  );
}
