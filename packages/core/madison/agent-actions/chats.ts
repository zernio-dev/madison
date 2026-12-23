import { z } from 'zod';
import { newDatabaseId } from '../../api/database-id';
import { ApiError } from '../../api/errors';
import { ErrorCodes } from '../../api/error-codes';
import { getDb } from '@madison/core/db';
import { CHAT_MESSAGE_MAX_LENGTH, chatPermissionModeSchema } from '../chat/contract';
import { createChatSession } from '../chat/create-session';
import { removeChatSession } from '../chat/edit-session';
import { sendChatMessage } from '../chat/send-message';
import { DELETED_CHAT_DAYS } from '../config';
import { findChatSession } from '../repositories/chat.repository';
import { type AgentActionHandler, agentObjectId, parseAgentInput } from './contract';

/**
 * How long launch_chat may take to open the chat and send its first message, from the start of the call. Past it, the
 * first message counts as failed: the chat goes to Deleted (about 20 s more) and the error names it, all before the
 * agent-actions route's own limit (maxDuration 120 s) would cut the call with no word about the chat.
 */
const LAUNCH_DEADLINE_MS = 90_000;

const noAnswer = (ms: number) => new Error(`no answer within ${ms / 1000} s`);

/** Rejects `task` when it has not settled `ms` after `from`; the task itself goes on, but its answer no longer counts. */
async function beforeDeadline<T>(task: Promise<T>, { from, ms }: { from: number; ms: number }): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(noAnswer(ms)), Math.max(0, from + ms - Date.now()));
  });
  try {
    return await Promise.race([task, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Where staff open a chat in the web app. */
const chatLink = (sessionId: string) => `/chat?conversation=${sessionId}`;

/** The fields of the staff "new chat" form (`POST /api/chat/sessions`) that Madison may set, and the first message. */
const launchInputSchema = z
  .object({
    message: z
      .string()
      .max(CHAT_MESSAGE_MAX_LENGTH)
      .refine((text) => text.trim().length > 0, { error: 'A message needs text' }),
    title: z.string().trim().min(1).max(200).optional(),
    permissionMode: chatPermissionModeSchema.optional().default('default'),
  })
  .strict();

/**
 * A first message that failed leaves a chat staff did not ask for: it goes to Deleted (restorable, as any delete), and
 * the error names it, so the refused audit line and the agent both know it was opened. The original status stays: a
 * 5xx still tells the agent the message may have been sent.
 */
async function abandonChat({
  workspaceId,
  sessionId,
  error,
}: {
  workspaceId: string;
  sessionId: string;
  error: unknown;
}): Promise<ApiError> {
  const reason = error instanceof Error ? error.message : String(error);
  // False: it is not in the chat list any more, as when a person deleted it meanwhile.
  const where = await removeChatSession({ workspaceId, sessionId }).then(
    (moved) => (moved ? 'it was moved to Deleted' : 'it was deleted already'),
    () => 'it could not be moved to Deleted, so it is still in the chat list',
  );
  const status = error instanceof ApiError ? error.status : 500;
  return new ApiError({
    code: error instanceof ApiError ? error.code : ErrorCodes.INTERNAL_ERROR,
    status,
    message: `The new chat ${sessionId} was opened, but its first message failed (${reason}); ${where}.`,
  });
}

/**
 * Opens a new chat for the staff member the agent acts for and sends its first message as theirs, as the staff UI does
 * with "New chat" and the composer (`createChatSession`, then `sendChatMessage`). The new chat then runs on its own; this
 * chat does not wait for its answer.
 */
export const launchChat: AgentActionHandler = async ({ caller, input }) => {
  const { message, title, permissionMode } = parseAgentInput(launchInputSchema, input);
  const { workspaceId, staffEmail } = caller;
  const limit = { from: Date.now(), ms: caller.launchMs ?? LAUNCH_DEADLINE_MS };
  const session = await createChatSession({ workspaceId, userEmail: staffEmail, permissionMode, title });
  const givenUp = new AbortController();
  let sent: Awaited<ReturnType<typeof sendChatMessage>>;
  try {
    // A send that starts now could still run in the chat after its delete.
    if (Date.now() >= limit.from + limit.ms) throw noAnswer(limit.ms);
    sent = await beforeDeadline(
      sendChatMessage({
        workspaceId,
        sessionId: session.id,
        messageId: newDatabaseId(),
        text: message,
        images: [],
        userEmail: staffEmail,
        later: caller.later,
        signal: givenUp.signal,
      }),
      limit,
    );
  } catch (error) {
    givenUp.abort();
    throw await abandonChat({ workspaceId, sessionId: session.id, error });
  }
  if (!sent)
    throw new ApiError({
      code: ErrorCodes.RESOURCE_NOT_FOUND,
      status: 404,
      message: `The new chat ${session.id} was opened but is gone before its first message was sent`,
    });
  return {
    result: {
      sessionId: session.id,
      link: chatLink(session.id),
      owner: staffEmail,
      permissionMode,
      title: title ?? null,
      messageSeq: sent.seq,
    },
    change: { target: `chat/${session.id}`, before: null, after: { owner: staffEmail, permissionMode, title: title ?? null, message } },
  };
};

const deleteChatSchema = z.object({ sessionId: agentObjectId('sessionId') }).strict();

const chatNotFound = () =>
  new ApiError({
    code: ErrorCodes.RESOURCE_NOT_FOUND,
    status: 404,
    message: 'No such chat, or it is already in Deleted',
    param: 'sessionId',
  });

/**
 * Moves a chat to Deleted, as the staff UI's delete does without "delete for good" (`removeChatSession`): it stays there
 * `DELETED_CHAT_DAYS` days and staff can restore it. Never a delete for good. Not the chat the agent is running in: that
 * would close the session mid-turn.
 */
export const deleteChat: AgentActionHandler = async ({ caller, input }) => {
  const { sessionId } = parseAgentInput(deleteChatSchema, input);
  const { workspaceId } = caller;
  if (sessionId === caller.sessionId) {
    throw new ApiError({
      code: ErrorCodes.INVALID_RESOURCE_STATE,
      status: 409,
      message: 'Madison cannot delete the chat she is running in; staff can delete it from the chat list',
      param: 'sessionId',
    });
  }
  const chat = await findChatSession(getDb(), { workspaceId, sessionId });
  if (!chat) throw chatNotFound();
  if (!(await removeChatSession({ workspaceId, sessionId }))) throw chatNotFound();
  return {
    result: {
      sessionId,
      deleted: true,
      restorableForDays: DELETED_CHAT_DAYS,
      note: `The chat is in Deleted for ${DELETED_CHAT_DAYS} days; staff can restore it from there.`,
    },
    change: {
      target: `chat/${sessionId}`,
      before: { title: chat.title, owner: chat.userEmail, deletedAt: null },
      after: { deleted: true },
    },
  };
};
