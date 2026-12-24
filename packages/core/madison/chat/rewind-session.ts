import { getDb } from '@madison/core/db';
import { findChatSession } from '../repositories/chat.repository';
import { requireModel } from '../services/require-model';
import { agentBackend } from './agent-backend';

/**
 * Takes a chat back to just before one of its messages, to send it again edited. Null when the workspace has no such
 * chat: its agent is not asked. `ifNothingDone`: to send the same message once more, only when Madison did nothing for it. With no model nothing is cut: the edited message could not follow (`requireModel`). The transcript learns of the cut from the `session.rewound` event.
 */
export async function rewindChatSession({
  workspaceId,
  sessionId,
  messageId,
  ifNothingDone,
}: {
  workspaceId: string;
  sessionId: string;
  messageId: string;
  ifNothingDone?: boolean;
}): Promise<{ seq: number } | null> {
  const db = getDb();
  if (!(await findChatSession(db, { workspaceId, sessionId }))) return null;
  await requireModel({ workspaceId, sessionId });
  return agentBackend().rewind({ sessionId, messageId, ifNothingDone });
}
