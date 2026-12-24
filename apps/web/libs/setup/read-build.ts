import { getDb } from '@madison/core/db';
import { agentBackend } from '@madison/core/madison';
import { cloudMode } from '@madison/core/madison/install-mode';
import { findChatSession } from '@madison/core/madison/repositories/chat.repository';

type BrainRun = Awaited<ReturnType<ReturnType<typeof agentBackend>['brainRun']>>;

/** The message that starts a build comes within seconds. After this time it was lost on its way. */
const STARTS_WITHIN_MS = 3 * 60_000;

/** The state of the chat that builds the brain; null when the chat is not there. A hosted chat that never got its message did not start. */
export async function readBuild(chat: { workspaceId: string; sessionId: string }): Promise<BrainRun> {
  const run = await agentBackend().brainRun(chat);
  // In a self-hosted Madison `queued` is a chat whose message waits for a free place.
  if (run?.status !== 'queued' || !cloudMode()) return run;
  const session = await findChatSession(getDb(), chat);
  if (!session || Date.now() - session.createdAt.getTime() < STARTS_WITHIN_MS) return run;
  return { ...run, status: 'idle', end: { text: 'The build did not start. Try again.', error: true, failed: true } };
}
