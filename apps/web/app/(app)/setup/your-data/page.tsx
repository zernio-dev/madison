import { notFound, redirect } from 'next/navigation';

import { withStaffWorkspace } from '@/libs/auth';
import { isCloudMode } from '@/libs/auth/cloud-staff';
import { waitsForSetup } from '@/libs/setup/setup-gate';
import { readWorkspaceExit } from '@/libs/workspace-exit';

import { YourData } from './YourData';

export const metadata = { title: 'Your data' };

/**
 * The members, the export and the delete of a hosted workspace before its set-up is finished, for an owner: a person who signed up and
 * wants to leave, or to take a member out, does not have to finish it first. After the end they are in Settings, and this address leads there.
 */
export default async function YourDataPage() {
  return withStaffWorkspace(
    async (staff) => {
      if (!isCloudMode()) notFound();
      if (!(await waitsForSetup())) redirect('/settings');
      const exit = await readWorkspaceExit(staff);
      if (!exit) redirect('/setup');
      return <YourData exit={exit} />;
    },
    { duringSetup: true },
  );
}
