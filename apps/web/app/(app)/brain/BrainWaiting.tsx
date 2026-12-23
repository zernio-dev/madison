'use client';

import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';

import { Button } from '@/components/ui/button';
import { NoticeBar } from '@/components/shell/NoticeBar';

import { brainRunQuery } from '../setup/brain-run';
import { useSetup } from '../setup/use-setup';

/** The files of a build that the person left without publishing (the set-up's Brain step): the chat of the build publishes them. */
export function BrainWaiting() {
  const { data: setup } = useSetup();
  const id = setup?.story?.brainRun ?? null;
  const { data: run } = useQuery({ ...brainRunQuery(id ?? ''), enabled: id !== null, refetchInterval: false });
  const files = run?.status === 'idle' ? run.staged.length : 0;
  if (!id || files === 0) return null;
  return (
    <NoticeBar
      tone="info"
      title={files === 1 ? '1 brain file waits to be published.' : `${files} brain files wait to be published.`}
      action={
        <Button asChild size="sm" variant="outline">
          <Link href={`/chat?conversation=${id}`}>Open the chat</Link>
        </Button>
      }
    />
  );
}
