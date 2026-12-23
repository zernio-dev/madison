import { notFound } from 'next/navigation';

import { SignInFrame } from '@/components/shell/SignInFrame';
import { requireStaff, unfinishedDeleteOfRequest } from '@/libs/auth';
import { isCloudAuth } from '@/libs/auth/config';

import { FinishDelete } from './FinishDelete';

export const metadata = { title: 'Delete workspace' };

/**
 * The owner of a hosted workspace whose delete stopped halfway (packages/core/madison/workspace-exit/delete.ts): the app does not
 * open that workspace any more, so every page of the app and each new sign-in leads here, and here they finish it. Settings also
 * sends a delete with no clear answer here: a workspace that is still open says so. Other installs have no such page.
 */
export default async function DeleteWorkspacePage() {
  if (!isCloudAuth()) notFound();
  const unfinished = await unfinishedDeleteOfRequest();
  if (unfinished)
    return (
      <SignInFrame page="delete-workspace">
        <FinishDelete workspaceId={unfinished.workspaceId} name={unfinished.name} />
      </SignInFrame>
    );
  // The gate of the app: it sends a person with no open workspace to the page that says why.
  await requireStaff();
  return (
    <SignInFrame page="delete-workspace">
      <h1 className="text-2xl font-medium tracking-tight text-foreground">Your workspace is not deleted</h1>
      <p className="mt-3 text-base text-muted-foreground">The delete did not start, and all your data is there.</p>
      <a
        href="/settings"
        className="mt-8 inline-flex h-11 w-full items-center justify-center rounded-md border border-input bg-card px-4 text-base font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        Back to Settings
      </a>
    </SignInFrame>
  );
}
