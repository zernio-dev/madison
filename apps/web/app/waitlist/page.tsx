import { notFound } from 'next/navigation';

import { SignInFrame } from '@/components/shell/SignInFrame';
import { cloudSignIn, isCloudAuth } from '@/libs/auth/config';

export const metadata = { title: 'Waitlist' };

/**
 * Where a hosted Madison (`MADISON_MODE=cloud`) sends a new person when the limits allow no sign-up now: today's new workspaces
 * are taken (`MADISON_CAP_SIGNUPS_PER_DAY`, which is 0 while sign-ups are closed), or the kill switch pauses sign-ups for the
 * day (packages/core/limits). Their account is on the waitlist (`madison_signups`), and a later sign-in with room makes
 * their workspace. The text gives no date: while sign-ups are closed, no day has room.
 * Other installs have no such page.
 */
export default function WaitlistPage() {
  if (!isCloudAuth()) notFound();
  const googleOnly = cloudSignIn() === 'google';
  return (
    <SignInFrame page="waitlist">
      <h1 className="text-2xl font-medium tracking-tight text-foreground">You are on the waitlist</h1>
      <p className="mt-3 text-base text-muted-foreground">Madison makes a set number of new workspaces, and there are none free now.</p>
      <p className="mt-3 text-base text-muted-foreground">
        {googleOnly ? 'Your Google account is on the list. ' : null}Log in again later to make your workspace. If a workspace owner invited
        you, open the link of the invite, and you can join at once.
      </p>
      <a
        href="/"
        className="mt-8 inline-flex h-11 w-full items-center justify-center rounded-md border border-input bg-card px-4 text-base font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        Back to login
      </a>
    </SignInFrame>
  );
}
