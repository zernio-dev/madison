'use client';

import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { ArrowLeft } from '@/components/ui/icons';
import type { WorkspaceExit } from '@/libs/workspace-exit';

import { MembersPanel } from '../../settings/MembersPanel';
import { WorkspaceExitPanel } from '../../settings/WorkspaceExitPanel';

export function YourData({ exit }: { exit: WorkspaceExit }) {
  return (
    <div className="mx-auto w-full max-w-lg space-y-4 py-4">
      <Button asChild size="sm" variant="ghost">
        <Link href="/setup">
          <ArrowLeft aria-hidden /> Back to the set-up
        </Link>
      </Button>
      <MembersPanel canInvite={false} />
      <WorkspaceExitPanel exit={exit} />
    </div>
  );
}
