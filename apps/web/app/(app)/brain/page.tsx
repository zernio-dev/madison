import { withStaffWorkspace } from '@/libs/auth';
import { hasCloudBrainStore } from '@madison/core/madison/brain/store';

import { isCloudMode } from '@/libs/auth/cloud-staff';
import { doesSetup } from '@/libs/setup/first-run';
import { isSelfHosted } from '@/libs/setup/self-hosted';

import { isDemo, type SearchParams } from '../legacy-view';
import { BrainView } from './BrainView';

export const metadata = { title: 'Brain' };

/**
 * Madison's knowledge base as a map. `?view=storage` opens what it takes of its limit (the cloud). `?demo=1` draws a made-up brain without madison-agentd. A self-hosted Madison has Export and
 * Import of the company brain too, and so has the cloud (the workspace's files in R2); the hosted one does not.
 */
export default async function BrainPage(props: { searchParams: Promise<SearchParams> }) {
  // Every page checks, not only the layout: a client-side move between app pages re-renders the page, not the layout. In a
  // hosted Madison its workspace is open in the callback (withStaffWorkspace).
  return withStaffWorkspace(async (staff) => {
    const searchParams = await props.searchParams;
    const demo = isDemo(searchParams, staff);
    return (
      <BrainView
        demo={demo}
        transfer={!demo && (isSelfHosted() || hasCloudBrainStore())}
        cloud={isCloudMode() || hasCloudBrainStore()}
        openStorage={searchParams.view === 'storage'}
        mayBuild={!demo && (await doesSetup(staff))}
      />
    );
  });
}
