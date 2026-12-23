'use client';

import { type FormEvent, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import {
  CLOUD_KEY_PROVIDERS,
  CLOUD_PROVIDER_KEYS,
  CLOUD_PROVIDER_LABELS,
  CLOUD_PROVIDERS,
  type CloudKeys,
  type CloudProvider,
} from '@madison/core/madison/setup/cloud-keys-contract';

import { ProviderLogo } from '@/components/shell/AgentLogo';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useWait } from '@/hooks/use-wait';

import { CLOUD_KEYS_KEY, saveCloudModel } from './cloud-keys-api';

/** What runs, in one line: the provider, its model, and the key it uses. */
function modelLine({ provider, model }: CloudKeys['model']): string {
  const key = CLOUD_KEY_PROVIDERS[CLOUD_PROVIDER_KEYS[provider]];
  return `Chats and jobs run on ${CLOUD_PROVIDER_LABELS[provider]} (${model ?? 'its default model'}), with your ${key} API key.`;
}

/**
 * The model of a hosted workspace (CLOUDKEYS): Claude, OpenAI or Gemini, each with its API key, and a model id or none (the
 * provider's default). An owner changes it; a member sees it. No sign-in and no custom endpoint here: those are self-hosted only.
 * Its fields show the saved choice until the owner edits them (a draft), so a refetch after another owner's change shows that one.
 */
export function CloudModelChoice({ keys, onChange }: { keys: CloudKeys; onChange: (keys: CloudKeys) => void }) {
  const queryClient = useQueryClient();
  const [draft, setEdited] = useState<{ provider: CloudProvider; model: string } | null>(null);
  // A draft that equals the saved choice is none: the form then follows the next saved choice (another owner, another tab).
  const setDraft = (next: { provider: CloudProvider; model: string }) =>
    setEdited(next.provider === keys.model.provider && (next.model.trim() || null) === keys.model.model ? null : next);
  const provider = draft?.provider ?? keys.model.provider;
  const model = draft?.model ?? keys.model.model ?? '';
  const { waiting: busy, problem, run } = useWait();
  const [done, setDone] = useState<string | null>(null);

  if (!keys.canChange)
    return (
      <div className="px-4 py-3">
        <p className="text-sm text-foreground">{modelLine(keys.model)}</p>
      </div>
    );

  const changed = provider !== keys.model.provider || (model.trim() || null) !== keys.model.model;
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setDone(null);
    const saved = await run(async () => {
      const next = await saveCloudModel({ provider, model: model.trim() || null });
      onChange(next);
      setEdited(null);
      setDone(`Saved: ${CLOUD_PROVIDER_LABELS[next.model.provider]}.`);
    }, 'The choice is not saved. Try again.');
    // With no answer the choice can still be saved: the page looks again.
    if (!saved) void queryClient.invalidateQueries({ queryKey: CLOUD_KEYS_KEY });
  };

  return (
    <form onSubmit={save} className="space-y-3 px-4 py-3">
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-foreground">Model</legend>
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          {CLOUD_PROVIDERS.map((id) => (
            <label key={id} className="flex items-center gap-2 text-sm text-foreground">
              <input
                type="radio"
                name="provider"
                value={id}
                checked={provider === id}
                disabled={busy}
                onChange={() => (
                  setDraft({ provider: id, model: id === keys.model.provider ? (keys.model.model ?? '') : '' }),
                  setDone(null)
                )}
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
            onChange={(event) => (setDraft({ provider, model: event.target.value }), setDone(null))}
            placeholder={`${CLOUD_PROVIDER_LABELS[provider]}'s default`}
            autoComplete="off"
            spellCheck={false}
            maxLength={100}
            disabled={busy}
            className="min-w-0 flex-1 basis-56"
          />
          <Button type="submit" size="sm" loading={busy} disabled={!changed || !keys.canStore}>
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </div>
      {done && !problem ? (
        // For a screen reader: the choice stays, and Save has nothing left to save.
        <p role="status" className="sr-only">
          {done}
        </p>
      ) : null}
      {problem ? <Callout tone="danger">{problem}</Callout> : null}
    </form>
  );
}
