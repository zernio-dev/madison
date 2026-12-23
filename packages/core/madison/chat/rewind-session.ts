import { getDb } from '@madison/core/db';
import { findChatSession } from '../repositories/chat.repository';
import { agentBackend } from './agent-backend';

/**
 * Takes a chat back to just before one of its messages, to send it again edited. Null when the workspace has no such
 * chat: its agent is not asked. The transcript learns of the cut from the `session.rewound` event.
 */
export async function rewindChatSession({
  workspaceId,
  sessionId,
  messageId,
}: {
  workspaceId: string;
  sessionId: string;
  messageId: string;
}): Promise<{ seq: number } | null> {
  const db = getDb();
  if (!(await findChatSession(db, { workspaceId, sessionId }))) return null;
  return agentBackend().rewind({ sessionId, messageId });
}
