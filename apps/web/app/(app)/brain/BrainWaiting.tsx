'use client';

import { useRef } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { withLocalMoments } from '@madison/core/limits/retry-time';
import { ownerText } from '@madison/errors';

import { NoticeBar } from '@/components/shell/NoticeBar';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/sonner';
import { useWait } from '@/hooks/use-wait';

import { NoModelGiven, useModelNeed } from '../model-provider/model-need';
import { brainRunQuery, failureOf, NOT_FINISHED, runAgain } from '../setup/brain-run';
import { SETUP_KEY, useSetup } from '../setup/use-setup';

const WORKS: readonly string[] = ['queued', 'running', 'waiting'];
/** The files of a build come after its end, and its start after the press: the bar looks on for so long. */
const LOOKS_ON_MS = 60_000;

/** "Try again" on a build that failed: Madison goes on with it in the background, and the bar goes away. */
function TryAgain({ id, onStarted }: { id: string; onStarted: () => void }) {
  const queryClient = useQueryClient();
  const { withModel } = useModelNeed();
  const { waiting, run } = useWait();
  const again = () =>
    run(async () => {
      try {
        await withModel(() => runAgain(id));
      } catch (error) {
        if (!(error instanceof NoModelGiven)) toast.error('Madison did not start again', { description: (error as Error).message });
        return;
      }
      onStarted();
      toast.success('Madison is building your brain.');
      await queryClient.invalidateQueries({ queryKey: SETUP_KEY });
      await queryClient.invalidateQueries({ queryKey: brainRunQuery(id).queryKey });
    }, '');
  return (
    <Button size="sm" variant="outline" onClick={() => void again()} loading={waiting}>
      {waiting ? 'Starting…' : 'Try again'}
    </Button>
  );
}

/**
 * What a build that the set-up started left behind. Files that nobody published: the chat of the build publishes them. A build that
 * failed, while the brain has no more than the example (`starter`) or files of it wait: why, and Try again for a person who does the
 * set-up (`mayBuild`), who is an owner.
 */
export function BrainWaiting({ starter, mayBuild }: { starter: boolean; mayBuild: boolean }) {
  const { data: setup } = useSetup();
  const id = setup?.story?.brainRun ?? null;
  const worked = useRef(0);
  const works = () => void (worked.current = Date.now());
  const { data: run } = useQuery({
    ...brainRunQuery(id ?? ''),
    enabled: id !== null,
    // While Madison works on it: its files, or why it failed, come to the page by themselves.
    refetchInterval: ({ state: { data } }) => {
      if (data && WORKS.includes(data.status)) works();
      return Date.now() - worked.current < LOOKS_ON_MS ? 10_000 : false;
    },
  });
  const files = run?.status === 'idle' ? run.staged.length : 0;
  // Also after a part of its files was published: the brain can miss the rest.
  const partly = setup?.story?.steps.some(({ id: step, outcome }) => step === 'brain' && outcome === 'running') === true;
  const missing = starter || partly || files > 0;
  const stopped = missing && run?.status === 'idle' && run.end?.stopped === true;
  const failure = missing ? failureOf(run) : null;
  if (!id || (files === 0 && !failure && !stopped)) return null;
  const waiting = files === 1 ? '1 brain file waits to be published.' : `${files} brain files wait to be published.`;
  return (
    <NoticeBar
      tone={failure || stopped ? 'neutral' : 'info'}
      title={failure ? NOT_FINISHED : stopped ? run.end!.text : waiting}
      action={
        <>
          <Button asChild size="sm" variant="outline">
            <Link href={`/chat?conversation=${id}`}>Open the chat</Link>
          </Button>
          {(failure || stopped) && mayBuild ? <TryAgain id={id} onStarted={works} /> : null}
        </>
      }
    >
      {[failure ? withLocalMoments(mayBuild ? ownerText(failure) : failure) : '', (failure || stopped) && files > 0 ? waiting : '']
        .filter(Boolean)
        .join(' ') || null}
    </NoticeBar>
  );
}
