'use client';

import { type FormEvent, useCallback, useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { CLOUD_KEY_LABELS, CLOUD_PROVIDER_KEYS, type CloudProvider } from '@madison/core/madison/setup/cloud-keys-contract';
import { hasModel } from '@madison/core/madison/setup/contract';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { DrawerBody, DrawerFooter, DrawerShell } from '@/components/ui/drawer-shell';
import { Skeleton } from '@/components/ui/skeleton';
import { WaitProblem } from '@/components/ui/wait-status';
import { useWait } from '@/hooks/use-wait';

import { useCloudKeys } from '../settings/cloud-keys-api';
import { WhoDoes } from '../settings/CloudKeysNotice';
import { Connections } from '../setup/Connections';
import { SETUP_KEY, useSetup } from '../setup/use-setup';
import { ModelKeyFields, takeModelKey, useModelKey } from './ModelKeyFields';

/** In a hosted workspace: the model and its API key, with one button that saves both. */
function HostedModel({ only, onSaved }: { only: CloudProvider | null; onSaved: () => void }) {
  const queryClient = useQueryClient();
  const { waiting, problem, run } = useWait();
  const { provider, onProvider, save } = useModelKey({ enabled: true, only });
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const key = takeModelKey(event.currentTarget);
    void run(async () => {
      await save(key);
      // The page follows the set-up: until it is read again, the button waits.
      await queryClient.invalidateQueries({ queryKey: SETUP_KEY }, { cancelRefetch: false });
      onSaved();
    }, 'The key is not saved. Try again.');
  };
  return (
    <>
      <DrawerBody>
        {problem ? <Callout tone="danger">{problem}</Callout> : null}
        <form id="model-form" onSubmit={onSubmit}>
          <ModelKeyFields provider={provider} onProvider={only ? undefined : onProvider} disabled={waiting} />
        </form>
      </DrawerBody>
      <DrawerFooter>
        <Button type="submit" form="model-form" loading={waiting}>
          {waiting ? 'Saving…' : 'Save'}
        </Button>
      </DrawerFooter>
    </>
  );
}

/** Only an owner adds the key of a hosted workspace. */
function HostedPanel({ only, onSaved }: { only: CloudProvider | null; onSaved: () => void }) {
  const { data: keys, isLoadingError, refetch } = useCloudKeys();
  if (isLoadingError)
    return (
      <DrawerBody>
        <WaitProblem onRetry={() => void refetch()}>The model cannot be read now.</WaitProblem>
      </DrawerBody>
    );
  if (!keys)
    return (
      <DrawerBody>
        <Skeleton className="h-40 w-full" aria-label="Loading the model" />
      </DrawerBody>
    );
  if (keys.canChange) return <HostedModel only={only} onSaved={onSaved} />;
  return (
    <DrawerBody>
      <p className="type-body">
        <WhoDoes what="adds the model" />
      </p>
    </DrawerBody>
  );
}

/**
 * The side panel that gives Madison its model, wherever a person first needs one: the provider with its API key or, on a self-hosted
 * Madison, its login too. `onReady`: a model came while the panel was open, from here or from another window. It is called once, and never
 * after the panel was closed. With a model already there, whose key was refused, only a save counts. `only`: a chat of a hosted workspace
 * keeps its provider, so it needs the key of that one, whatever the workspace runs on now.
 */
export function ModelPanel({
  open,
  only = null,
  onClose,
  confirmClose,
  onReady,
}: {
  open: boolean;
  only?: CloudProvider | null;
  onClose: () => void;
  /** Asked before the X of a drawer under this panel closes both (DrawerShell). */
  confirmClose?: () => boolean;
  onReady: () => void;
}) {
  return (
    <DrawerShell
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      confirmClose={confirmClose}
      title={only ? `Add your ${CLOUD_KEY_LABELS[CLOUD_PROVIDER_KEYS[only]]}` : 'Choose your model'}
    >
      {open ? (
        // Opened from a form, as the one of a new rule: React hands the submit of a key to that form too, which must not save.
        <div className="contents" onSubmit={(event) => event.stopPropagation()}>
          <PanelContent only={only} onReady={onReady} />
        </div>
      ) : null}
    </DrawerShell>
  );
}

function PanelContent({ only, onReady }: { only: CloudProvider | null; onReady: () => void }) {
  const { data: setup, isLoadingError, refetch } = useSetup({ showsSteps: true });
  const over = useRef(false);
  useEffect(() => {
    over.current = false;
    return () => void (over.current = true);
  }, []);
  const tell = useCallback(() => {
    if (over.current) return;
    over.current = true;
    onReady();
  }, [onReady]);
  const missing = useRef(false);
  useEffect(() => {
    if (!setup || only) return;
    if (!hasModel(setup)) missing.current = true;
    else if (missing.current) tell();
  }, [setup, only, tell]);
  if (isLoadingError)
    return (
      <DrawerBody>
        <WaitProblem onRetry={() => void refetch()}>The model cannot be read now.</WaitProblem>
      </DrawerBody>
    );
  if (!setup)
    return (
      <DrawerBody>
        <Skeleton className="h-40 w-full" aria-label="Loading the model" />
      </DrawerBody>
    );
  if (setup.cloud) return <HostedPanel only={only} onSaved={tell} />;
  return (
    <DrawerBody>
      <Connections setup={setup} guided part="claude" />
    </DrawerBody>
  );
}
