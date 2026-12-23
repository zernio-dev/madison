import { and, eq, inArray, sql } from 'drizzle-orm';
import { logger } from '@madison/core/logger';
import { madisonAgentJobs } from '../../db/schema/madison-agent-jobs';
import { madisonChatSessions } from '../../db/schema/madison-chat-sessions';
import { madisonSecrets } from '../../db/schema/madison-secrets';
import { madisonState } from '../../db/schema/madison-state';
import type { MadisonDb } from '../types';
import type { CloudProvider } from './cloud-keys-contract';
import { STORY_ROW } from './story';

/** The row of each provider's key that a person typed in the app (secrets/anthropic-key.ts, provider-key.ts, workspace-key.ts). */
export const KEY_ROW = { claude: 'anthropic-api-key', codex: 'openai-api-key', gemini: 'gemini-api-key' } as const satisfies Record<
  CloudProvider,
  string
>;

/**
 * Whether this self-hosted Madison ever had a model: a key that is stored (also one that no longer opens), a chat, a review that came back, or a set-up whose step of the model was finished
 * (older versions had one). With such a sign a missing login was lost, and a person must hear of it. Without one nobody gave Madison a
 * model yet. A read that fails counts as yes: nothing goes quiet by mistake.
 */
export async function hadModel(getDb: () => MadisonDb, workspaceId: string): Promise<boolean> {
  try {
    const db = getDb();
    const [keys, chats, reviews, story] = await Promise.all([
      db
        .select({ id: madisonSecrets.name })
        .from(madisonSecrets)
        .where(and(eq(madisonSecrets.workspaceId, workspaceId), inArray(madisonSecrets.name, Object.values(KEY_ROW))))
        .limit(1),
      db.select({ id: madisonChatSessions.id }).from(madisonChatSessions).where(eq(madisonChatSessions.workspaceId, workspaceId)).limit(1),
      db
        .select({ id: madisonAgentJobs.id })
        .from(madisonAgentJobs)
        .where(and(eq(madisonAgentJobs.workspaceId, workspaceId), eq(madisonAgentJobs.status, 'succeeded')))
        .limit(1),
      db
        .select({ id: madisonState.customerId })
        .from(madisonState)
        .where(
          and(
            eq(madisonState.workspaceId, workspaceId),
            eq(madisonState.customerId, STORY_ROW),
            sql`${madisonState.pendingFindings} ->> 'claude' = 'done'`,
          ),
        )
        .limit(1),
    ]);
    return keys.length + chats.length + reviews.length + story.length > 0;
  } catch (error) {
    logger.warn('[madison/setup] not known whether this Madison had a model', { error: error instanceof Error ? error.name : 'unknown' });
    return true;
  }
}
