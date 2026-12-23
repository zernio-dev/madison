import { logger } from '@madison/core/logger';
import { getDb } from '@madison/core/db';
import { replaceChatTitle } from '../repositories/chat.repository';
import { agentBackend } from './agent-backend';

// What a conversation row in the w-64 sidebar shows at text-sm before it truncates.
const TITLE_LENGTH = 30;
const MESSAGE_SAMPLE_LENGTH = 2000;

/** The reply as a title that fits the row, cut at a word; empty when the model gave nothing usable. */
export function fitTitle(reply: string): string {
  const title = reply
    .trim()
    .split('\n')[0]
    .replace(/^["'“”]+|["'“”.]+$/g, '')
    .trim();
  if (title.length <= TITLE_LENGTH) return title;
  const lastSpace = title.lastIndexOf(' ', TITLE_LENGTH);
  return lastSpace > 0 ? title.slice(0, lastSpace) : title.slice(0, TITLE_LENGTH);
}

/**
 * Swaps the first-line `placeholder` for a title that the agent writes with the login or key of the chats. When the agent
 * is down, slow or answers no title, the chat keeps the placeholder; a chat renamed meanwhile keeps its name.
 */
export async function writeChatTitle({
  workspaceId,
  sessionId,
  text,
  placeholder,
}: {
  workspaceId: string;
  sessionId: string;
  text: string;
  placeholder: string;
}): Promise<void> {
  try {
    const title = fitTitle(await agentBackend().writeTitle({ text: text.slice(0, MESSAGE_SAMPLE_LENGTH) }));
    if (title) await replaceChatTitle(getDb(), { workspaceId, sessionId, from: placeholder, to: title });
  } catch (error) {
    logger.warn('[madison/chat] no title from the agent, keeping the first line', { sessionId, error });
  }
}
