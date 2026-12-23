import { getDb } from '@madison/core/db';
import { findChatReport } from '../repositories/chat-reports.repository';
import type { ChatReport } from './contract';
import { toChatReport } from './map-rows';

export async function readChatReport({ workspaceId, reportId }: { workspaceId: string; reportId: string }): Promise<ChatReport | null> {
  const row = await findChatReport(getDb(), { workspaceId, reportId });
  return row ? toChatReport(row) : null;
}
