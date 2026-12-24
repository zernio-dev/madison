'use client';

import { type FormEvent, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import {
  CLOUD_KEY_LABELS,
  CLOUD_KEY_PROVIDERS,
  type CloudKeyName,
  type CloudKeys,
  type ModelKeyName,
} from '@madison/core/madison/setup/cloud-keys-contract';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SavedMark } from '@/components/ui/saved-mark';
import { WaitStatus } from '@/components/ui/wait-status';
import { ErrorMark } from '@/components/ui/marks';
import { useWait } from '@/hooks/use-wait';

import { useStopsRules } from '../rules/StopAutomatic';
import { CLOUD_KEYS_KEY, removeCloudKey, saveCloudKey } from './cloud-keys-api';
import { RulesStayOn } from './RulesStayOn';

export const CLOUD_KEY_PLACEHOLDERS: Record<CloudKeyName, string> = {
  zernio: 'Your Zernio API key',
  anthropic: 'sk-ant-…',
  openai: 'sk-…',
  gemini: 'AIza…',
};

/** The page of each model provider where a person makes a key. */
const MODEL_KEY_PAGES: Record<ModelKeyName, string> = {
  anthropic: 'https://platform.claude.com/settings/keys',
  openai: 'https://platform.openai.com/api-keys',
  gemini: 'https://aistudio.google.com/apikey',
};

/** The way to a key, beside the field that takes it. */
export function GetKeyLink({ name }: { name: ModelKeyName }) {
  return (
    <a
      href={MODEL_KEY_PAGES[name]}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Get a key from ${CLOUD_KEY_PROVIDERS[name]}`}
      className="text-sm font-medium text-foreground underline underline-offset-2 hover:text-muted-foreground"
    >
      Get a key
    </a>
  );
}

/** Whether Madison reaches Zernio with this key alone. Beside a login the key is not in use, and its removal changes nothing. */
export const isLastWayToZernio = (name: CloudKeyName, keys: CloudKeys) =>
  name === 'zernio' && (keys.zernioLogin?.state ?? 'none') === 'none';

/** Shown as text. The other messages are for a screen reader: the check mark, or the empty field, shows the rest. */
export const UNCHECKED = 'Saved. Madison could not check this key. The first chat shows if it works.';

export const REMOVED = 'Removed.';

/** Saves and removes one key of a hosted workspace, and says what came of it. `onSaved`, `onRemoved`: the form of the page closes. */
export function useCloudKeyChange(
  name: CloudKeyName,
  { onChange, onSaved, onRemoved }: { onChange: (keys: CloudKeys) => void; onSaved: () => void; onRemoved: () => void },
) {
  const queryClient = useQueryClient();
  const { waiting: busy, problem, setProblem, run } = useWait();
  const [done, setDone] = useState<string | null>(null);

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const typed = String(new FormData(form).get('key') ?? '').trim();
    // Out of the page at once, also when it is refused.
    form.reset();
    if (!typed) return;
    setProblem(null);
    setDone(null);
    const saved = await run(async () => {
      const answer = await saveCloudKey(name, typed);
      onChange(answer.keys);
      onSaved();
      setDone(answer.checked ? 'Saved. The key works.' : UNCHECKED);
    }, 'The key is not saved. Try again.');
    // With no answer the key can still be saved: the page looks again.
    if (!saved) void queryClient.invalidateQueries({ queryKey: CLOUD_KEYS_KEY });
  };

  const remove = async () => {
    setDone(null);
    const removed = await run(async () => {
      onChange(await removeCloudKey(name));
      onRemoved();
      setDone(REMOVED);
    }, 'The key is not removed. Try again.');
    if (!removed) void queryClient.invalidateQueries({ queryKey: CLOUD_KEYS_KEY });
  };

  /** Takes the last message away, when the person starts something else. */
  const clear = () => (setDone(null), setProblem(null));
  return { busy, problem, done, save, remove, clear };
}

/**
 * The Zernio API key in the set-up of a hosted workspace, as the self-hosted ProviderKeyField does it: a hidden field, read from the form when it is sent and
 * emptied at once, so the page never has the key after, and never gets it back. With a key it shows a check mark, and an owner can
 * change or remove it. A member sees the state only. Settings shows its keys as rows (CloudKeyRow).
 */
export function CloudKeyField({
  name,
  keys,
  refused,
  onChange,
}: {
  name: 'zernio';
  keys: CloudKeys;
  /** Zernio refuses the key: it has no check mark then. */
  refused: boolean;
  onChange: (keys: CloudKeys) => void;
}) {
  const [typing, setTyping] = useState(false);
  const [asksRemove, setAsksRemove] = useState(false);
  const { busy, problem, done, save, remove, clear } = useCloudKeyChange(name, {
    onChange,
    onSaved: () => setTyping(false),
    onRemoved: () => setAsksRemove(false),
  });
  const label = CLOUD_KEY_LABELS[name];
  const id = `workspace-key-${name}`;
  const { state } = keys.keys[name];
  const stored = state === 'set';
  // The key can change elsewhere: another owner removes it, or Zernio refuses it.
  const saysDone = done === REMOVED ? state === 'none' : stored && !refused;
  const lastWay = isLastWayToZernio(name, keys);
  const stopsRules = useStopsRules();

  const form = keys.canChange && (typing || !stored);
  const heading = (
    <div className="flex items-center gap-1">
      <Label htmlFor={form ? id : undefined}>{label}</Label>
      {stored && !refused ? <SavedMark /> : null}
    </div>
  );
  const shown = stored ? null : (
    <p className="text-sm text-muted-foreground">
      {state === 'unreadable' ? 'Madison cannot open the saved key. Paste it again.' : 'No key yet.'}
    </p>
  );

  if (!keys.canChange)
    return (
      <div id={`key-${name}`} className="scroll-mt-4 space-y-2 px-4 py-3" role="group" aria-label={label}>
        {heading}
        {shown}
      </div>
    );

  return (
    <div id={`key-${name}`} className="scroll-mt-4 space-y-2 px-4 py-3" role="group" aria-label={label}>
      {heading}
      {done && saysDone && !problem ? (
        <p role="status" className={done === UNCHECKED ? 'text-sm text-muted-foreground' : 'sr-only'}>
          {done}
        </p>
      ) : null}
      {problem ? <Callout tone="danger">{problem}</Callout> : null}
      {busy ? <WaitStatus /> : null}
      {form ? (
        <form onSubmit={save} className="space-y-2">
          {state === 'unreadable' ? shown : null}
          <div className="flex flex-wrap gap-2">
            <Input
              id={id}
              name="key"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={CLOUD_KEY_PLACEHOLDERS[name]}
              required
              disabled={busy || !keys.canStore}
              className="min-w-0 flex-1 basis-56"
            />
            <Button type="submit" loading={busy} disabled={!keys.canStore}>
              {busy ? 'Checking…' : 'Save key'}
            </Button>
            {state === 'unreadable' ? (
              <Button type="button" variant="ghost" disabled={busy} onClick={() => void remove()}>
                Remove
              </Button>
            ) : null}
            {typing && stored ? (
              <Button type="button" variant="ghost" disabled={busy} onClick={() => (clear(), setTyping(false))}>
                Cancel
              </Button>
            ) : null}
          </div>
          {keys.canStore ? null : (
            <p className="text-sm text-foreground">
              <ErrorMark />
              Madison cannot save keys right now. Try again in a few minutes.
            </p>
          )}
        </form>
      ) : (
        <div>
          {asksRemove ? (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm text-foreground">Remove the key?</p>
              {lastWay ? <RulesStayOn ended={false} /> : null}
              <Button
                type="button"
                size="sm"
                variant="destructive"
                loading={busy}
                disabled={lastWay && stopsRules}
                onClick={() => void remove()}
              >
                {busy ? 'Removing…' : 'Remove'}
              </Button>
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setAsksRemove(false)}>
                Cancel
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => (clear(), setTyping(true))}>
                Change
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setAsksRemove(true)}>
                Remove
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
