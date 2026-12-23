import { getDb } from '@madison/core/db';
import { findChatTitles } from '@madison/core/madison/repositories/chat.repository';

/** The names of these chats of the workspace, as its list shows them. A deleted chat is left out. */
export async function chatNames({ workspaceId, chatIds }: { workspaceId: string; chatIds: string[] }): Promise<Map<string, string>> {
  const chats = await findChatTitles(getDb(), { workspaceId, sessionIds: [...new Set(chatIds)] });
  return new Map(chats.map(({ id, title }) => [id, title?.trim() || 'New chat']));
}
