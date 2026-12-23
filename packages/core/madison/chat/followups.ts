import { getDb } from '@madison/core/db';
import { insertChatRoutine, listChatFollowups as listFollowupRows } from '../repositories/chat-routines.repository';
import { findChatSession } from '../repositories/chat.repository';
import type { ChatRoutine } from './contract';
import type { ChatFollowupDraft } from './routine-draft';
import { addWithinRoutineLimit } from './routine-limit';
import { toChatRoutine } from './map-rows';

const FOLLOWUP_NAME = 'Follow-up';
const DEFAULT_NOTE = 'Check how things have moved since the last message in this conversation.';

/** A one-off run that posts into the chat at `at`; null when the chat does not exist. */
export async function createChatFollowup({
  workspaceId,
  sessionId,
  draft,
  userEmail,
}: {
  workspaceId: string;
  sessionId: string;
  draft: ChatFollowupDraft;
  userEmail: string;
}): Promise<ChatRoutine | null> {
  const db = getDb();
  if (!(await findChatSession(db, { workspaceId, sessionId }))) return null;
  const followup = {
    workspaceId,
    name: FOLLOWUP_NAME,
    prompt: draft.note || DEFAULT_NOTE,
    userEmail,
    kind: 'followup' as const,
    thread: 'same' as const,
    threadSessionId: sessionId,
    scope: draft.scope ?? null,
    schedule: { at: draft.at, timeZone: draft.timeZone },
    nextRunAt: new Date(draft.at),
  };
  return toChatRoutine(await addWithinRoutineLimit({ workspaceId, add: (tx) => insertChatRoutine(tx, followup) }));
}

export async function listChatFollowups({
  workspaceId,
  sessionId,
}: {
  workspaceId: string;
  sessionId: string;
}): Promise<{ items: ChatRoutine[] }> {
  return { items: (await listFollowupRows(getDb(), { workspaceId, sessionId })).map(toChatRoutine) };
}
