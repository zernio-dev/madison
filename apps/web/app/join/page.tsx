import { notFound, redirect } from 'next/navigation';

import { INVITE_TOKEN_PATTERN, inviteIdOf } from '@madison/core/madison/members/members';

import { SignInFrame } from '@/components/shell/SignInFrame';
import { unfinishedDeleteOfRequest } from '@/libs/auth';
import { isCloudAuth } from '@/libs/auth/config';
import { SIGNED_OUT } from '@/libs/auth/sign-in-errors';
import { loginAddress, returnAddress } from '@/libs/addresses';
import { joinOffer } from '@/libs/join';

import { JoinChoice } from './JoinChoice';

export const metadata = { title: 'Join' };

/**
 * Where every sign-in of a hosted Madison lands (CloudSignIn). It opens the app at once (the page of `?next=`, if one was asked for),
 * unless the person has to choose:
 * - An invite waits for them, or they opened its link, and they have no workspace: join it, or make their own. No workspace was made yet.
 * - An invite waits, and nobody ever used the workspace of their own: join, and it goes.
 * - They opened the link of an invite (`?invite=<token>`) and cannot join: what stands in the way, and what they can do.
 */
export default async function JoinPage({
  searchParams,
}: {
  searchParams: Promise<{ invite?: string | string[]; next?: string | string[] }>;
}) {
  if (!isCloudAuth()) notFound();
  const { invite, next: nextParam } = await searchParams;
  const next = returnAddress(nextParam);
  const link = typeof invite === 'string' && INVITE_TOKEN_PATTERN.test(invite) ? { id: inviteIdOf(invite), token: invite } : null;
  const opened = link?.id ?? null;
  const offer = await joinOffer(opened);
  // The link goes with them: for many people it is the only way to their invite.
  const loginAgain = loginAddress({ error: SIGNED_OUT, invite: link?.token, next });
  if (!offer) redirect(loginAgain);
  const { person, invites, own, hasWorkspace, oldLogin } = offer;
  // The login itself sends a new person to the set-up (CloudSignIn), and it is of a workspace of their own: not where one who joins goes.
  const afterChoice = next?.split('?')[0] === '/setup' ? null : next;
  // The delete of their workspace stopped halfway: first they finish it.
  if (!hasWorkspace && (await unfinishedDeleteOfRequest())) redirect('/delete-workspace');
  // The invite of their link is open, and the offer asks for a newer login: it is not dropped for the app.
  if (opened && oldLogin) redirect(loginAgain);
  // Somebody with a workspace chooses only when they can join, or came by the link of this invite.
  if (hasWorkspace && (!own || (own.state !== 'empty' && !opened))) redirect(next ?? '/');
  // An offer asks for a sign-in of the last 24 hours.
  if (!person.recent) redirect(loginAgain);
  return (
    <SignInFrame page="join">
      <JoinChoice
        email={person.email}
        invites={invites}
        link={link}
        next={afterChoice}
        own={own?.state === 'used' ? { state: 'used', uses: own.uses, free: own.free } : own && { state: own.state }}
      />
    </SignInFrame>
  );
}
