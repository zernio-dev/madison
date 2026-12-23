import { redirect } from 'next/navigation';

import { withStaffWorkspace } from '@/libs/auth';
import { isCloudMode } from '@/libs/auth/cloud-staff';
import { hasSetup } from '@/libs/setup/self-hosted';

import { isDemo, legacyViewHref, type SearchParams } from './legacy-view';
import { MadisonDashboard } from './MadisonDashboard';
import { MadisonDemo } from './MadisonDemo';
import { CloudKeysNotice } from './settings/CloudKeysNotice';
import { ZernioConnectNotice } from './settings/ZernioLoginField';
import { AppNotices } from './setup/AppNotices';

export const metadata = { title: 'Monitoring' };

/**
 * Monitoring: Madison's feed, keywords, signals, account changes and runs. `?demo=1` shows a made-up alert and report.
 * A workspace of the cloud also shows a notice while a key that Madison needs is missing (CloudKeysNotice).
 */
export default async function MonitoringPage(props: { searchParams: Promise<SearchParams> }) {
  // Every page checks, not only the layout: a client-side move between app pages re-renders the page, not the layout. In a
  // hosted Madison its workspace is open in the callback (withStaffWorkspace).
  return withStaffWorkspace(async (staff) => {
    const searchParams = await props.searchParams;
    const moved = legacyViewHref(searchParams);
    if (moved) redirect(moved);
    if (isDemo(searchParams, staff)) return <MadisonDemo />;
    if (!hasSetup()) return <MadisonDashboard />;
    return (
      <AppNotices>
        {isCloudMode() ? (
          <>
            <ZernioConnectNotice />
            <CloudKeysNotice />
          </>
        ) : null}
        <MadisonDashboard cloud={isCloudMode()} />
      </AppNotices>
    );
  });
}
