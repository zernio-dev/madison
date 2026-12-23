'use client';

import { type RefObject, useEffect, useRef, useState } from 'react';

import {
  CLOUD_KEY_LABELS,
  CLOUD_PROVIDER_KEYS,
  CLOUD_PROVIDERS,
  type CloudKeyName,
  type CloudKeys,
} from '@madison/core/madison/setup/cloud-keys-contract';

import { ProviderLogo } from '@/components/shell/AgentLogo';
import { Button } from '@/components/ui/button';
import { Plug } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { WaitStatus } from '@/components/ui/wait-status';
import { PlatformTile } from '@/libs/platform-icons';

import { useStopsRules } from '../rules/StopAutomatic';
import { ConnectionRow } from '../setup/ConnectionRow';
import type { StateText } from '../setup/connection-text';
import { CLOUD_KEY_PLACEHOLDERS, GetKeyLink, isLastWayToZernio, REMOVED, useCloudKeyChange } from './CloudKeyField';
import { KEY_TEXT, needsFix } from './connection-states';
import { Problem } from './Problem';
import { RulesStayOn } from './RulesStayOn';

/** The mark of a model provider, in the box that the other rows have for theirs. */
export function ProviderTile({ provider }: { provider: Parameters<typeof ProviderLogo>[0]['provider'] }) {
  return (
    <span className="inline-flex size-6 shrink-0 items-center justify-center">
      <ProviderLogo provider={provider} />
    </span>
  );
}

const providerOf = (name: CloudKeyName) => CLOUD_PROVIDERS.find((provider) => CLOUD_PROVIDER_KEYS[provider] === name);

/**
 * Focus goes to the part that just opened, and back to the button that opened it when that part closes under the focus: as soon as the
 * button can take it, because it is off while a save ends. Not when the person is somewhere outside the row by then, and the page
 * never scrolls for it. `other`: the button in its place, when it went away with what it did.
 */
export function useOpenFocus<Part extends HTMLElement>(open: boolean, other?: RefObject<HTMLButtonElement | null>) {
  const part = useRef<Part>(null);
  const button = useRef<HTMLButtonElement>(null);
  const row = useRef<Element>(null);
  const wasOpen = useRef(false);
  const goesBack = useRef(false);
  const tookIt = useRef<HTMLButtonElement>(null);
  const isElsewhere = useRef(false);
  useEffect(() => {
    // Where the person went last: a press, or the focus that comes back into the row.
    const went = ({ type, target }: Event) => {
      const inside = row.current?.contains(target as Node) ?? true;
      if (inside || type === 'pointerdown') isElsewhere.current = !inside;
      if (!inside && type === 'pointerdown') goesBack.current = false;
    };
    document.addEventListener('pointerdown', went);
    document.addEventListener('focusin', went);
    return () => {
      document.removeEventListener('pointerdown', went);
      document.removeEventListener('focusin', went);
    };
  }, []);
  useEffect(() => {
    if (open && !wasOpen.current) {
      row.current = part.current?.parentElement?.closest('[role="group"]') ?? null;
      isElsewhere.current = false;
      tookIt.current = null;
      part.current?.focus();
    }
    if (open !== wasOpen.current) goesBack.current = !open && !isElsewhere.current;
    wasOpen.current = open;
    // The button that took the focus back can go away a moment later, with the key that was removed.
    if (other && !isElsewhere.current && tookIt.current && !tookIt.current.isConnected) goesBack.current = true;
    if (!goesBack.current) return;
    const to = button.current ?? other?.current;
    if (document.activeElement !== document.body) goesBack.current = false;
    else if (to && !to.disabled) to.focus({ preventScroll: true });
    else return;
    goesBack.current = false;
    tookIt.current = document.activeElement === to ? (to ?? null) : null;
  });
  return { part, button };
}

/**
 * One key of a hosted workspace in Settings: its mark, its name, its state and one action. The field opens in the row (`open`), when
 * the owner asks for it or a link names it, so the page has one open field at most. It is read from the form when it is sent and
 * emptied at once: the page never has the key after, and never gets it back. A member sees the state only. `text`: a state that says more than the
 * stored key does, such as the one in use.
 */
export function CloudKeyRow({
  name,
  keys,
  text,
  open,
  onOpen,
  onClose,
  onChange,
}: {
  name: CloudKeyName;
  keys: CloudKeys;
  text?: StateText;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  onChange: (keys: CloudKeys) => void;
}) {
  const [asksRemove, setAsksRemove] = useState(false);
  const { busy, problem, done, save, remove, clear } = useCloudKeyChange(name, {
    onChange,
    onSaved: onClose,
    onRemoved: () => setAsksRemove(false),
  });
  const label = CLOUD_KEY_LABELS[name];
  const provider = providerOf(name);
  const { state } = keys.keys[name];
  const { canChange, canStore } = keys;
  const lastWay = isLastWayToZernio(name, keys);
  const stopsRules = useStopsRules();
  // The form stays when keys cannot be saved for a moment: what is typed is not lost.
  const typing = open && canChange;
  const asks = asksRemove && !typing && state !== 'none';
  // The field of the key takes the place of the question, whoever opened it, and a key that is gone has none.
  if (asksRemove && !asks) setAsksRemove(false);
  const { part, button } = useOpenFocus<HTMLInputElement>(typing);
  const { part: question, button: removeButton } = useOpenFocus<HTMLDivElement>(asks, button);
  const said = text ?? KEY_TEXT[state];
  // The key can change elsewhere: another owner removes it, or Zernio refuses it.
  const saysDone = done === REMOVED ? state === 'none' : state === 'set' && !needsFix(said);
  const main = state === 'set' ? 'Change' : 'Add key';

  return (
    <div id={`key-${name}`} className="scroll-mt-4">
      <ConnectionRow
        icon={provider ? <ProviderTile provider={provider} /> : <PlatformTile platform="zernio" glyph={Plug} />}
        title={label}
        mono
        tight={!canChange || typing || asks}
        text={canChange ? said : { ...said, help: null }}
        actions={
          canChange && !typing && !asks ? (
            <>
              <Button
                ref={button}
                type="button"
                size="sm"
                variant="outline"
                aria-label={`${main}: ${label}`}
                disabled={busy || !canStore}
                onClick={() => (clear(), onOpen())}
              >
                {main}
              </Button>
              {state === 'none' ? null : (
                <Button
                  ref={removeButton}
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={`Remove: ${label}`}
                  disabled={busy}
                  onClick={() => (clear(), setAsksRemove(true))}
                >
                  Remove
                </Button>
              )}
            </>
          ) : null
        }
      >
        {problem ? <Problem>{problem}</Problem> : null}
        {done && saysDone && !problem ? (
          <p role="status" className="text-sm text-foreground">
            {done}
          </p>
        ) : null}
        {typing ? (
          <form onSubmit={save} className="flex flex-wrap items-center gap-2">
            <Input
              ref={part}
              id={`workspace-key-${name}`}
              name="key"
              type="password"
              autoComplete="off"
              spellCheck={false}
              aria-label={label}
              placeholder={CLOUD_KEY_PLACEHOLDERS[name]}
              required
              disabled={busy || !canStore}
              className="min-w-0 flex-1 basis-56"
            />
            <Button type="submit" loading={busy} disabled={!canStore}>
              {busy ? 'Checking…' : 'Save key'}
            </Button>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => (clear(), onClose())}>
              Cancel
            </Button>
            {name === 'zernio' ? null : <GetKeyLink name={name} />}
          </form>
        ) : null}
        {asks ? (
          <div
            ref={question}
            tabIndex={-1}
            role="group"
            aria-label={`Remove the ${label}?`}
            className="outline-none flex flex-wrap items-center gap-2"
          >
            <p className="text-sm text-foreground">Remove the key?</p>
            {lastWay ? <RulesStayOn ended={false} problemClass="text-foreground" /> : null}
            <Button type="button" size="sm" loading={busy} disabled={lastWay && stopsRules} onClick={() => void remove()}>
              {busy ? 'Removing…' : 'Remove'}
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => (clear(), setAsksRemove(false))}>
              Cancel
            </Button>
          </div>
        ) : null}
        {busy ? <WaitStatus /> : null}
      </ConnectionRow>
    </div>
  );
}
