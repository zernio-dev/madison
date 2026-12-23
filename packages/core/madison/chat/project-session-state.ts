import { z } from 'zod';
import { MADISON_CHAT_SESSION_STATUSES } from '../../db/schema/madison-chat-sessions';
import type { ChatSessionState } from '../repositories/chat.repository';
import { chatPermissionModeSchema, type AgentEvent } from './contract';

const PROJECTIONS: Record<string, z.ZodType<ChatSessionState>> = {
  'session.init': z.object({ sdkSessionId: z.string(), model: z.string().nullable(), permissionMode: chatPermissionModeSchema }),
  'mode.changed': z.object({ permissionMode: chatPermissionModeSchema }),
  'session.status': z.object({ status: z.enum(MADISON_CHAT_SESSION_STATUSES) }),
};

/**
 * The session columns a batch of events leaves behind, later events winning. A payload that does not match
 * the contract projects nothing: the event is still stored, and a value the table's checks reject would
 * otherwise fail the whole batch and have madison-agentd resend it forever.
 */
export function projectSessionState(events: AgentEvent[]): ChatSessionState {
  const state: ChatSessionState = {};
  for (const event of [...events].sort((a, b) => a.seq - b.seq)) {
    const parsed = PROJECTIONS[event.type]?.safeParse(event.payload);
    if (parsed?.success) Object.assign(state, parsed.data);
  }
  return state;
}
