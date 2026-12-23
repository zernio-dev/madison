'use client';

import { type FormEvent, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import type { ProviderKeyStatus } from '@madison/core/madison/secrets/provider-key';
import { KEY_LABELS, type ProviderKeyName } from '@madison/core/madison/providers/providers';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SavedMark } from '@/components/ui/saved-mark';
import { StatusPill } from '@/components/ui/status-pill';
import { WaitStatus } from '@/components/ui/wait-status';
import { useWait } from '@/hooks/use-wait';

import { StoryAction, useKeySaved } from '../setup/StoryAction';
import { MODEL_KEY, type ModelStatus, providerKeyProblem, removeProviderKey, saveProviderKey } from './model-api';

const PLACEHOLDERS: Record<ProviderKeyName, string> = { openai: 'sk-…', gemini: 'AIza…', endpoint: 'The key of the endpoint' };

/** Shown as text. The other messages are for a screen reader: the check mark, or the empty field, shows the rest. */
const UNCHECKED = 'Saved. The check got no answer, so Madison tries the key at its first use.';

/**
 * One key of a provider (`openai`, `gemini` or the custom `endpoint`), as AnthropicKeyPanel does it: a hidden field, read from the
 * form when it is sent and emptied at once, so the page never has the key after, and never gets it back. With a key it shows a
 * check mark, and offers to change or remove it. `inSettings`: the agent's `.env` has one, which wins.
 */
export function ProviderKeyField({
  name,
  status,
  inSettings,
  otherLogin = false,
  marked = true,
  titled = true,
  onChange,
}: {
  name: ProviderKeyName;
  status: ProviderKeyStatus;
  inSettings: boolean;
  /** Another login of the provider works: with no key saved, the field then opens only on request. */
  otherLogin?: boolean;
  /** Off for a key that the provider refuses, or of which a row says the state: it has no check mark then. */
  marked?: boolean;
  /** Off where the row around it names the key and says its state. */
  titled?: boolean;
  onChange: (model: ModelStatus) => void;
}) {
  const queryClient = useQueryClient();
  const [typing, setTyping] = useState(false);
  const [asked, setAsked] = useState(false);
  const { waiting: busy, problem, setProblem, run } = useWait();
  const [asksRemove, setAsksRemove] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const label = KEY_LABELS[name];
  const id = `provider-key-${name}`;
  // On the set-up page the save is the main button of the step. The endpoint is optional there: its key has its own Save.
  const keySaved = useKeySaved();
  const onKeySaved = name === 'endpoint' ? undefined : keySaved;

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const typed = String(new FormData(form).get('key') ?? '').trim();
    // Out of the page at once, also when it is refused.
    form.reset();
    if (!typed) return;
    setProblem(null);
    setDone(null);
    const wrong = providerKeyProblem(name, typed);
    if (wrong) {
      setProblem(wrong);
      return;
    }
    const saved = await run(async () => {
      const answer = await saveProviderKey(name, typed);
      onChange(answer.model);
      setTyping(false);
      setDone(answer.checked ? 'Saved. The key works.' : UNCHECKED);
      onKeySaved?.();
    }, 'The key is not saved. Try again.');
    // With no answer the key can still be saved: the page looks again.
    if (!saved) void queryClient.invalidateQueries({ queryKey: MODEL_KEY });
  };

  const remove = async () => {
    setDone(null);
    const removed = await run(async () => {
      onChange(await removeProviderKey(name));
      setAsksRemove(false);
      setDone('Removed.');
    }, 'The key is not removed. Try again.');
    if (!removed) void queryClient.invalidateQueries({ queryKey: MODEL_KEY });
  };

  if (inSettings)
    return (
      <div className="space-y-2" role="group" aria-label={label}>
        {titled ? (
          <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
            {label}
            <StatusPill label="Set in .env" variant={marked ? 'success' : 'neutral'} />
          </p>
        ) : null}
        {status.source === 'none' ? null : (
          <Button type="button" size="sm" variant="ghost-danger" loading={busy} onClick={() => void remove()}>
            {busy ? 'Removing…' : 'Remove saved key'}
          </Button>
        )}
        {problem ? <Callout tone="danger">{problem}</Callout> : null}
        {busy ? <WaitStatus /> : null}
      </div>
    );

  const stored = status.source === 'stored';
  const form = typing || !stored;
  if (otherLogin && status.source === 'none' && !asked)
    return (
      <>
        {done ? (
          <p role="status" className="sr-only">
            {done}
          </p>
        ) : null}
        <Button type="button" size="sm" variant="outline" className="w-fit" onClick={() => setAsked(true)}>
          Use an {label}
        </Button>
      </>
    );
  return (
    <div className="space-y-2" role="group" aria-label={label}>
      {status.source === 'unreadable' ? (
        <p className="text-sm text-muted-foreground">Madison cannot open the saved key. Paste it again.</p>
      ) : null}
      {done && !problem ? (
        <p role="status" className={done === UNCHECKED ? 'text-sm text-muted-foreground' : 'sr-only'}>
          {done}
        </p>
      ) : null}
      {problem ? <Callout tone="danger">{problem}</Callout> : null}
      {busy ? <WaitStatus /> : null}
      {form ? (
        // A person who types here keeps the field, and what the save says, when the other login starts to work meanwhile.
        <form id={`${id}-form`} onSubmit={save} onInput={() => setAsked(true)} className="space-y-2">
          <Label htmlFor={id} className={titled ? undefined : 'sr-only'}>
            {label}
          </Label>
          <div className="flex flex-wrap gap-2">
            <Input
              id={id}
              name="key"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={PLACEHOLDERS[name]}
              required
              disabled={busy || !status.canStore}
              className="min-w-0 flex-1 basis-40"
            />
            {onKeySaved ? (
              <StoryAction>
                <Button type="submit" form={`${id}-form`} size="lg" loading={busy} disabled={!status.canStore}>
                  {busy ? 'Checking…' : 'Save and continue'}
                </Button>
              </StoryAction>
            ) : (
              <Button type="submit" loading={busy} disabled={!status.canStore}>
                {busy ? 'Checking…' : 'Save'}
              </Button>
            )}
            {typing && stored ? (
              <Button type="button" variant="ghost" disabled={busy} onClick={() => (setProblem(null), setTyping(false))}>
                Cancel
              </Button>
            ) : null}
          </div>
          {status.canStore ? null : <p className="text-sm text-danger">Madison can store no key: MADISON_SECRET_KEY is not set.</p>}
        </form>
      ) : (
        <div className="space-y-2">
          {titled ? (
            <p className="flex items-center gap-1 text-sm font-medium text-foreground">
              {label}
              {marked ? <SavedMark /> : null}
            </p>
          ) : null}
          {asksRemove ? (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm text-foreground">Remove the key?</p>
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
