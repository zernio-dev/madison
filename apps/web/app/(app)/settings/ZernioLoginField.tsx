'use client';

import { NoticeBar } from '@/components/shell/NoticeBar';
import { useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

import {
  type CloudKeys,
  type CloudZernioLogin,
  ZERNIO_CONNECT_RESULTS,
  type ZernioConnectFrom,
  type ZernioConnectResult,
} from '@madison/core/madison/setup/cloud-keys-contract';

import { ZernioLogo } from '@/components/shell/ZernioLogo';
import { Button } from '@/components/ui/button';
import { Callout, type CalloutTone } from '@/components/ui/callout';
import { SavedMark } from '@/components/ui/saved-mark';
import { WaitStatus } from '@/components/ui/wait-status';
import { useWait } from '@/hooks/use-wait';

import { useStopsRules } from '../rules/StopAutomatic';
import { CloudKeyField } from './CloudKeyField';
import { disconnectZernio, startZernioConnect } from './cloud-keys-api';
import { StoryAction } from '../setup/StoryAction';
import { RulesStayOn } from './RulesStayOn';
import { useWorkspacePeople } from './workspace-people';

/** What came of the way to Zernio and back (`?zernio=<result>`). */
const RESULTS: Record<ZernioConnectResult, { tone: CalloutTone; text: string; inSettings?: string }> = {
  stored: { tone: 'success', text: 'Zernio is connected.' },
  kept: { tone: 'info', text: 'Nothing changed: the connection that you have works.' },
  'kept-may-write': {
    tone: 'warning',
    text: 'Nothing changed. You left out the right to change ads or accounts, and the connection that you have may do that.',
    // The set-up has no way to disconnect.
    inSettings: 'To limit Madison to reading, disconnect first.',
  },
  'kept-key': { tone: 'info', text: 'Nothing changed: Madison works with your API key.' },
  'no-ads': {
    tone: 'warning',
    text: 'Nothing changed: Madison got no access to your accounts and ads. Try again, and leave “Ads” and “Accounts and profiles” on.',
  },
  'other-workspace': {
    tone: 'warning',
    text: 'Nothing changed: this Madison works with the ad accounts and rules of another Zernio workspace. Connect again with that one, or contact support to change the workspace.',
  },
  denied: { tone: 'info', text: 'You did not finish at Zernio. Nothing changed.' },
  expired: { tone: 'warning', text: 'That took too long, or it started in another browser. Nothing changed. Try again.' },
  failed: { tone: 'danger', text: 'Zernio did not answer as it should. Try again in a minute.' },
  'not-owner': { tone: 'warning', text: 'Only an owner of the workspace can connect Zernio.' },
  'other-account': {
    tone: 'warning',
    text: 'Zernio is not connected: you used another Zernio account than the one that you logged in with.',
  },
  renewed: { tone: 'success', text: 'Zernio is connected.' },
  'still-read-only': {
    tone: 'warning',
    text: 'Madison still cannot change your ads. Press “Allow changes”, and turn on the right to spend your ad budget on Zernio’s page.',
  },
};

const isResult = (value: string | null): value is ZernioConnectResult => ZERNIO_CONNECT_RESULTS.some((one) => one === value);

/** What came of a connect, in the address of this page. */
function useResult(): ZernioConnectResult | null {
  const result = useSearchParams()?.get('zernio') ?? null;
  return isResult(result) ? result : null;
}

/** Says once what came of a connect; closing it takes the word out of the address, so a reload does not say it again. */
export function ZernioConnectNotice({ inSetup = false }: { inSetup?: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const result = useResult();
  // The set-up shows the connected workspace itself: only what did not work has a sentence there.
  if (!result || (inSetup && (result === 'stored' || result === 'renewed'))) return null;
  const close = () => {
    const rest = new URLSearchParams(params?.toString());
    rest.delete('zernio');
    router.replace(rest.size > 0 ? `${pathname}?${rest}` : (pathname ?? '/'), { scroll: false });
  };
  const { tone, text, inSettings } = RESULTS[result];
  const action = (
    <Button type="button" size="sm" variant={inSetup ? 'ghost' : 'outline'} onClick={close}>
      Close
    </Button>
  );
  // The set-up has a step around it; over the open app it is a bar.
  if (!inSetup) return <NoticeBar tone={tone} title={inSettings ? `${text} ${inSettings}` : text} action={action} />;
  return (
    <Callout tone={tone} action={action}>
      {text}
    </Callout>
  );
}

const STATE_TEXT: Record<Exclude<CloudZernioLogin['state'], 'connected'>, string> = {
  none: 'Madison reads your Google Ads and Meta ads through Zernio. On the next page, log in or make a Zernio account, and leave “Ads” and “Accounts and profiles” on.',
  reconnect: 'The connection has ended. Chats and checks cannot read your ads until you connect again.',
  unavailable: 'Madison cannot use the connection right now. It tries again by itself. If this stays for an hour, connect again.',
};

/** The same for a member, who has no button: the state, and who acts. */
const MEMBER_TEXT: typeof STATE_TEXT = {
  none: 'Not connected.',
  reconnect: 'The connection has ended. Chats and checks cannot read your ads until an owner connects again.',
  unavailable: 'Madison cannot use the connection right now. It tries again by itself. If this stays for an hour, tell an owner.',
};

/** The way to Zernio's page, from a button: busy until the browser leaves. */
function useConnectZernio(from: ZernioConnectFrom) {
  const wait = useWait();
  const connect = () =>
    wait.run(async () => {
      const { url } = await startZernioConnect(from);
      window.location.assign(url);
      // The page is on its way out: the button stays busy, until the person comes back to it with the browser's Back button.
      await new Promise((back) => window.addEventListener('pageshow', back, { once: true }));
    }, 'Madison could not open Zernio. Try again.');
  return { ...wait, connect };
}

/** What the right to change ads is for, where a person is asked for it. */
export const CHANGES_WAIT =
  'Madison makes its alerts in Zernio. It changes your ads only when you approve, or by a rule that you set to automatic.';

/** The way to Zernio's page for a login that may only read. In a step of the set-up it is the main button (StoryAction). */
export function AllowChanges({ from, size, disabled = false }: { from: ZernioConnectFrom; size: 'sm' | 'lg'; disabled?: boolean }) {
  const { waiting, problem, connect } = useConnectZernio(from);
  return (
    <>
      {problem ? <Callout tone="danger">{problem}</Callout> : null}
      <StoryAction>
        <Button type="button" size={size} loading={waiting} disabled={disabled} onClick={() => void connect()}>
          Allow changes
        </Button>
      </StoryAction>
    </>
  );
}

/**
 * Over the ad accounts of the set-up: the Zernio workspace that they are of, which the person picked on Zernio's page, and the two ways
 * back there. `mayPick`: to pick another workspace, until an ad account is chosen, because then Madison works in that workspace.
 * "Allow changes": the login may only read, and the rules of a later step need more. `busy`: an ad account is being saved.
 */
export function ZernioWorkspaceRow({
  login: { workspaceName, mayWrite },
  mayPick,
  busy,
}: {
  login: CloudZernioLogin;
  mayPick: boolean;
  busy: boolean;
}) {
  const { waiting, problem, connect } = useConnectZernio('setup');
  const [pressed, setPressed] = useState<'pick' | 'allow'>('pick');
  if (!mayPick && mayWrite) return null;
  const way = (which: typeof pressed) => ({
    type: 'button' as const,
    size: 'sm' as const,
    variant: 'outline' as const,
    loading: waiting && pressed === which,
    disabled: busy || waiting,
    onClick: () => (setPressed(which), void connect()),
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
        {mayWrite ? null : <Button {...way('allow')}>Allow changes</Button>}
      </div>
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
        Madison uses {name}&apos;s Zernio login. Connect yours, or checks stop when they remove Madison at Zernio.
      </span>
      <Button type="button" size="sm" variant="outline" loading={waiting} onClick={() => void connect()}>
        Connect my Zernio
      </Button>
      {problem ? <span className="block text-danger">{problem}</span> : null}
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
  // The notice over the step says why it is not connected: one sentence is enough.
  const told = useResult() !== null && login.state === 'none';
  const { canChange } = keys;
  const stateText =
    login.state === 'connected'
      ? null
      : canChange
        ? STATE_TEXT[login.state]
        : login.state === 'none' && hasKey
          ? keys.keys.zernio.state === 'unreadable'
            ? 'Madison cannot open the saved API key. An owner must save it again.'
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
        {login.state !== 'connected' && !told ? (
          <p className={login.state === 'reconnect' ? 'text-sm text-danger' : 'text-sm text-muted-foreground'}>{stateText}</p>
        ) : null}
        {connected && !login.mayWrite ? (
          <p className="text-sm text-muted-foreground">
            Madison can read your ads, and cannot change them.
            {canChange
              ? ' To let it change them after you approve, press “Allow changes” and turn on the right to spend your ad budget on Zernio’s page.'
              : null}
          </p>
        ) : null}
        {orphan ? (
          <Callout tone="warning">
            The person who connected Zernio is no owner of this workspace any more.{' '}
            {canChange ? 'Connect yours' : 'An owner must connect theirs'}, or checks stop when that person removes Madison at Zernio.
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
            <Button type="button" size="sm" variant={connected ? 'outline' : 'default'} loading={busy} onClick={() => void connect()}>
              {login.state === 'none' ? 'Connect Zernio' : connected && !login.mayWrite ? 'Allow changes' : 'Connect again'}
            </Button>
            {login.state === 'none' ? null : (
              <Button
                type="button"
                size="sm"
                variant="ghost-danger"
                disabled={busy}
                onClick={() => (setNote(null), setAsksDisconnect(true))}
              >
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
