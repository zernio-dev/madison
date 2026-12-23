import { getDb } from '@madison/core/db';
import { deleteChatSession, insertChatSession } from '../repositories/chat.repository';
import { agentBackend } from './agent-backend';
import type { ChatSession } from './contract';
import { toChatSession } from './map-rows';

/**
 * The row exists before madison-agentd hears of the session: its first callback would otherwise meet a 404 and drop the backlog.
 * In the cloud the workspace object learns the chat at its first message (agent-backend.ts).
 */
export async function createChatSession({
  workspaceId,
  userEmail,
  permissionMode,
  model,
  title,
  routine,
}: {
  workspaceId: string;
  userEmail: string;
  permissionMode: ChatSession['permissionMode'];
  model?: string;
  /** Given, the first message does not name the chat; a routine names its chat after itself. */
  title?: string;
  /** The routine whose run opens the chat. */
  routine?: { id: string; name: string };
}): Promise<ChatSession> {
  const db = getDb();
  const row = await insertChatSession(db, {
    workspaceId,
    userEmail,
    permissionMode,
    model: model ?? null,
    title: title ?? null,
    routineId: routine?.id ?? null,
  });
  try {
    await agentBackend().createSession({ id: row.id, userEmail, permissionMode, model });
  } catch (error) {
    await deleteChatSession(db, { workspaceId, sessionId: row.id });
    throw error;
  }
  return toChatSession({ row, routineName: routine?.name ?? null });
}
