'use client';

import { useRef } from 'react';

import type { CloudKeys, CloudZernioLogin } from '@madison/core/madison/setup/cloud-keys-contract';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Plug } from '@/components/ui/icons';
import { WaitStatus } from '@/components/ui/wait-status';
import { PlatformTile } from '@/libs/platform-icons';

import { ConnectionRow } from '../setup/ConnectionRow';
import type { StateText } from '../setup/connection-text';
import { needsFix, usesZernioKey } from './connection-states';
import { useOpenFocus } from './CloudKeyRow';
import { Problem } from './Problem';
import { RulesStayOn } from './RulesStayOn';
import { useZernioConnection } from './ZernioLoginField';

/** What an owner needs to know to do the next step, in place of the help that every member reads. */
function helpFor(login: CloudZernioLogin, { label, help }: StateText, { canChange, byKey }: { canChange: boolean; byKey: boolean }) {
  if (label === 'No answer' && login.state !== 'none')
    return help && `${help} If this stays for an hour, ${canChange ? 'connect again' : 'tell an owner'}.`;
  if (!canChange || byKey) return byKey ? null : help;
  if (login.state === 'none') return 'On Zernio’s page, leave “Ads” and “Accounts and profiles” on.';
  if (login.state === 'connected' && !login.mayWrite && label === 'Can only read')
    return 'Madison cannot change your ads. On Zernio’s page, turn on the right to spend your ad budget.';
  return help;
}

/**
 * The Zernio login of a hosted workspace in Settings: the workspace at Zernio, the state, and the one next step of an owner (connect,
 * connect again, or allow changes). To disconnect, or to use an API key in its place (`onUseKey`), comes second. A member sees the state.
 */
export function ZernioRow({
  keys,
  state,
  login,
  onUseKey,
  onChange,
}: {
  keys: CloudKeys;
  /** What the row says of the connection (cloudZernioText). */
  state: StateText;
  login: CloudZernioLogin;
  /** Opens the field of the API key. Null when the page shows the key already. */
  onUseKey: (() => void) | null;
  onChange: (keys: CloudKeys) => void;
}) {
  const { busy, problem, connect, disconnect, asksDisconnect, setAsksDisconnect, note, setNote, orphan, hasKey, stopsRules } =
    useZernioConnection({ keys, login, from: 'settings', onChange });
  const { canChange } = keys;
  const byKey = usesZernioKey(keys);
  const text = busy && !asksDisconnect ? ({ label: 'Connecting', variant: 'neutral', help: null } as const) : state;
  const connected = login.state === 'connected';
  const connectButton = useRef<HTMLButtonElement>(null);
  const { part: question, button: disconnectButton } = useOpenFocus<HTMLDivElement>(canChange && asksDisconnect, connectButton);
  // What the button does now, and whether it is the next step or only a way that is there.
  const [action, next] = byKey
    ? ['Use your Zernio login', false]
    : login.state === 'none'
      ? ['Connect', true]
      : connected && !login.mayWrite
        ? ['Allow changes', true]
        : orphan
          ? ['Connect yours', true]
          : ['Connect again', !connected || needsFix(state)];

  return (
    <div id="zernio-login" className="scroll-mt-4">
      <ConnectionRow
        icon={<PlatformTile platform="zernio" glyph={Plug} />}
        title="Zernio"
        label="Zernio connection"
        mono
        tight={!canChange || asksDisconnect}
        name={login.workspaceName}
        detail={byKey ? 'API key' : null}
        text={{ ...text, help: helpFor(login, text, { canChange, byKey }) }}
        actions={
          canChange && !asksDisconnect ? (
            <>
              <Button
                ref={connectButton}
                type="button"
                size="sm"
                variant={next ? 'outline' : 'ghost'}
                aria-label={action === 'Connect' ? 'Connect Zernio' : undefined}
                loading={busy}
                onClick={() => (setNote(null), void connect())}
              >
                {action}
              </Button>
              {login.state === 'none' ? null : (
                <Button
                  ref={disconnectButton}
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => (setNote(null), setAsksDisconnect(true))}
                >
                  Disconnect
                </Button>
              )}
              {onUseKey ? (
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onUseKey}>
                  Use an API key instead
                </Button>
              ) : null}
            </>
          ) : null
        }
      >
        {orphan ? (
          <Callout className="look-v2:text-foreground">
            The person who connected Zernio is no owner of this workspace any more.{' '}
            {canChange ? 'Connect yours' : 'An owner must connect theirs'}, or checks stop when that person removes Madison at Zernio.
          </Callout>
        ) : null}
        {note ? <Callout className="look-v2:text-foreground">{note}</Callout> : null}
        {problem ? <Problem>{problem}</Problem> : null}
        {canChange && asksDisconnect ? (
          <div
            ref={question}
            tabIndex={-1}
            role="group"
            aria-label="Disconnect Zernio?"
            className="outline-none flex flex-wrap items-center gap-2"
          >
            <p className="text-sm text-foreground">
              {hasKey
                ? 'Disconnect Zernio? Madison then works with your API key, if it is of the same Zernio workspace.'
                : 'Disconnect Zernio? Chats and checks then stop.'}
            </p>
            <RulesStayOn ended={login.state === 'reconnect'} problemClass="text-foreground" />
            <Button type="button" size="sm" loading={busy} disabled={stopsRules} onClick={() => void disconnect()}>
              {busy ? 'Disconnecting…' : 'Disconnect'}
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setAsksDisconnect(false)}>
              Cancel
            </Button>
          </div>
        ) : null}
        {busy ? <WaitStatus /> : null}
      </ConnectionRow>
    </div>
  );
}
