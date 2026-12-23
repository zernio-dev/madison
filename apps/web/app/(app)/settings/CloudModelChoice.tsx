'use client';

import { type FormEvent, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import {
  CLOUD_PROVIDER_KEYS,
  CLOUD_PROVIDER_LABELS,
  CLOUD_PROVIDERS,
  type CloudKeyName,
  type CloudKeys,
  type CloudProvider,
} from '@madison/core/madison/setup/cloud-keys-contract';

import { ProviderLogo } from '@/components/shell/AgentLogo';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useWait } from '@/hooks/use-wait';

import { ConnectionRow } from '../setup/ConnectionRow';
import { ProviderTile, useOpenFocus } from './CloudKeyRow';
import { CLOUD_KEYS_KEY, saveCloudModel } from './cloud-keys-api';
import { Problem } from './Problem';

/**
 * The model that the chats and jobs of a hosted workspace run on (CLOUDKEYS): its provider and its model id. The state of its key is in the
 * row of the key. An owner changes the model in the row: Claude, OpenAI or Gemini, and a model id or none (the provider's default). A
 * member sees it. No sign-in and no custom endpoint here: those are self-hosted only. The field of the key opens after the owner chose a
 * provider with none (`onNeedsKey`).
 * The fields show the saved choice until the owner edits them (a draft), so a refetch after another owner's change shows that one.
 */
export function CloudModelChoice({
  keys,
  onNeedsKey,
  onChange,
}: {
  keys: CloudKeys;
  onNeedsKey: (name: CloudKeyName) => void;
  onChange: (keys: CloudKeys) => void;
}) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [draft, setEdited] = useState<{ provider: CloudProvider; model: string } | null>(null);
  // A draft that equals the saved choice is none: the form then follows the next saved choice (another owner, another tab).
  const setDraft = (next: { provider: CloudProvider; model: string }) =>
    setEdited(next.provider === keys.model.provider && (next.model.trim() || null) === keys.model.model ? null : next);
  const provider = draft?.provider ?? keys.model.provider;
  const model = draft?.model ?? keys.model.model ?? '';
  const { waiting: busy, problem, setProblem, run } = useWait();
  const [done, setDone] = useState<string | null>(null);
  const { part, button } = useOpenFocus<HTMLInputElement>(open);

  const close = () => (setOpen(false), setEdited(null), setProblem(null));
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setDone(null);
    const saved = await run(async () => {
      const next = await saveCloudModel({ provider, model: model.trim() || null });
      onChange(next);
      close();
      setDone(`Saved: ${CLOUD_PROVIDER_LABELS[next.model.provider]}.`);
      const needed = CLOUD_PROVIDER_KEYS[next.model.provider];
      if (next.keys[needed].state !== 'set') onNeedsKey(needed);
    }, 'The choice is not saved. Try again.');
    // With no answer the choice can still be saved: the page looks again.
    if (!saved) void queryClient.invalidateQueries({ queryKey: CLOUD_KEYS_KEY });
  };

  return (
    <ConnectionRow
      icon={<ProviderTile provider={keys.model.provider} />}
      title={CLOUD_PROVIDER_LABELS[keys.model.provider]}
      label="Model in use"
      mono
      tight={!keys.canChange || open}
      detail={keys.model.model ?? 'Default model'}
      actions={
        keys.canChange && !open ? (
          <Button
            ref={button}
            type="button"
            size="sm"
            variant="outline"
            aria-label="Change the model"
            disabled={!keys.canStore}
            onClick={() => (setDone(null), setOpen(true))}
          >
            Change
          </Button>
        ) : null
      }
    >
      {done && !problem ? (
        // For a screen reader: the row shows the choice.
        <p role="status" className="sr-only">
          {done}
        </p>
      ) : null}
      {open && keys.canChange ? (
        <form onSubmit={save} className="space-y-3">
          <fieldset>
            <legend className="sr-only">Provider</legend>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              {CLOUD_PROVIDERS.map((id) => (
                <label key={id} className="flex items-center gap-2 text-sm text-foreground">
                  <input
                    ref={provider === id ? part : undefined}
                    type="radio"
                    name="provider"
                    value={id}
                    checked={provider === id}
                    disabled={busy}
                    onChange={() => setDraft({ provider: id, model: id === keys.model.provider ? (keys.model.model ?? '') : '' })}
                    className="size-4 accent-primary"
                  />
                  <ProviderLogo provider={id} />
                  {CLOUD_PROVIDER_LABELS[id]}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="space-y-1">
            <Label htmlFor="workspace-model-id">Model id (optional)</Label>
            <div className="flex flex-wrap gap-2">
              <Input
                id="workspace-model-id"
                value={model}
                onChange={(event) => setDraft({ provider, model: event.target.value })}
                placeholder={`${CLOUD_PROVIDER_LABELS[provider]}'s default`}
                autoComplete="off"
                spellCheck={false}
                maxLength={100}
                disabled={busy}
                className="min-w-0 flex-1 basis-56"
              />
              <Button type="submit" size="sm" loading={busy} disabled={draft === null || !keys.canStore}>
                {busy ? 'Saving…' : 'Save'}
              </Button>
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={close}>
                Cancel
              </Button>
            </div>
          </div>
          {problem ? <Problem>{problem}</Problem> : null}
        </form>
      ) : null}
    </ConnectionRow>
  );
}
