import { headers } from 'next/headers';
import Link from 'next/link';
import { redirect } from 'next/navigation';

import { getDb } from '@madison/core/db/client';
import { countGoogleOnly } from '@madison/core/madison/cloud/zernio-join';
import { INVITE_TOKEN_PATTERN } from '@madison/core/madison/members/members';

import { CloudSignIn, type SignInWith } from '@/components/shell/CloudSignIn';
import { LocalSignIn } from '@/components/shell/LocalSignIn';
import { SignInButton } from '@/components/shell/SignInButton';
import { SignInFrame } from '@/components/shell/SignInFrame';
import { Callout } from '@/components/ui/callout';
import { ContactSupport } from '@/components/ui/wait-status';
import { offersZernioLogin, personOfRequest, workspaceOfRequest } from '@/libs/auth';
import { type CloudSignIn as CloudSignInMode, isCloudAuth, isLocalAuth, readAuthConfig } from '@/libs/auth/config';
import { isLoopbackHost, localAddress } from '@/libs/auth/local-request';
import { PAGE_ADDRESS } from '@/libs/auth/page-address';
import { joinAddress, loginAddress, returnAddress } from '@/libs/addresses';
import { ZERNIO_PRIVACY, ZERNIO_TERMS } from '@/libs/site-links';
import {
  asksGoogleOnce,
  asksSupport,
  cloudSignInErrorMessage,
  INVITE_NOT_VALID,
  SIGNED_OUT,
  signInErrorMessage,
  JOIN_AGAIN,
  STATE_MISMATCH,
  WAITLISTED,
} from '@/libs/auth/sign-in-errors';

/** The ways in of a hosted Madison, in the order of the page (`MADISON_SIGN_IN`). */
const WAYS_IN: Record<CloudSignInMode, readonly [SignInWith, ...SignInWith[]]> = {
  google: ['google'],
  both: ['zernio', 'google'],
  zernio: ['zernio'],
};

/** Whether somebody still has a Google login and no Zernio login. A page that cannot read it leaves the line out. */
const googleIsOpen = () =>
  Promise.resolve()
    .then(() => countGoogleOnly(getDb()))
    .then((count) => count > 0)
    .catch(() => false);

/** What a signed-out visitor sees: who Madison is, one way in, and why a sign-in failed when it did. */
export default async function LandingPage({
  searchParams,
}: {
  searchParams: Promise<Partial<Record<'error' | 'invite' | 'start' | 'next' | 'connect', string | string[]>>>;
}) {
  const query = await searchParams;
  // On the way back from an ad platform (`?connect=`), the query is of the page of the app, as the gate has it (proxy.ts): its `error` is no
  // failed login.
  const { error, invite: inviteParam, start, next: nextParam } = query.connect === undefined ? query : {};
  // The page that the person asked for, with no session: every login below goes on there. At `/` itself the gate gives its address.
  const next = returnAddress(nextParam ?? (await headers()).get(PAGE_ADDRESS));
  const code = Array.isArray(error) ? error[0] : error;
  // Read at each request: `searchParams` makes this page dynamic.
  const cloud = isCloudAuth();
  // Both set is an error of the settings: `readAuthConfig` below says so.
  const local = !cloud && isLocalAuth();
  // A local sign-in answers this computer only (`localRefusal`): at another address the page says where to go, and offers nothing.
  const elsewhere = local && !isLoopbackHost((await headers()).get('host')) ? localAddress() : null;
  // A hosted Madison's waitlist has a page of its own.
  if (cloud && code === WAITLISTED) redirect('/waitlist');
  const config = cloud ? readAuthConfig() : null;
  const hosted = config?.mode === 'cloud' ? config : null;
  const waysIn = WAYS_IN[hosted?.signIn ?? 'google'];
  const withZernio = waysIn.includes('zernio');
  // An invite link (`/?invite=<token>`, Settings › Members): the sign-in carries it to the server, which checks it.
  // After a refusal that another account cannot change (a link that does not work) the page drops it: the next try is an
  // ordinary sign-in.
  const invite =
    cloud && code !== INVITE_NOT_VALID && typeof inviteParam === 'string' && INVITE_TOKEN_PATTERN.test(inviteParam) ? inviteParam : null;
  const message = cloud ? cloudSignInErrorMessage(code, { zernio: withZernio, invited: invite !== null }) : signInErrorMessage(code);
  // Back from Zernio with the address of a user who is there already: one sign-in with Google joins them (libs/auth/cloud-auth.ts).
  const join = withZernio && asksGoogleOnce(code);
  const googleBefore = !join && hosted?.signIn === 'zernio' && (await googleIsOpen());
  // `?start=<provider>` (the landing's button): the sign-in starts by itself once Turnstile passes, with the same checks as the button.
  // Not for a provider that is off, not after a refusal (`error`), and not with an invite: the person then reads the page, and presses the button. A member signed in to
  // their workspace opens the app, also from an older link that names the other provider, unless they bring an invite, which only a sign-in
  // takes; a session with no workspace signs in.
  const starts = cloud && !code && !invite ? waysIn.find((one) => one === start) : undefined;
  const asksToStart = cloud && !code && WAYS_IN.both.some((one) => one === start);
  // The same for one who comes with the page that they asked for (`next`): Back at Zernio leads here after the login is done. Not with an
  // `error`: the person reads it first, and a page that sent an old session here with one (join/page.tsx) would else get it back.
  // Only the address that a login came back to, opened again after it, goes on too. It says nothing about the session, and no page sends one
  // here with it. With an invite the person reads the page.
  const openedAgain = cloud && code === STATE_MISMATCH && inviteParam === undefined;
  // The page of a join with Google, opened again after that login: the join is done, and the person goes where the login leads.
  if (cloud && code === JOIN_AGAIN && (await personOfRequest().catch(() => null)) !== null) redirect(joinAddress({ invite, next }));
  const goesOn = asksToStart || openedAgain || (cloud && !code && nextParam !== undefined);
  if (goesOn && !invite && (await workspaceOfRequest().catch(() => null)) !== null) redirect(next ?? '/');
  return (
    <SignInFrame page="sign-in">
      <h1 className="text-2xl font-medium tracking-tight text-foreground">Log in to Madison</h1>
      {local ? null : <p className="mt-2 text-base text-muted-foreground">Zernio’s growth and ads agent.</p>}
      {invite ? (
        <Callout tone="info" className="mt-6 text-left">
          You are invited to a workspace.{' '}
          {withZernio
            ? 'Log in with the account of the address the invite was sent to.'
            : 'Log in with the Google account of the address the invite was sent to.'}
          {/* After a refusal, a way out: a person who wants a workspace of their own signs in without it. */}
          {message ? (
            <>
              {' '}
              <Link href={loginAddress({ next })} className="underline underline-offset-2 hover:text-foreground">
                Log in without the invite
              </Link>
              .
            </>
          ) : null}
        </Callout>
      ) : null}
      {message && !local ? (
        <Callout tone={code === SIGNED_OUT ? 'info' : 'danger'} className="mt-6 text-left">
          {message}
          {withZernio && asksSupport(code) ? (
            <div className="pt-2">
              <ContactSupport />
            </div>
          ) : null}
        </Callout>
      ) : null}
      {/* The local form sizes its own submit button: it also holds the show/hide toggle, which must keep its size. */}
      <div className={local ? 'mt-8' : 'mt-8 [&_button]:h-11 [&_button]:text-base [&>button]:w-full'}>
        {elsewhere ? (
          <p className="text-base text-foreground">
            Madison answers only on the computer that it runs on:{' '}
            <a href={elsewhere} className="underline underline-offset-2 hover:text-muted-foreground">
              {elsewhere}
            </a>
          </p>
        ) : local ? (
          <LocalSignIn login={offersZernioLogin()} reason={code ?? null} next={next} />
        ) : cloud ? (
          <CloudSignIn
            providers={join ? ['google'] : waysIn}
            siteKey={hosted?.turnstileSiteKey ?? ''}
            invite={invite}
            next={next}
            autoStart={starts ?? null}
            join={join}
            googleBefore={googleBefore}
          />
        ) : (
          <SignInButton next={next} />
        )}
      </div>
      {join ? (
        <p className="mt-4 text-sm">
          <Link href={loginAddress({ invite, next })} className="underline underline-offset-2 hover:text-muted-foreground">
            Back to the login with Zernio
          </Link>
        </p>
      ) : null}
      {local ? null : (
        <p className="mt-4 text-sm text-muted-foreground">
          {cloud ? (
            <>
              By logging in you accept Zernio&apos;s{' '}
              <a href={ZERNIO_TERMS} className="underline hover:text-foreground">
                Terms of Service
              </a>{' '}
              and{' '}
              <a href={ZERNIO_PRIVACY} className="underline hover:text-foreground">
                Privacy Policy
              </a>
              .
            </>
          ) : (
            'Only people on this Madison’s list can log in.'
          )}
        </p>
      )}
    </SignInFrame>
  );
}
