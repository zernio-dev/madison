import { notFound } from 'next/navigation';

import { withStaffWorkspace } from '@/libs/auth';
import { doesSetup } from '@/libs/setup/first-run';
import { hasSetup } from '@/libs/setup/self-hosted';

import { AdAccountsView } from './AdAccountsView';

export const metadata = { title: 'Ad accounts' };

/** The ad accounts that Madison works on: of a self-hosted Madison, or of the workspace in the cloud. A company's own hosted Madison has no such page. */
export default async function AdAccountsPage() {
  // Every page checks, not only the layout: a client-side move between app pages re-renders the page, not the layout.
  return withStaffWorkspace(async (staff) => {
    if (!hasSetup()) notFound();
    // Who does the set-up may change the ad accounts: the owner. A member reads them.
    return <AdAccountsView canChange={await doesSetup(staff)} />;
  });
}
