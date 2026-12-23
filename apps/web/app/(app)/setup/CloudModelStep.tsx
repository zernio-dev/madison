'use client';

import { type FormEvent, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { CLOUD_PROVIDER_LABELS } from '@madison/core/madison/setup/cloud-keys-contract';

import { ProviderLogo } from '@/components/shell/AgentLogo';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Card } from '@/components/ui/card';
import { StatusPill } from '@/components/ui/status-pill';
import { useWait } from '@/hooks/use-wait';

import { ModelKeyFields, takeModelKey, useModelKey } from './ModelKeyFields';
import { StoryAction } from './StoryAction';
import { SETUP_KEY } from './use-setup';

/**
 * The model of a hosted workspace and its API key, as a step: the fields until the key is there, then its line, with Change. Only an
 * owner gets here (MemberSetup).
 */
export function CloudModelStep({ ready, onSaved }: { ready: boolean; onSaved: () => void }) {
  const [changing, setChanging] = useState(false);
  const queryClient = useQueryClient();
  const { waiting, problem, run } = useWait();
  const { provider, onProvider, save } = useModelKey({ enabled: true });
  if (ready && !changing)
    return (
      <Card padding="none">
        <div className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
          <span className="flex items-center gap-2 font-medium">
            <ProviderLogo provider={provider} />
            {CLOUD_PROVIDER_LABELS[provider]}
          </span>
          <span className="flex items-center gap-3">
            <StatusPill label="Key set" variant="success" />
            <Button type="button" size="sm" variant="outline" onClick={() => setChanging(true)}>
              Change
            </Button>
          </span>
        </div>
      </Card>
    );
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const key = takeModelKey(event.currentTarget);
    void run(async () => {
      await save(key);
      // Continue follows the set-up: until it is read again, the button waits.
      await queryClient.invalidateQueries({ queryKey: SETUP_KEY }, { cancelRefetch: false });
      setChanging(false);
      onSaved();
    }, 'The key is not saved. Try again.');
  };
  return (
    <form id="setup-model-form" onSubmit={onSubmit} className="space-y-3">
      {problem ? <Callout tone="danger">{problem}</Callout> : null}
      <ModelKeyFields provider={provider} onProvider={onProvider} disabled={waiting} />
      {changing ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={waiting}
          onClick={() => {
            // The line shows the saved model again, not the one that was picked here.
            onProvider(null);
            setChanging(false);
          }}
        >
          Cancel
        </Button>
      ) : null}
      <StoryAction>
        <Button type="submit" form="setup-model-form" size="lg" loading={waiting}>
          {waiting ? 'Saving…' : 'Save and continue'}
        </Button>
      </StoryAction>
    </form>
  );
}
