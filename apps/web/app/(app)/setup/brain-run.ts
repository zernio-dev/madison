import { leaveWhenSignedOut } from '@/libs/auth/signed-out';
import { failedRequest } from '@/libs/failed-request';
import { timedFetch } from '@/libs/timed-fetch';

import type { StagedFile as ChatStagedFile } from '../chat/transcript';

/** A brain file that the website run staged: its path and what was done to it. An empty `diff`: the server did not read its text. */
export type StagedFile = ChatStagedFile;
/** `version`: of the staged set, for the decision. `end`: the run's last words, which say why one that is over has no file. */
export type BrainRun = { status: string; staged: StagedFile[]; version?: string | null; end?: { text: string; error: boolean } | null };

/** The state of a website run and the brain files it staged; null when its chat is gone. */
async function runState(id: string): Promise<BrainRun | null> {
  const response = await timedFetch(`/api/setup/brain/${id}`, { cache: 'no-store' });
  if (response.status === 404) return null;
  leaveWhenSignedOut(response);
  if (!response.ok) throw new Error((await failedRequest(response)).message);
  return (await response.json()) as BrainRun;
}

export const brainRunQuery = (id: string) => ({ queryKey: ['madison-setup-brain-run', id], queryFn: () => runState(id), retry: false });
