import { notFound } from 'next/navigation';

import type { NewWorkspace } from '@madison/core/madison/cloud/new-workspace';

import { SignInFrame } from '@/components/shell/SignInFrame';
import { isCloudAuth } from '@/libs/auth/config';

export const metadata = { title: 'Workspace deleted' };

const LATER: Record<string, string> = {
  tomorrow: 'If you log in again tomorrow or later, you get a new, empty workspace when Madison has room for one.',
  'next-month': 'You used up the free limit of this month, and you can have a new workspace from next month.',
  suspended: 'The workspace was suspended, so you get no new free one.',
  'still-there': 'You get no new free workspace.',
} satisfies Record<Exclude<NewWorkspace, 'now'>, string>;

/**
 * Where the owner of a hosted workspace lands after its delete, signed out (libs/delete-workspace.ts). It reads nothing: the
 * workspace is gone. `?new=`: when the person may have a new one, if not now. `?zernio=`: Zernio did
 * not confirm that Madison's access ended. Other installs have no such page.
 */
export default async function WorkspaceDeletedPage({
  searchParams,
}: {
  searchParams: Promise<{ new?: string | string[]; zernio?: string | string[] }>;
}) {
  if (!isCloudAuth()) notFound();
  const { new: when, zernio } = await searchParams;
  return (
    <SignInFrame page="workspace-deleted">
      <h1 className="text-2xl font-medium tracking-tight text-foreground">Your workspace is deleted</h1>
      <p className="mt-3 text-base text-muted-foreground">
        You are logged out. Rules in Zernio keep running.{' '}
        {typeof when === 'string' && Object.hasOwn(LATER, when)
          ? LATER[when]
          : 'If you log in again, you get a new, empty workspace when Madison has room for one.'}
      </p>
      {zernio === 'check' ? (
        <p className="mt-3 text-base text-foreground">
          Zernio did not confirm that Madison’s access ended: take it away in your Zernio settings too.
        </p>
      ) : null}
      <a
        href="/"
        className="mt-8 inline-flex h-11 w-full items-center justify-center rounded-md border border-input bg-card px-4 text-base font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        Go to login
      </a>
    </SignInFrame>
  );
}
