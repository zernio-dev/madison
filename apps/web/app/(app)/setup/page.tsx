import { notFound } from 'next/navigation';

import { getDb } from '@madison/core/db/client';
import { teamHasAnotherWorkspace } from '@madison/core/madison/zernio-login/hosted-login';

import { returnAddress } from '@/libs/addresses';
import { withStaffWorkspace } from '@/libs/auth';
import { isCloudAuth } from '@/libs/auth/config';
import { doesSetup } from '@/libs/setup/first-run';
import { hasSetup } from '@/libs/setup/self-hosted';
import { opensWithoutSetup } from '@/libs/setup/setup-done';
import { waitsForSetup } from '@/libs/setup/setup-gate';

import { MemberSetup } from './MemberSetup';
import { SetupPage } from './SetupPage';
import { TeamIsHere } from './TeamIsHere';

export const metadata = { title: 'Set up' };

const DURING_SETUP = { duringSetup: true };

/**
 * The set-up steps of the product app, as a page of their own: of a self-hosted Madison, or of the workspace in the cloud. The single
 * hosted install with Log in with Zernio has no such page. A member of a cloud workspace, who cannot press the steps, reads who
 * the owner is and what is set (MemberSetup). A person who just signed up, and whose team has a workspace already, reads that first (TeamIsHere). `next`: the page that
 * the person asked for before the set-up was finished, which opens after it.
 */
export default async function SetupRoute({
  searchParams,
}: {
  searchParams: Promise<{ welcome?: string | string[]; zernio?: string | string[]; next?: string | string[] }>;
}) {
  // Every page checks, not only the layout: a client-side move between app pages re-renders the page, not the layout. In a
  // hosted Madison its workspace is open in the callback (withStaffWorkspace).
  return withStaffWorkspace(async (staff) => {
    if (!hasSetup()) notFound();
    const { welcome, zernio, next } = await searchParams;
    const asked = returnAddress(next);
    if (!(await doesSetup(staff))) return <MemberSetup waits={await waitsForSetup()} asked={asked} />;
    const firstRun = !(await opensWithoutSetup());
    // Just made, or in its set-up just connected to another workspace at Zernio than before.
    const isNew = isCloudAuth() && (welcome === 'new' || (zernio === 'stored' && (await waitsForSetup())));
    const { workspaceId } = staff;
    const team = isNew && workspaceId !== undefined && (await teamHasAnotherWorkspace(getDb(), workspaceId).catch(() => false));
    return (
      <>
        {team ? <TeamIsHere /> : null}
        <SetupPage firstRun={firstRun} asked={asked} />
      </>
    );
  }, DURING_SETUP);
}
