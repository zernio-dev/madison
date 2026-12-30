import { getDb } from '@madison/core/db';
import { ApiError } from '../../api/errors';
import { ErrorCodes } from '../../api/error-codes';
import { windowEnd, windowKey } from '../../limits/counters';
import { PgLimitsRepository } from '../../limits/pg';
import { pageStaff } from '../../limits/page-staff';
import { messageRefusal, pausedText } from '@madison/errors/paused';
import { effectiveCaps, readCaps } from '../../limits/policy';
import { cloudMode } from '../install-mode';
import type { ChatModelChoice } from '../providers/chat-models';
import { countNewChatSessions, deleteChatSession, insertChatSession } from '../repositories/chat.repository';
import { requireModel } from '../services/require-model';
import { agentBackend } from './agent-backend';
import type { ChatSession } from './contract';
import { toChatSession } from './map-rows';

/** A hosted workspace can start as many chats in a day (UTC) as it can send messages, and never fewer than this. The scheduler's runs are not held back. */
const NEW_CHATS_A_DAY = 300;

async function requireRoomForChat(workspaceId: string): Promise<void> {
  const now = new Date();
  const since = new Date(windowKey('day', now));
  const started = await countNewChatSessions(getDb(), { workspaceId, since });
  if (started < NEW_CHATS_A_DAY) return;
  const own = await new PgLimitsRepository(getDb()).read(workspaceId);
  const most = Math.max(NEW_CHATS_A_DAY, effectiveCaps(readCaps(process.env), own?.overrides ?? {}).turnsPerDay);
  if (started < most) return;
  await pageStaff(workspaceId, { cap: 'newChatsPerDay', used: started, max: most }, 'day', now);
  throw new ApiError({
    code: ErrorCodes.USAGE_LIMIT_REACHED,
    status: 429,
    message: messageRefusal(pausedText(windowEnd('day', now))),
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
  choice,
  title,
  routine,
}: {
  workspaceId: string;
  userEmail: string;
  permissionMode: ChatSession['permissionMode'];
  /** The provider and the model that the person chose for this chat (`requireNewChatModel` checked it); without it, the workspace's. */
  choice?: ChatModelChoice;
  /** Given, the first message does not name the chat; a routine names its chat after itself. */
  title?: string;
  /** The routine whose run opens the chat. */
  routine?: { id: string; name: string };
}): Promise<ChatSession> {
  // A choice is only of a provider that is connected.
  if (!choice) await requireModel({ workspaceId });
  if (cloudMode()) await requireRoomForChat(workspaceId);
  const db = getDb();
  const row = await insertChatSession(db, {
    workspaceId,
    userEmail,
    permissionMode,
    model: choice?.model ?? null,
    title: title ?? null,
    routineId: routine?.id ?? null,
  });
  try {
    await agentBackend().createSession({ id: row.id, userEmail, permissionMode, choice });
  } catch (error) {
    await deleteChatSession(db, { workspaceId, sessionId: row.id });
    throw error;
  }
  return toChatSession({ row, routineName: routine?.name ?? null });
}
