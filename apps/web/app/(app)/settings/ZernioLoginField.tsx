'use client';

import { NoticeBar } from '@/components/shell/NoticeBar';
import { type ReactNode, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

import {
  type CloudKeys,
  type CloudZernioLogin,
  OWNER_VIEWS_ONLY,
  TO_ALLOW,
  ZERNIO_CONNECT_RESULTS,
  type ZernioConnectFrom,
  type ZernioConnectResult,
  type ZernioConnectWish,
  ZERNIO_FOR_ALERTS,
  ZERNIO_KEEPS_ALL,
} from '@madison/core/madison/setup/cloud-keys-contract';

import { ZernioLogo } from '@/components/shell/ZernioLogo';
import { Button } from '@/components/ui/button';
import { Callout, type CalloutTone } from '@/components/ui/callout';
import { AlertTriangle, ErrorCircle, Info } from '@/components/ui/icons';
import { SavedMark } from '@/components/ui/saved-mark';
import { WaitStatus } from '@/components/ui/wait-status';
import { ErrorMark } from '@/components/ui/marks';
import { useWait } from '@/hooks/use-wait';

import { useStopsRules } from '../rules/StopAutomatic';
import { CloudKeyField } from './CloudKeyField';
import { disconnectZernio, startZernioConnect } from './cloud-keys-api';
import { StoryAction } from '../setup/StoryAction';
import { RulesStayOn } from './RulesStayOn';
import { useWorkspacePeople } from './workspace-people';

/** What Madison can do with a login that may only read. */
export const VIEWS_ONLY = 'Madison can see your ads, but can’t create alerts or change anything.';
/** The same, for a person who was at Zernio to allow changes and came back without that. */
export const STILL_VIEWS = 'Nothing changed. Madison can still only view your ads.';

/** When Madison changes ads, for a person who is asked to allow it. */
export const ONLY_WHEN = 'Madison changes your ads only when you approve it, or by a rule that you set to automatic.';

/** What came of the way to Zernio and back (`?zernio=<result>`). `inApp`: what a person can do outside the set-up. */
const RESULTS: Record<ZernioConnectResult, { tone: CalloutTone; text: string; inApp?: string }> = {
  stored: { tone: 'success', text: 'Zernio is connected.' },
  kept: { tone: 'info', text: 'Nothing changed: the connection that you have works.' },
  'kept-may-write': {
    tone: 'warning',
    text: 'Nothing changed: Madison can still view and change your ads.',
    // The set-up has no such button.
    inApp: 'For less, press “Change to view only” in Settings.',
  },
  'kept-read-only': { tone: 'info', text: OWNER_VIEWS_ONLY },
  'kept-key': { tone: 'info', text: 'Nothing changed: Madison works with your API key.' },
  'no-ads': {
    tone: 'warning',
    text: `Nothing changed: Madison got no access to your accounts and ads. Try again, and ${ZERNIO_KEEPS_ALL}.`,
  },
  'other-workspace': {
    tone: 'warning',
    text: 'Nothing changed: this Madison works with the ad accounts and rules of another Zernio workspace. Connect again with that one, or contact support to change the workspace.',
  },
  denied: { tone: 'info', text: 'You did not finish at Zernio. Nothing changed. Connect again when you are ready.' },
  expired: { tone: 'warning', text: 'That took too long, or it started in another browser. Nothing changed. Try again.' },
  failed: { tone: 'danger', text: 'Zernio did not answer as it should. Try again in a minute.' },
  'not-saved': {
    tone: 'danger',
    text: 'Zernio gave the access, but Madison could not save it. This is on our side. Try again in a minute.',
  },
  'not-owner': { tone: 'warning', text: 'Only the owner of the workspace can connect Zernio. Ask the owner.' },
  'other-account': {
    tone: 'warning',
    text: 'Zernio is not connected: you used another Zernio account than the one that you logged in with. Connect again with that account.',
  },
  renewed: { tone: 'success', text: 'Zernio is connected.' },
  'still-read-only': {
    tone: 'warning',
    text: `${STILL_VIEWS} ${TO_ALLOW}`,
  },
  'now-may-write': {
    tone: 'success',
    text: 'Madison can now create alerts, and change your ads when you approve it or by a rule that you set to automatic.',
  },
  // Not a success: the person can have asked for this, or left something out at Zernio.
  'now-read-only': { tone: 'info', text: 'Madison can now only view your ads.' },
};

const isResult = (value: string | null): value is ZernioConnectResult => ZERNIO_CONNECT_RESULTS.some((one) => one === value);

/** What came of a connect, in the address of this page. */
export function useResult(): ZernioConnectResult | null {
  const result = useSearchParams()?.get('zernio') ?? null;
  return isResult(result) ? result : null;
}

/** Takes the word out of the address, so a reload does not say it again. */
export function useCloseResult(): () => void {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  return () => {
    const rest = new URLSearchParams(params?.toString());
    rest.delete('zernio');
    router.replace(rest.size > 0 ? `${pathname}?${rest}` : (pathname ?? '/'), { scroll: false });
  };
}

/** What the set-up shows by itself: the connected workspace, and what a login that may only read cannot do. */
const SHOWN_IN_SETUP: readonly ZernioConnectResult[] = ['stored', 'renewed', 'still-read-only', 'now-may-write', 'now-read-only'];

/**
 * Says once what came of a connect, over the app (AccessBar) or in the set-up. `ended`: the Zernio login of the workspace has ended, and it
 * still does after this. `from`: where the buttons bring the person back to.
 */
export function ZernioConnectNotice({
  inSetup = false,
  ended = false,
  from = 'settings',
}: {
  inSetup?: boolean;
  ended?: boolean;
  from?: ZernioConnectFrom;
}) {
  const close = useCloseResult();
  const result = useResult();
  if (!result || (inSetup && SHOWN_IN_SETUP.includes(result))) return null;
  const { tone, text, inApp } = RESULTS[result];
  const action = (
    <Button type="button" size="sm" variant={inSetup ? 'ghost' : 'outline'} onClick={close}>
      Close
    </Button>
  );
  // The set-up has a step around it; over the open app it is a bar.
  if (!inSetup && result === 'kept-read-only') return <ReadOnlyKept ended={ended} from={from} text={text} close={action} />;
  if (!inSetup) return <NoticeBar tone={tone} title={inApp ? `${text} ${inApp}` : text} action={action} />;
  return (
    <Callout
      icon={tone === 'info' ? Info : tone === 'warning' ? AlertTriangle : ErrorCircle}
      role={tone === 'info' ? 'status' : 'alert'}
      className="look-v2:text-foreground"
      action={action}
    >
      {text}
    </Callout>
  );
}

/**
 * The person came back with a login that may write, and an owner chose "View only". Madison did not take it: the right never rises by itself.
 * With an ended login both ways on are here: one press, and the workspace works again.
 */
function ReadOnlyKept({ ended, from, text, close }: { ended: boolean; from: ZernioConnectFrom; text: string; close: ReactNode }) {
  const { waiting, problem, connect } = useConnectZernio(from);
  const [pressed, setPressed] = useState<ZernioConnectWish>('connect');
  const way = (wish: ZernioConnectWish) => ({
    type: 'button' as const,
    size: 'sm' as const,
    loading: waiting && pressed === wish,
    disabled: waiting,
    onClick: () => (setPressed(wish), void connect(wish)),
  });
  return (
    <NoticeBar
      tone={ended ? 'warning' : 'info'}
      title={ended ? 'Zernio is not connected yet. You allowed more in Zernio than the “View only” that the owner chose here.' : text}
      action={
        <>
          {ended ? <Button {...way('connect')}>Connect again</Button> : null}
          <Button {...way('allow')} variant="outline">
            Allow changes
          </Button>
          {close}
        </>
      }
    >
      {problem ? <span role="alert">{problem}</span> : ended ? 'Connect again to keep “View only”, or allow changes.' : null}
    </NoticeBar>
  );
}

/** For an owner who connects Zernio: what the alerts need there, and what it is for. */
export const NOT_CONNECTED = `${ZERNIO_FOR_ALERTS} ${ONLY_WHEN}`;

const STATE_TEXT: Record<Exclude<CloudZernioLogin['state'], 'connected'>, string> = {
  none: NOT_CONNECTED,
  reconnect: 'The connection has ended. Chats and checks cannot read your ads until you connect again.',
  unavailable: 'Madison cannot use the connection right now. It tries again by itself. If this stays for an hour, connect again.',
};

/** Zernio refuses a login that is stored here. */
export const NOT_TAKEN = 'Zernio does not accept this connection now, so Madison cannot read your ads.';

/** The same for a member, who has no button: the state, and who acts. */
const MEMBER_TEXT: typeof STATE_TEXT = {
  none: 'Not connected.',
  reconnect: 'The connection has ended. Chats and checks cannot read your ads until the owner connects again.',
  unavailable: 'Madison cannot use the connection right now. It tries again by itself. If this stays for an hour, tell the owner.',
};

/** The way to Zernio's page, from a button: busy until the browser leaves. */
export function useConnectZernio(from: ZernioConnectFrom) {
  const wait = useWait();
  const connect = (wish: ZernioConnectWish = 'connect') =>
    wait.run(async () => {
      const { url } = await startZernioConnect(from, wish);
      window.location.assign(url);
      // The page is on its way out: the button stays busy, until the person comes back to it with the browser's Back button.
      await new Promise((back) => window.addEventListener('pageshow', back, { once: true }));
    }, 'Madison could not open Zernio. Try again.');
  return { ...wait, connect };
}

/** The same as a small button, with its problem beside it. */
export function ToZernio({
  from,
  wish,
  variant,
  children,
}: {
  from: ZernioConnectFrom;
  wish: ZernioConnectWish;
  variant?: 'outline';
  children: string;
}) {
  const { waiting, problem, connect } = useConnectZernio(from);
  return (
    <>
      {problem ? (
        <span role="alert" className="text-sm">
          {problem}
        </span>
      ) : null}
      <Button type="button" size="sm" variant={variant} loading={waiting} onClick={() => void connect(wish)}>
        {children}
      </Button>
    </>
  );
}

/** Where a person is asked to allow changes: what does not work now, what to choose at Zernio, and when Madison changes ads after that. */
export const CHANGES_WAIT = `${VIEWS_ONLY} ${TO_ALLOW} ${ONLY_WHEN}`;

/** The way to Zernio's page for a login that may only read. In a step of the set-up it is the main button (StoryAction). */
export function AllowChanges({ from, size, disabled = false }: { from: ZernioConnectFrom; size: 'sm' | 'lg'; disabled?: boolean }) {
  const { waiting, problem, connect } = useConnectZernio(from);
  return (
    <>
      {problem ? <Callout tone="danger">{problem}</Callout> : null}
      <StoryAction>
        <Button type="button" size={size} loading={waiting} disabled={disabled} onClick={() => void connect('allow')}>
          Allow changes
        </Button>
      </StoryAction>
    </>
  );
}

/**
 * Over the ad accounts of the set-up: the Zernio workspace that they are of, which the person picked on Zernio's page, and the two ways
 * back there. `mayPick`: to pick another workspace, until an ad account is chosen, because then Madison works in that workspace.
 * "Allow changes": the login may only read, and Madison's alerts need more. It is the main button until an ad account is chosen: then the
 * step has its own. `busy`: an ad account is being saved.
 */
export function ZernioWorkspaceRow({
  login: { workspaceName, mayWrite },
  mayPick,
  isEmpty,
  busy,
}: {
  login: CloudZernioLogin;
  mayPick: boolean;
  /** Zernio said that this workspace has no login of an ad platform. */
  isEmpty: boolean;
  busy: boolean;
}) {
  const { waiting, problem, connect } = useConnectZernio('setup');
  const [pressed, setPressed] = useState<'pick' | 'allow'>('pick');
  const still = useResult() === 'still-read-only';
  if (!mayPick && mayWrite) return null;
  const way = (which: typeof pressed) => ({
    type: 'button' as const,
    size: 'sm' as const,
    variant: 'outline' as const,
    loading: waiting && pressed === which,
    disabled: busy || waiting,
    onClick: () => (setPressed(which), void connect(which === 'allow' ? 'allow' : 'connect')),
  });
  return (
    <div className="space-y-2" role="group" aria-label="Zernio workspace">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <ZernioLogo className="h-3 w-auto shrink-0" />
        {workspaceName ? <p className="min-w-0 truncate text-sm font-medium text-foreground">{workspaceName}</p> : null}
        {mayPick ? (
          <Button {...way('pick')} aria-label="Change the Zernio workspace">
            Change
          </Button>
        ) : null}
        {mayWrite ? null : (
          <Button {...way('allow')} variant={mayPick ? 'default' : 'outline'}>
            Allow changes
          </Button>
        )}
      </div>
      {isEmpty ? (
        <p className="text-sm text-muted-foreground">
          {workspaceName ?? 'This workspace'} has no ad account in Zernio yet. Connect one below, or change the workspace.
        </p>
      ) : null}
      {mayWrite ? null : <p className="text-sm text-foreground">{still ? `${STILL_VIEWS} ${TO_ALLOW}` : CHANGES_WAIT}</p>}
      {problem ? <Callout tone="danger">{problem}</Callout> : null}
    </div>
  );
}

/** For the dialog that removes the owner whose login the workspace uses: what comes of it, and the way to connect one's own first. */
export function OwnersLoginGoes({ name }: { name: string }) {
  const { waiting, problem, connect } = useConnectZernio('settings');
  return (
    <span className="mt-3 block space-y-2 text-foreground">
      <span className="block">
        Madison uses {name}&apos;s Zernio connection. Connect yours, or checks stop when they remove Madison at Zernio. {ZERNIO_FOR_ALERTS}
      </span>
      <Button type="button" size="sm" variant="outline" loading={waiting} onClick={() => void connect()}>
        Connect my Zernio
      </Button>
      {problem ? (
        <span role="alert" className="block text-foreground">
          <ErrorMark />
          {problem}
        </span>
      ) : null}
    </span>
  );
}

/** The Zernio login of a hosted workspace and what an owner does with it: connect at Zernio, and disconnect after a question. */
export function useZernioConnection({
  keys,
  login,
  from,
  onChange,
}: {
  keys: CloudKeys;
  login: CloudZernioLogin;
  from: ZernioConnectFrom;
  onChange: (keys: CloudKeys) => void;
}) {
  const { waiting: busy, problem, run, connect } = useConnectZernio(from);
  const { data: people } = useWorkspacePeople();
  const [asksDisconnect, setAsksDisconnect] = useState(false);
  const stopsRules = useStopsRules();
  const [note, setNote] = useState<string | null>(null);
  const hasKey = keys.keys.zernio.state !== 'none';
  // The login of a person who is no owner here any more: it works, until they take Madison away at Zernio.
  const orphan =
    login.state === 'connected' &&
    login.connectedBy !== null &&
    people?.members !== undefined &&
    !people.members.some((one) => one.userId === login.connectedBy && one.role === 'owner');

  const disconnect = () =>
    run(async () => {
      const { ended, keys: next } = await disconnectZernio();
      setAsksDisconnect(false);
      const notes = [
        ended ? null : 'Zernio did not confirm that Madison’s access ended: take it away in your Zernio settings too.',
        hasKey && next.keys.zernio.state === 'none'
          ? 'Your API key is removed too: Madison could not see that it is of the same Zernio workspace.'
          : null,
      ].filter((one) => one !== null);
      setNote(notes.length ? `Zernio is disconnected here. ${notes.join(' ')}` : null);
      onChange(next);
    }, 'Zernio is not disconnected. Try again.');

  return { busy, problem, connect, disconnect, asksDisconnect, setAsksDisconnect, note, setNote, orphan, hasKey, stopsRules };
}

/**
 * The Zernio login of a hosted workspace in its set-up (Settings has ZernioRow): connect, connect again, give the right to change ads, disconnect. An owner acts; a member
 * sees the state. A workspace without a login can still use an API key, which the login takes the place of.
 */
export function ZernioLoginField({
  keys,
  login,
  refused,
  onChange,
}: {
  keys: CloudKeys;
  login: CloudZernioLogin;
  /** Zernio does not accept the login now: it has no check mark then. */
  refused: boolean;
  onChange: (keys: CloudKeys) => void;
}) {
  const { busy, problem, connect, disconnect, asksDisconnect, setAsksDisconnect, note, setNote, orphan, hasKey, stopsRules } =
    useZernioConnection({ keys, login, from: 'setup', onChange });
  const connected = login.state === 'connected';
  const { canChange } = keys;
  const allows = connected && !login.mayWrite && !refused && !orphan;
  const stateText =
    login.state === 'connected'
      ? null
      : canChange
        ? `${STATE_TEXT[login.state]}${login.state === 'reconnect' && !login.readOnlyChosen ? ` ${ZERNIO_FOR_ALERTS}` : ''}`
        : login.state === 'none' && hasKey
          ? keys.keys.zernio.state === 'unreadable'
            ? 'Madison cannot open the saved API key. The owner must save it again.'
            : 'Connected with an API key.'
          : MEMBER_TEXT[login.state];

  return (
    <>
      <div id="zernio-login" className="scroll-mt-4 space-y-2 px-4 py-3" role="group" aria-label="Zernio connection">
        {connected ? (
          <div className="flex items-center gap-1">
            <p className="text-sm font-medium text-foreground">
              {`Connected to Zernio${login.workspaceName ? `: ${login.workspaceName}` : ''}`}
            </p>
            {refused ? null : <SavedMark />}
          </div>
        ) : (
          <p className="text-sm font-medium text-foreground">Zernio</p>
        )}
        {login.state !== 'connected' ? (
          <p className={login.state === 'reconnect' ? 'text-sm text-foreground' : 'text-sm text-muted-foreground'}>{stateText}</p>
        ) : null}
        {connected && (refused || !login.mayWrite) ? (
          <p className="text-sm text-muted-foreground">
            {refused ? NOT_TAKEN : VIEWS_ONLY}
            {canChange && !login.mayWrite ? ` ${TO_ALLOW} ${ONLY_WHEN}` : null}
          </p>
        ) : null}
        {orphan ? (
          <Callout tone="warning">
            The person who connected Zernio is no owner of this workspace any more.{' '}
            {canChange ? 'Connect yours' : 'The owner must connect theirs'}, or checks stop when that person removes Madison at Zernio.
            {canChange && login.mayWrite ? ` ${ZERNIO_FOR_ALERTS}` : null}
          </Callout>
        ) : null}
        {login.state === 'none' && hasKey && canChange ? (
          <p className="text-sm text-muted-foreground">Madison works with your API key now. When you connect, it uses the connection.</p>
        ) : null}
        {note ? <Callout tone="warning">{note}</Callout> : null}
        {problem ? <Callout tone="danger">{problem}</Callout> : null}
        {busy ? <WaitStatus /> : null}
        {!canChange ? null : asksDisconnect ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm text-foreground">
              {hasKey
                ? 'Disconnect Zernio? Madison then works with your API key, if it is of the same Zernio workspace.'
                : 'Disconnect Zernio? Chats and checks then stop.'}
            </p>
            <RulesStayOn ended={login.state === 'reconnect'} />
            <Button type="button" size="sm" variant="destructive" loading={busy} disabled={stopsRules} onClick={() => void disconnect()}>
              {busy ? 'Disconnecting…' : 'Disconnect'}
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setAsksDisconnect(false)}>
              Cancel
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant={connected ? 'outline' : 'default'}
              loading={busy}
              onClick={() => void connect(allows ? 'allow' : 'connect')}
            >
              {login.state === 'none' ? 'Connect Zernio' : orphan ? 'Connect yours' : allows ? 'Allow changes' : 'Connect again'}
            </Button>
            {login.state === 'none' ? null : (
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => (setNote(null), setAsksDisconnect(true))}>
                Disconnect
              </Button>
            )}
          </div>
        )}
      </div>
      {!canChange || (connected && !hasKey) ? null : (
        <details className="group" open={hasKey && login.state === 'none'}>
          <summary className="cursor-pointer px-4 py-3 text-sm text-muted-foreground hover:text-foreground">Use an API key instead</summary>
          {login.state === 'none' ? null : (
            <p className="px-4 text-sm text-muted-foreground">Madison uses the key only after you disconnect Zernio.</p>
          )}
          <CloudKeyField name="zernio" keys={keys} refused={refused && !connected} onChange={onChange} />
        </details>
      )}
    </>
  );
}
