import { withStaffWorkspace } from '@/libs/auth';
import { isCloudMode } from '@/libs/auth/cloud-staff';

import { ZernioConnectNotice } from '../settings/ZernioLoginField';
import { RulesView } from './RulesView';

export const metadata = { title: 'Rules' };

/** The ad rules that people made, the form for a new one, the changes that wait for approval, and the log of changes. */
export default async function RulesPage() {
  // Every page checks, not only the layout: a client-side move between app pages re-renders the page, not the layout. In a
  // hosted Madison its workspace is open in the callback (withStaffWorkspace).
  return withStaffWorkspace(async () => (
    <>
      {isCloudMode() ? <ZernioConnectNotice /> : null}
      <RulesView />
    </>
  ));
}
