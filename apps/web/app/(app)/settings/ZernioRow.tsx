'use client';

import { useRef, useState } from 'react';

import {
  type CloudKeys,
  type CloudZernioLogin,
  TO_ALLOW,
  ZERNIO_FOR_ALERTS,
  type ZernioConnectWish,
} from '@madison/core/madison/setup/cloud-keys-contract';

import { ZernioMark } from '@/components/shell/ZernioLogo';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { WaitStatus } from '@/components/ui/wait-status';
import { PlatformTile } from '@/libs/platform-icons';

import { useStopsRules } from '../rules/StopAutomatic';
import { ConnectionRow } from '../setup/ConnectionRow';
import type { StateText } from '../setup/connection-text';
import { needsFix, usesZernioKey } from './connection-states';
import { useOpenFocus } from './CloudKeyRow';
import { Problem } from './Problem';
import { RulesStayOn } from './RulesStayOn';
import { NOT_CONNECTED, NOT_TAKEN, ONLY_WHEN, useZernioConnection } from './ZernioLoginField';

/** What an owner needs to know to do the next step, in place of the help that every member reads. */
function helpFor(login: CloudZernioLogin, { label, help }: StateText, { canChange, byKey }: { canChange: boolean; byKey: boolean }) {
  if (label === 'No answer' && login.state !== 'none')
    return help && `${help} If this stays for an hour, ${canChange ? 'connect again' : 'tell the owner'}.`;
  if (byKey) return null;
  if (label === 'Not working') help = NOT_TAKEN;
  if (!canChange) return help;
  if (login.state === 'none') return NOT_CONNECTED;
  // With "View only" chosen, the button asks for no more.
  if (login.state === 'reconnect' && !login.readOnlyChosen) return [help, ZERNIO_FOR_ALERTS].filter(Boolean).join(' ');
  return help;
}

const ADS_RIGHT = 'What Madison can do with your ads';

/**
 * What Madison may do to the ads, as Zernio gave it, and the way to change it: up at once, down after a question. Madison can stop no rule
 * once it may only read, so the offer to stop them comes before the way down.
 */
function AdsRight({
  login,
  canChange,
  busy,
  connect,
}: {
  login: CloudZernioLogin;
  canChange: boolean;
  busy: boolean;
  connect: (wish: ZernioConnectWish) => Promise<boolean>;
}) {
  const [asks, setAsks] = useState(false);
  const stopsRules = useStopsRules();
  const open = asks && canChange && login.mayWrite;
  const { part, button } = useOpenFocus<HTMLDivElement>(open);
  return (
    <div role="group" aria-label={ADS_RIGHT} className="space-y-3 rounded-lg border border-border px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-56 text-sm text-foreground">
          <p className="font-medium">{ADS_RIGHT}</p>
          <p>{login.mayWrite ? 'View and change' : 'View only'}</p>
        </div>
        {!canChange || open ? null : login.mayWrite ? (
          <Button ref={button} type="button" size="sm" variant="outline" disabled={busy} onClick={() => setAsks(true)}>
            Change to view only
          </Button>
        ) : (
          <Button type="button" size="sm" disabled={busy} onClick={() => void connect('allow')}>
            Allow changes
          </Button>
        )}
      </div>
      {canChange && !login.mayWrite && !login.readOnlyChosen ? (
        <p className="text-sm text-foreground">
          Madison can’t create alerts or change anything. {TO_ALLOW} {ONLY_WHEN}
        </p>
      ) : null}
      {open ? (
        <div ref={part} tabIndex={-1} role="group" aria-label="Change to view only?" className="space-y-3 outline-none">
          <p className="text-sm text-foreground">
            Change to view only? Madison can then only view your ads, and can’t create, change or stop alerts and rules.
          </p>
          <RulesStayOn ended={false} />
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" loading={busy} disabled={stopsRules} onClick={() => void connect('read-only')}>
              Change to view only
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setAsks(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * The Zernio login of a hosted workspace in Settings: the workspace at Zernio, the state, and the one next step of an owner (connect, or
 * connect again). A login that works has a row with what it may do to the ads, and the way up and down. To disconnect, or to use an API key
 * in its place (`onUseKey`), comes second. A member sees the state.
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
  // The row of the ads says that it may only read.
  const said = state.label === 'View only' ? ({ label: 'Connected', variant: 'success', help: null } as const) : state;
  const text = busy && !asksDisconnect ? ({ label: 'Connecting', variant: 'neutral', help: null } as const) : said;
  const connected = login.state === 'connected';
  const connectButton = useRef<HTMLButtonElement>(null);
  const { part: question, button: disconnectButton } = useOpenFocus<HTMLDivElement>(canChange && asksDisconnect, connectButton);
  // What the button does now, and whether it is the next step or only a way that is there.
  const [action, next] = byKey
    ? ['Connect Zernio', false]
    : login.state === 'none'
      ? ['Connect', true]
      : orphan
        ? ['Connect yours', true]
        : ['Connect again', !connected || needsFix(said)];

  return (
    <div id="zernio-login" className="scroll-mt-4">
      <ConnectionRow
        icon={<PlatformTile platform="zernio" glyph={ZernioMark} />}
        title="Zernio"
        label="Zernio connection"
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
        {connected && !asksDisconnect && !['Not working', 'No answer'].includes(said.label) ? (
          <AdsRight login={login} canChange={canChange} busy={busy} connect={connect} />
        ) : null}
        {orphan ? (
          <Callout className="look-v2:text-foreground">
            The person who connected Zernio is no owner of this workspace any more.{' '}
            {canChange ? 'Connect yours' : 'The owner must connect theirs'}, or checks stop when that person removes Madison at Zernio.
            {canChange && login.mayWrite ? ` ${ZERNIO_FOR_ALERTS}` : null}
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
            <RulesStayOn ended={login.state === 'reconnect'} />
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
