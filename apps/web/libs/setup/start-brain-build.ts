import { newDatabaseId } from '@madison/core/api/database-id';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { logger } from '@madison/core/logger';
import { getDb } from '@madison/core/db';
import { agentBackend, createChatSession, replaceBrainRun, saveBrainRun, sendChatMessage } from '@madison/core/madison';
import { deleteChatSession } from '@madison/core/madison/repositories/chat.repository';
import { requireModel } from '@madison/core/madison/services/require-model';
import { hasModel, loginNeeded } from '@madison/core/madison/setup/contract';
import { MODEL_NEEDED } from '@madison/core/madison/setup/model-needed';
import { readModelLogin } from '@madison/core/madison/setup/read-setup';

import { afterAnswer } from '@/libs/api/after-answer';
import type { requireStaffApi } from '@/libs/auth';

import { brainBuildMessage } from './brain-build';

/** The title of the chat that the run opens: the same words as the button of the Brain page. */
const TITLE = 'Build my brain';

/** An answer that says that the message was not taken. With no answer in time, or one that says nothing of it, Madison can be at work. */
const notTaken = (error: unknown): boolean => error instanceof ApiError && (error.status < 500 || error.status === 503);

/**
 * Opens the chat of a brain build and keeps it for the set-up (`story.brainRun`). `brand`: left out when nobody has it any more, and the
 * website says it. `instead`: the chat of a build that failed and cannot go on. The new one takes its place before Madison starts, so two
 * presses at once start one build; the second gets the chat of the first. Refused while Madison has no model, or none that it is logged in to. Gives the chat's id.
 */
export async function startBrainBuild(
  staff: Awaited<ReturnType<typeof requireStaffApi>>,
  { brand, website, instead }: { brand?: string; website: string; instead?: string },
): Promise<string> {
  await requireModel({ workspaceId: staff.workspaceId });
  // The agent service's login, or in the cloud the workspace's model and its key. A read that fails gives no login.
  const state = await readModelLogin();
  // Every runtime reads the website: Claude Code with its own WebFetch (Madison's web_fetch in the cloud), Codex and Gemini with
  // Madison's web_fetch. Each needs its own login: Claude's on a Claude install, Codex's sign-in or a Gemini key on those, and
  // in the cloud the workspace's key of its provider.
  const model = state.model;
  const needed = loginNeeded(state);
  if (!needed && !hasModel(state))
    throw new ApiError({
      code: ErrorCodes.TEMPORARILY_UNAVAILABLE,
      status: 503,
      message: 'Madison could not read which model it has, so the build did not start. Try again.',
    });
  if (needed) {
    const name = model?.runtime === 'codex' ? 'OpenAI (Codex)' : model?.runtime === 'gemini' ? 'Gemini' : 'Claude';
    throw new ApiError({
      code: ErrorCodes.INVALID_RESOURCE_STATE,
      status: 409,
      message: `Madison is not logged in to ${name} now.`,
      // The page opens the panel of the model for it.
      details: { reason: MODEL_NEEDED, provider: null },
    });
  }
  const session = await createChatSession({
    workspaceId: staff.workspaceId,
    userEmail: staff.email,
    permissionMode: 'default',
    title: TITLE,
  });
  const chat = { workspaceId: staff.workspaceId, sessionId: session.id };
  /** Nothing was asked in the new chat, so nobody misses it. */
  const drop = async () => {
    await agentBackend()
      .purgeSession({ sessionId: session.id })
      .catch(() => logger.warn('[setup/brain] the agent keeps a chat that has no message'));
    await deleteChatSession(getDb(), chat);
  };
  if (instead) {
    const kept = await replaceBrainRun(instead, session.id);
    if (kept !== session.id) {
      await drop();
      if (kept) return kept;
      throw new ApiError({
        code: ErrorCodes.INVALID_RESOURCE_STATE,
        status: 409,
        message: 'This build is not the one that Madison keeps now. Reload this page.',
      });
    }
  }
  try {
    const sent = await sendChatMessage({
      ...chat,
      messageId: newDatabaseId(),
      text: brainBuildMessage(brand ? { brand, website } : { website }),
      images: [],
      userEmail: staff.email,
      later: afterAnswer,
    });
    if (!sent) throw new ApiError({ code: ErrorCodes.INTERNAL_ERROR, status: 500, message: 'The chat of the run was not found' });
  } catch (error) {
    // Nothing builds in the new chat: the step shows the old one again, with "Try again".
    if (notTaken(error))
      await (instead ? replaceBrainRun(session.id, instead) : Promise.resolve())
        .then(drop)
        .catch(() => logger.warn('[setup/brain] a chat with no message stays, or the run before is not kept for the set-up page'));
    throw error;
  }
  if (instead) return session.id;
  // The Brain step of every window shows this run, also one that an agent started. The run goes on when this is not stored.
  try {
    await saveBrainRun(session.id, website);
  } catch {
    logger.warn('[setup/brain] the run is not kept for the set-up page');
  }
  return session.id;
}
