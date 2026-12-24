import { requireStaffApi } from '@/libs/auth';

import { readBuild } from './read-build';

/** Reads whether the build of the brain in a chat failed or was stopped before its end. */
export async function brokeOff(): Promise<(sessionId: string) => Promise<boolean>> {
  const { workspaceId } = await requireStaffApi();
  return async (sessionId) => {
    const end = (await readBuild({ workspaceId, sessionId }))?.end;
    return end?.failed === true || end?.stopped === true;
  };
}
