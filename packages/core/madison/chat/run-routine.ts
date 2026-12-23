import { getDb } from '@madison/core/db';
import { logger } from '@madison/core/logger';
import { storedRoutineError } from '../stored-errors';
import { claimChatRoutine, findChatRoutine, updateChatRoutine } from '../repositories/chat-routines.repository';
import { findChatSession } from '../repositories/chat.repository';
import type { ChatRoutineDates, ChatSession } from './contract';
import { createChatSession } from './create-session';
import { toChatSession } from './map-rows';
import { buildRoutineMessage, nextRunAt } from './routine-message';
import { routineMessageId } from './routine-message-id';
import { type Later, sendChatMessage } from './send-message';

/**
 * Runs a routine by hand: a new chat named after it, owned by whoever ran it, with the routine's message as its first.
 * `dates` changes the period for this run only. A follow-up runs in its own chat, once. Null when the routine or that chat does not exist.
 */
export async function runChatRoutine({
  workspaceId,
  routineId,
  userEmail,
  dates,
  timeZone,
  later,
}: {
  workspaceId: string;
  routineId: string;
  userEmail: string;
  dates?: ChatRoutineDates;
  /** The runner's zone, for a routine with no schedule to take one from. */
  timeZone?: string;
  later?: Later;
}): Promise<ChatSession | null> {
  const db = getDb();
  const routine = await findChatRoutine(db, { workspaceId, routineId });
  if (!routine) return null;
  const now = new Date();
  const text = buildRoutineMessage({ routine, now, unattended: false, dates, timeZone });
  if (routine.kind === 'followup') {
    const sessionId = routine.threadSessionId;
    const chat = sessionId ? await findChatSession(db, { workspaceId, sessionId }) : null;
    if (!chat) return null;
    // When the send fails, the follow-up stays as it was, so the person can try again: its message id is the same each time.
    await sendChatMessage({ workspaceId, sessionId: chat.id, messageId: routineMessageId(routine), text, images: [], userEmail, later });
    const change = { lastRunAt: now, lastError: null, enabled: false, nextRunAt: null };
    await updateChatRoutine(db, { workspaceId, routineId, change });
    return toChatSession({ row: chat, routineName: null });
  }
  const session = await createChatSession({
    workspaceId,
    userEmail,
    permissionMode: 'default',
    title: routine.name,
    routine: { id: routine.id, name: routine.name },
  });
  try {
    await sendChatMessage({ workspaceId, sessionId: session.id, messageId: routineMessageId(routine), text, images: [], userEmail, later });
  } catch (error) {
    // madison-agentd holds the session once createChatSession returns, so the chat stays, listed under the routine's runs.
    const lastError = storedRoutineError({
      where: `routine ${routineId}: run by hand`,
      error,
      log: (line) => logger.error(line),
      run: 'sent',
    });
    await updateChatRoutine(db, { workspaceId, routineId, change: { lastError } });
    throw error;
  }
  // `lastSessionId` is the scheduler's: it holds the next scheduled run back while that chat is still working.
  // A scheduled run that waits to be tried again is settled by this one: the routine goes on from its next time.
  const next = routine.enabled && routine.schedule ? nextRunAt(routine.schedule, now) : null;
  const change = { lastRunAt: now, lastError: null };
  // Only when nobody changed its schedule during the send.
  const settled =
    next &&
    routine.nextRunAt &&
    routine.nextRunAt < next &&
    (await claimChatRoutine(db, { workspaceId, routineId, dueAt: routine.nextRunAt, nextRunAt: next, change }));
  if (!settled) await updateChatRoutine(db, { workspaceId, routineId, change });
  return session;
}
