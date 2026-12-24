'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import {
  CLOUD_KEY_LABELS,
  CLOUD_PROVIDER_KEYS,
  CLOUD_PROVIDER_LABELS,
  CLOUD_PROVIDERS,
  type CloudProvider,
} from '@madison/core/madison/setup/cloud-keys-contract';

import { ProviderLogo } from '@/components/shell/AgentLogo';
import { CHOICE_TILE, CHOSEN_TILE } from '@/components/ui/choice-tile';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/libs/utils/cn';

import { CLOUD_KEYS_KEY, saveCloudKey, saveCloudModel, useCloudKeys } from '../settings/cloud-keys-api';
import { CLOUD_KEY_PLACEHOLDERS, GetKeyLink, UNCHECKED } from '../settings/CloudKeyField';
import { SETUP_KEY } from '../setup/use-setup';

/** The key that was typed in these fields. It is out of the page at once, also when it is refused later. */
export function takeModelKey(form: HTMLFormElement): string {
  const field = form.elements.namedItem('modelKey');
  if (!(field instanceof HTMLInputElement)) return '';
  const key = field.value.trim();
  field.value = '';
  return key;
}

/**
 * The model that the fields show, and the save of both: first the key, so that a key that is refused leaves the model that works. `only`: the
 * key of this provider, for a chat that keeps it; the model that the workspace chose stays.
 */
export function useModelKey({ enabled, only = null }: { enabled: boolean; only?: CloudProvider | null }) {
  const queryClient = useQueryClient();
  const { data: keys } = useCloudKeys({ enabled });
  const [picked, setPicked] = useState<CloudProvider | null>(null);
  const provider = only ?? picked ?? keys?.model.provider ?? 'claude';
  async function save(key: string) {
    const saved = await saveCloudKey(CLOUD_PROVIDER_KEYS[provider], key);
    queryClient.setQueryData(CLOUD_KEYS_KEY, saved.keys);
    // The panel closes a moment after the save, so its own text would be gone.
    if (!saved.checked) toast(UNCHECKED, { duration: 10_000 });
    if (!only && keys?.model.provider !== provider)
      queryClient.setQueryData(CLOUD_KEYS_KEY, await saveCloudModel({ provider, model: null }));
    void queryClient.invalidateQueries({ queryKey: SETUP_KEY });
  }
  return { provider, onProvider: setPicked, save, canChange: keys?.canChange === true };
}

/**
 * The model and its key, inside the form of the model panel: the choice changes the key
 * field at once, and the form's own button saves both. The key is read from the form when it is sent (`takeModelKey`), never kept.
 */
export function ModelKeyFields({
  provider,
  onProvider,
  disabled,
}: {
  provider: CloudProvider;
  /** Absent: the provider is given, and only its key is asked for. */
  onProvider?: (provider: CloudProvider) => void;
  disabled: boolean;
}) {
  const key = CLOUD_PROVIDER_KEYS[provider];
  return (
    <div className="space-y-5">
      {onProvider ? (
        <fieldset>
          <legend className="sr-only">Model</legend>
          <div className="grid grid-cols-3 gap-2">
            {CLOUD_PROVIDERS.map((id) => (
              <label
                key={id}
                className={cn(CHOICE_TILE, provider === id && CHOSEN_TILE, 'has-focus-visible:outline-2 has-focus-visible:outline-ring')}
              >
                <input
                  type="radio"
                  name="provider"
                  value={id}
                  checked={provider === id}
                  disabled={disabled}
                  onChange={() => onProvider(id)}
                  className="sr-only"
                />
                <ProviderLogo provider={id} />
                {CLOUD_PROVIDER_LABELS[id]}
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="model-key">{CLOUD_KEY_LABELS[key]}</Label>
          <GetKeyLink name={key} />
        </div>
        {/* Another provider is another field: a key typed for one is never sent to the other. */}
        <Input
          key={key}
          id="model-key"
          name="modelKey"
          type="password"
          autoComplete="off"
          spellCheck={false}
          required
          placeholder={CLOUD_KEY_PLACEHOLDERS[key]}
          disabled={disabled}
        />
      </div>
    </div>
  );
}
