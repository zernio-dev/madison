import { getDb } from '@madison/core/db';
import { findChatSession, updateChatSession } from '../repositories/chat.repository';
import { agentBackend } from './agent-backend';
import type { ChatSession } from './contract';

/** Null when the workspace has no such chat: its agent is not asked. */
export async function setChatMode({
  workspaceId,
  sessionId,
  permissionMode,
}: {
  workspaceId: string;
  sessionId: string;
  permissionMode: ChatSession['permissionMode'];
}): Promise<{ permissionMode: ChatSession['permissionMode'] } | null> {
  const db = getDb();
  if (!(await findChatSession(db, { workspaceId, sessionId }))) return null;
  const mode = await agentBackend().setMode({ sessionId, permissionMode });
  await updateChatSession(db, { workspaceId, sessionId, state: { permissionMode: mode } });
  return { permissionMode: mode };
}
