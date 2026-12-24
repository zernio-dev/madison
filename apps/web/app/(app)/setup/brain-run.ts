import { leaveWhenSignedOut } from '@/libs/auth/signed-out';
import { failedRequest } from '@/libs/failed-request';
import { timedFetch } from '@/libs/timed-fetch';

import type { StagedFile as ChatStagedFile } from '../chat/transcript';
import { postJson } from '../paged-list';

/** A brain file that the website run staged: its path and what was done to it. An empty `diff`: the server did not read its text. */
export type StagedFile = ChatStagedFile;
/** `version`: of the staged set, for the decision. `end`: the run's last words, which say why one that is over has no file, or did not finish. */
export type BrainRun = {
  status: string;
  staged: StagedFile[];
  version?: string | null;
  end?: { text: string; error: boolean; failed?: boolean; stopped?: boolean } | null;
};

/** Why the run did not finish; null while it works, or when it ended well. */
export const failureOf = (run: BrainRun | null | undefined): string | null =>
  run?.status === 'idle' && run.end?.failed ? run.end.text : null;

/**
 * What the build leaves to the step: `reading` before its state is known, `works`, `files` that wait for Publish, or `ended`: it failed, was
 * stopped, wrote nothing, or its files are discarded.
 */
export type BuildState = 'reading' | 'works' | 'files' | 'ended';

export const NOT_FINISHED = 'Madison could not finish your brain.';

/** Has Madison go on with a run that failed. Gives its chat, which is a new one when the old one cannot go on. */
export async function runAgain(id: string): Promise<string> {
  const { sessionId } = await postJson<{ sessionId: string }>(
    `/api/setup/brain/${id}`,
    {},
    { next: 'The build can still start: look in the chat before you try again.' },
  );
  return sessionId;
}

/** The state of a website run and the brain files it staged; null when its chat is gone. */
async function runState(id: string): Promise<BrainRun | null> {
  const response = await timedFetch(`/api/setup/brain/${id}`, { cache: 'no-store' });
  if (response.status === 404) return null;
  leaveWhenSignedOut(response);
  if (!response.ok) throw new Error((await failedRequest(response)).message);
  return (await response.json()) as BrainRun;
}

export const brainRunQuery = (id: string) => ({ queryKey: ['madison-setup-brain-run', id], queryFn: () => runState(id), retry: false });
