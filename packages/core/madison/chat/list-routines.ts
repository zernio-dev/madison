import { getDb } from '@madison/core/db';
import { listChatRoutines as listRoutineRows } from '../repositories/chat-routines.repository';
import type { ChatRoutine } from './contract';
import { toChatRoutine } from './map-rows';

export async function listChatRoutines({ workspaceId }: { workspaceId: string }): Promise<{ items: ChatRoutine[] }> {
  return { items: (await listRoutineRows(getDb(), { workspaceId })).map(toChatRoutine) };
}
