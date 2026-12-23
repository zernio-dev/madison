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
import { useWait } from '@/hooks/use-wait';

import { CLOUD_KEYS_KEY, removeCloudKey, saveCloudKey } from './cloud-keys-api';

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
      className="text-sm font-medium text-foreground underline underline-offset-2"
    >
      Get a key
    </a>
  );
}

/** Shown as text. The other messages are for a screen reader: the check mark, or the empty field, shows the rest. */
const UNCHECKED = 'Saved. The check got no answer, so Madison tries the key at its first use.';

/**
 * One key of a hosted workspace, as the self-hosted ProviderKeyField does it: a hidden field, read from the form when it is sent and
 * emptied at once, so the page never has the key after, and never gets it back. With a key it shows a check mark, and an owner can
 * change or remove it. A member sees the state only.
 */
export function CloudKeyField({ name, keys, onChange }: { name: CloudKeyName; keys: CloudKeys; onChange: (keys: CloudKeys) => void }) {
  const queryClient = useQueryClient();
  const [typing, setTyping] = useState(false);
  const { waiting: busy, problem, setProblem, run } = useWait();
  const [asksRemove, setAsksRemove] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const label = CLOUD_KEY_LABELS[name];
  const id = `workspace-key-${name}`;
  const { state } = keys.keys[name];
  const stored = state === 'set';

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
      setTyping(false);
      setDone(answer.checked ? 'Saved. The key works.' : UNCHECKED);
    }, 'The key is not saved. Try again.');
    // With no answer the key can still be saved: the page looks again.
    if (!saved) void queryClient.invalidateQueries({ queryKey: CLOUD_KEYS_KEY });
  };

  const remove = async () => {
    setDone(null);
    const removed = await run(async () => {
      onChange(await removeCloudKey(name));
      setAsksRemove(false);
      setDone('Removed.');
    }, 'The key is not removed. Try again.');
    if (!removed) void queryClient.invalidateQueries({ queryKey: CLOUD_KEYS_KEY });
  };

  const form = keys.canChange && (typing || !stored);
  const heading = (
    <div className="flex items-center gap-1">
      <Label htmlFor={form ? id : undefined}>{label}</Label>
      {stored ? <SavedMark /> : null}
      {form && name !== 'zernio' ? (
        <span className="ml-auto">
          <GetKeyLink name={name} />
        </span>
      ) : null}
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
      {done && !problem ? (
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
            <Button type="submit" size="sm" loading={busy} disabled={!keys.canStore}>
              {busy ? 'Checking…' : 'Save key'}
            </Button>
            {state === 'unreadable' ? (
              <Button type="button" size="sm" variant="ghost-danger" disabled={busy} onClick={() => void remove()}>
                Remove
              </Button>
            ) : null}
            {typing && stored ? (
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => (setProblem(null), setTyping(false))}>
                Cancel
              </Button>
            ) : null}
          </div>
          {keys.canStore ? null : <p className="text-sm text-danger">Madison cannot save keys right now. Try again in a few minutes.</p>}
        </form>
      ) : (
        <div>
          {asksRemove ? (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm text-foreground">Remove the key?</p>
              {name === 'zernio' ? (
                <p className="text-sm text-foreground">Rules that are on and automations that boost posts go on in Zernio.</p>
              ) : null}
              <Button type="button" size="sm" variant="destructive" loading={busy} onClick={() => void remove()}>
                {busy ? 'Removing…' : 'Remove'}
              </Button>
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setAsksRemove(false)}>
                Cancel
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => (setDone(null), setProblem(null), setTyping(true))}>
                Change
              </Button>
              <Button type="button" size="sm" variant="ghost-danger" onClick={() => setAsksRemove(true)}>
                Remove
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
