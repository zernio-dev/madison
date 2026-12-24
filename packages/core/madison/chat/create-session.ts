import { getDb } from '@madison/core/db';
import { ApiError } from '../../api/errors';
import { ErrorCodes } from '../../api/error-codes';
import { windowEnd, windowKey } from '../../limits/counters';
import { PgLimitsRepository } from '../../limits/pg';
import { effectiveCaps, readCaps } from '../../limits/policy';
import { momentText } from '../../limits/retry-time';
import { cloudMode } from '../install-mode';
import { countNewChatSessions, deleteChatSession, insertChatSession } from '../repositories/chat.repository';
import { requireModel } from '../services/require-model';
import { agentBackend } from './agent-backend';
import type { ChatSession } from './contract';
import { toChatSession } from './map-rows';

/** The new chats of a hosted workspace in a day (UTC, as its messages), or as many as its messages of a day when staff allow it more of these. The scheduler's runs are not held back. */
const NEW_CHATS_A_DAY = 300;

async function requireRoomForChat(workspaceId: string): Promise<void> {
  const now = new Date();
  const since = new Date(windowKey('day', now));
  const started = await countNewChatSessions(getDb(), { workspaceId, since });
  if (started < NEW_CHATS_A_DAY) return;
  const own = await new PgLimitsRepository(getDb()).read(workspaceId);
  const most = Math.max(NEW_CHATS_A_DAY, effectiveCaps(readCaps(process.env), own?.overrides ?? {}).turnsPerDay);
  if (started < most) return;
  throw new ApiError({
    code: ErrorCodes.USAGE_LIMIT_REACHED,
    status: 429,
    message: `This workspace reached its limit of ${most.toLocaleString('en-US')} new chats a day. It starts again at ${momentText(windowEnd('day', now))}.`,
  });
}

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
  await requireModel({ workspaceId });
  if (cloudMode()) await requireRoomForChat(workspaceId);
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
