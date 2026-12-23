'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import type { EarlierData as EarlierDataState, SetupAnswer } from '@madison/core/madison';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Card } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';

import { clearSetupSkip } from '@/libs/setup/setup-skip';

import { postJson } from '../paged-list';
import { SetupStep } from './SetupStep';
import { SETUP_KEY, useSetup } from './use-setup';

/** The word that the person types to confirm. The server checks it too. */
const CONFIRM_WORD = 'delete';
/** The command that starts fresh when setup does not wait any more. It asks the same confirm, in the terminal. */
const FRESH_COMMAND = 'scripts/setup --fresh';

const save = (body: { choice: 'keep' } | { choice: 'fresh'; confirm: string }) =>
  postJson<{ earlierData: EarlierDataState | null }>('/api/setup/earlier-data', body);

/**
 * "Start fresh" asks in a modal: what goes, the typed word, Cancel and Delete. Escape, Cancel and the X close it and delete nothing;
 * focus stays in it while it is open (the kit's dialog). The server checks the word too.
 */
function FreshConfirm({
  open,
  onOpenChange,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: (state: EarlierDataState | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setProblem(null);
    try {
      const { earlierData } = await save({ choice: 'fresh', confirm: CONFIRM_WORD });
      // The next sign-in is an empty Madison: its set-up shows again, also in this browser session.
      clearSetupSkip();
      onDone(earlierData);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Nothing was deleted. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setProblem(null);
        onOpenChange(next);
      }}
      title="Delete the earlier data?"
      description="This deletes for good the database (the chats, reports, rules and findings, and the keys saved in Madison) and the files of the chats. Your company folder and the settings file (.env) stay."
      typeToConfirm={CONFIRM_WORD}
      confirmLabel="Delete"
      loading={busy}
      extra={problem ? <Callout tone="danger">{problem}</Callout> : null}
      onConfirm={confirm}
    />
  );
}

/**
 * The data of an earlier Madison that setup found and kept, on the first page and over the app: keep it (the default: nothing to
 * do) or start fresh. Only `scripts/setup`, which waits in the terminal, deletes it; when it does not wait any more, the page says
 * so and shows the command. `guided`: on the first-run page, where a kept choice stays as a done row.
 */
export function EarlierData({ earlierData, guided = false }: { earlierData: NonNullable<SetupAnswer['earlierData']>; guided?: boolean }) {
  const queryClient = useQueryClient();
  const [asksFresh, setAsksFresh] = useState(false);
  const [keeping, setKeeping] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { choice, setupWaits } = earlierData;

  const show = (state: EarlierDataState | null) =>
    queryClient.setQueryData<SetupAnswer>(SETUP_KEY, (old) => (old ? { ...old, earlierData: state } : old));

  async function keep() {
    setKeeping(true);
    setProblem(null);
    try {
      show((await save({ choice: 'keep' })).earlierData);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Try again.');
    } finally {
      setKeeping(false);
    }
  }

  if (choice === 'keep') {
    return guided ? <SetupStep title="Earlier data" state="done" line="Kept: the chats and reports of your earlier Madison." /> : null;
  }

  if (choice === 'fresh') {
    return (
      <Card padding="md" role="group" aria-label="Earlier data">
        <h2 className="type-section-title">Starting fresh</h2>
        <p role="status" className="mt-1 text-sm text-muted-foreground">
          The set-up in your terminal deletes the earlier data now, and starts Madison again, empty. In a minute or two, reload this page
          and log in again.
        </p>
        <Button type="button" size="sm" variant="outline" className="mt-3" onClick={() => window.location.reload()}>
          Reload
        </Button>
      </Card>
    );
  }

  return (
    <Card padding="md" role="group" aria-label="Earlier data">
      <div className="space-y-3">
        <div>
          <h2 className="type-section-title">Data of your earlier Madison</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Madison found the data of an earlier Madison on this computer, and kept it: its chats, reports and rules are here.
          </p>
        </div>
        {problem ? <Callout tone="danger">{problem}</Callout> : null}
        {!setupWaits ? (
          <div className="space-y-2 text-sm">
            <p className="text-foreground">
              It stays. To start fresh instead, run this in a terminal, in the folder of Madison. It says what it deletes and asks you to
              confirm:
            </p>
            <code className="block w-fit max-w-full overflow-x-auto rounded-sm bg-muted px-2 py-1 font-mono text-xs">{FRESH_COMMAND}</code>
            <Button type="button" size="sm" variant="outline" disabled={keeping} onClick={() => void keep()}>
              {keeping ? 'Saving…' : 'OK, keep it'}
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={keeping} onClick={() => void keep()}>
              {keeping ? 'Saving…' : 'Keep it'}
            </Button>
            <Button type="button" size="sm" variant="ghost-danger" disabled={keeping} onClick={() => setAsksFresh(true)}>
              Start fresh
            </Button>
            <FreshConfirm
              open={asksFresh}
              onOpenChange={setAsksFresh}
              onDone={(state) => {
                setAsksFresh(false);
                show(state);
              }}
            />
          </div>
        )}
      </div>
    </Card>
  );
}

/** Over the open app (a Madison that was set up before): the same card, until the person chose to keep it. */
export function EarlierDataOverApp() {
  const { data: setup } = useSetup();
  if (!setup?.earlierData || setup.earlierData.choice === 'keep') return null;
  return (
    <div className="mb-3">
      <EarlierData earlierData={setup.earlierData} />
    </div>
  );
}
