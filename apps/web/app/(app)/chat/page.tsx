import { customMcpOn } from '@madison/core/madison';

import { withStaffWorkspace } from '@/libs/auth';
import { isCloudMode } from '@/libs/auth/cloud-staff';
import { isChatOfSetup } from '@/libs/setup/build-chat';
import { waitsForSetup } from '@/libs/setup/setup-gate';

import { isDemo, type SearchParams } from '../legacy-view';
import { ChatReportDemo } from './ChatReportDemo';
import { ChatView } from './ChatView';

export const metadata = { title: 'Chat' };

/**
 * The chat. `?ask=` opens a draft from Monitoring's "Ask Madison"; `?demo=1` shows a made-up conversation with a report. Until the
 * set-up is finished only the conversation that builds the brain opens, alone.
 */
export default async function ChatPage(props: { searchParams: Promise<SearchParams> }) {
  // Every page checks, not only the layout: a client-side move between app pages re-renders the page, not the layout. In a
  // hosted Madison its workspace is open in the callback (withStaffWorkspace).
  return withStaffWorkspace(
    async (staff) =>
      isDemo(await props.searchParams, staff) ? (
        <ChatReportDemo />
      ) : (
        <ChatView
          userId={staff.userId}
          userEmail={staff.email}
          cloud={isCloudMode()}
          ofSetup={await waitsForSetup()}
          ownMcp={customMcpOn()}
        />
      ),
    { duringSetup: async (staff) => isChatOfSetup(staff, (await props.searchParams).conversation) },
  );
}
