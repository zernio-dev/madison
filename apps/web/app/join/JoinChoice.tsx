'use client';

import { useState, useSyncExternalStore } from 'react';

import type { WorkspaceUse } from '@madison/core/madison/members/unused-workspace';
import type { WaitingInvite } from '@madison/core/madison/members/waiting-invites';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { SIGN_OUT_FAILED, signOutHere } from '@/libs/auth/leave';
import { useBackFromZernio } from '@/libs/auth/start-zernio-login';
import { failedRequest } from '@/libs/failed-request';
import { timedFetch } from '@/libs/timed-fetch';

const noChange = () => () => {};
/** Whether the page's own code runs. The server draws the buttons before that, and a click in that moment would be lost. */
const usePageRuns = () =>
  useSyncExternalStore(
    noChange,
    () => true,
    () => false,
  );

type Own = { state: 'empty' | 'suspended' | 'unknown' | 'member' } | { state: 'used'; uses: WorkspaceUse[]; free: boolean };

const USES: Record<WorkspaceUse, string> = {
  key: 'an API key',
  accounts: 'ad accounts',
  brain: 'a brain',
  chat: 'chats',
  rules: 'rules',
  people: 'other people or open invites',
  data: 'other data',
};
const listOf = (uses: readonly WorkspaceUse[]) => new Intl.ListFormat('en', { type: 'conjunction' }).format(uses.map((use) => USES[use]));

/** Sends one choice to the server, and opens the page that it names, or `home` when that is the first page. Throws plain words. */
async function choose(url: string, body: unknown, home: string): Promise<void> {
  const response = await timedFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const answer = response.ok
    ? ((await response
        .clone()
        .json()
        .catch(() => null)) as { to?: string } | null)
    : null;
  if (!answer?.to) throw new Error((await failedRequest(response, { writes: true })).message);
  // A full load: the app must read the new workspace, not a page that the browser kept.
  window.location.assign(answer.to === '/' ? home : answer.to);
}

/**
 * The choice of a person for whom an invite waits (app/join/page.tsx). `own` is the workspace they have already, or null. `link`: the
 * invite whose link they opened, with its token. `next`: the page that they asked for before the login (`returnAddress`).
 */
export function JoinChoice({
  email,
  invites,
  own,
  link = null,
  next = null,
}: {
  email: string;
  invites: WaitingInvite[];
  own: Own | null;
  link?: { id: string; token: string } | null;
  next?: string | null;
}) {
  const home = next ?? '/';
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const runs = usePageRuns();
  // Busy and not only disabled: so the buttons keep their colours until the page runs, and nothing jumps.
  const off = { disabled: busy || !runs, 'aria-busy': !runs || undefined };
  // The choice is made: a person who pressed Back at Zernio goes on in the app.
  useBackFromZernio(() => busy && window.location.assign('/'));

  const send = (url: string, body: unknown) => {
    setBusy(true);
    setProblem(null);
    // It stays busy after a good answer: the browser is on its way to the app.
    choose(url, body, home).catch((error: unknown) => {
      setProblem(error instanceof Error ? error.message : 'Something went wrong. Try again.');
      setBusy(false);
    });
  };
  // An own workspace that nobody used goes with the join. The server looks again whether it is empty (libs/join.ts).
  const join = (invite: WaitingInvite) =>
    send('/api/join', {
      ...(invite.id === link?.id ? { invite: link.token } : { inviteId: invite.id }),
      replaceOwn: own?.state === 'empty',
    });
  const makeOwn = (
    <Button
      type="button"
      variant={invites.length > 0 ? 'outline' : 'default'}
      className="w-full"
      {...off}
      onClick={() => send('/api/join/own', {})}
    >
      Make my own workspace
    </Button>
  );
  const openMine = (
    <Button type="button" variant="outline" className="w-full" {...off} onClick={() => window.location.assign(home)}>
      Open my workspace
    </Button>
  );
  const canJoin = own === null || own.state === 'empty';
  // Without the link, Madison does not know of every open invite (waiting-invites.ts): it does not say that one is gone.
  const nothing = link
    ? {
        title: 'No invite waits for you',
        text: `The invite for ${email} was canceled or used, or it expired. Ask for a new link, or make your own workspace.`,
      }
    : { title: 'Open the link of your invite', text: `The link for ${email} opens your invite. Or make your own workspace.` };

  return (
    <div className="space-y-5 [&_button]:h-11 [&_button]:text-base [&_button[aria-busy=true]]:opacity-100">
      <h1 className="text-2xl font-medium tracking-tight text-foreground">{invites.length > 0 ? 'You are invited' : nothing.title}</h1>
      {problem ? (
        <Callout tone="danger" className="text-left">
          {problem}
        </Callout>
      ) : null}

      {invites.map((invite) => (
        <div key={invite.id} className="space-y-3">
          <p className="text-base text-muted-foreground">
            <Name>{invite.inviterName}</Name>
            {invite.inviterEmail ? ` (${invite.inviterEmail})` : ''} invited {email} to <Name>{invite.workspaceName}</Name>.
          </p>
          {canJoin ? (
            <Button type="button" className="w-full" {...off} onClick={() => join(invite)}>
              <span className="truncate">Join {invite.workspaceName}</span>
            </Button>
          ) : null}
        </div>
      ))}
      {invites.length === 0 ? <p className="text-base text-muted-foreground">{nothing.text}</p> : null}
      {own && !canJoin ? <InTheWay own={own} inviter={invites[0]?.inviterName ?? 'the owner'} /> : null}
      {own ? openMine : makeOwn}

      <Button
        type="button"
        variant="ghost"
        className="w-full"
        {...off}
        onClick={() => {
          setBusy(true);
          setProblem(null);
          signOutHere().then(
            () => window.location.assign('/'),
            () => {
              setProblem(SIGN_OUT_FAILED);
              setBusy(false);
            },
          );
        }}
      >
        Use another account
      </Button>
    </div>
  );
}

const Name = ({ children }: { children: string }) => <span className="font-medium break-words text-foreground">{children}</span>;

/** Why this person cannot join now, and what they can do. */
function InTheWay({ own, inviter }: { own: Own; inviter: string }) {
  const why =
    own.state === 'used'
      ? `Your own workspace has ${listOf(own.uses)} in it, and a person has one workspace in Madison. Nothing was changed. Ask ${inviter} to invite another email address of yours.${own.free ? ' Or delete your own workspace in Settings, then open the invite again.' : ''}`
      : own.state === 'member'
        ? 'You are a member of another workspace, and a person has one workspace in Madison. Nothing was changed. Ask an owner there to remove you, then open the invite again.'
        : own.state === 'suspended'
          ? 'Your own workspace is suspended, so nothing was changed. Write to zernio.com/support.'
          : 'Madison could not check whether your own workspace is empty, so nothing was changed. Try again in a minute.';
  return (
    <Callout tone="info" className="text-left">
      {why}
    </Callout>
  );
}
