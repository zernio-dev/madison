'use client';

import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { WaitStatus } from '@/components/ui/wait-status';
import { usePageRuns } from '@/hooks/use-page-runs';
import { deleteWorkspaceHere } from '@/libs/delete-workspace';

const STOPPED = 'The delete stopped again before the end. Wait a minute, then try again.';

/** Runs the delete of a half-deleted workspace again. The name was typed when it started, so it is not asked again. */
export function FinishDelete({ workspaceId, name }: { workspaceId: string; name: string }) {
  const [busy, setBusy] = useState(false);
  const runs = usePageRuns();
  const [problem, setProblem] = useState<string | null>(null);
  const finish = async () => {
    setBusy(true);
    setProblem(null);
    const failed = (message: string) => {
      setProblem(message);
      setBusy(false);
    };
    try {
      // When it works, it leaves this page: the button stays busy until then.
      await deleteWorkspaceHere(workspaceId, () => failed(STOPPED));
    } catch (error) {
      failed(error instanceof Error ? error.message : STOPPED);
    }
  };
  return (
    <>
      <h1 className="text-2xl font-medium tracking-tight text-foreground">The delete is not finished</h1>
      <p className="mt-3 text-base text-muted-foreground [overflow-wrap:anywhere]">
        The delete of <span className="text-foreground">{name}</span> has not come to its end. Nobody can open this workspace any more.
        There is no undo.
      </p>
      {problem ? (
        <Callout tone="danger" className="mt-6 text-left">
          {problem}
        </Callout>
      ) : null}
      <Button
        type="button"
        variant="destructive"
        className="mt-8 h-11 w-full text-base"
        loading={busy}
        disabled={busy || !runs}
        aria-busy={busy || !runs || undefined}
        onClick={() => void finish()}
      >
        Finish the delete
      </Button>
      {busy ? <WaitStatus text="Madison deletes the rest. Keep this page open." className="mt-3" /> : null}
    </>
  );
}
