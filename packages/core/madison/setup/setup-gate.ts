import { and, eq, ne, notExists, or } from 'drizzle-orm';
import { getDb } from '../../db';
import { madisonChatSessions } from '../../db/schema/madison-chat-sessions';
import { madisonSecrets } from '../../db/schema/madison-secrets';
import { madisonState } from '../../db/schema/madison-state';
import { madisonSweeps } from '../../db/schema/madison-sweeps';
import { zernioApiKey } from '../../zernio-api';
import { activeWorkspaceId } from '../active-workspace';
import { MODEL_CHOICE_ROW } from '../secrets/provider-key';
import { adoptedAfter, SETUP_DONE } from './setup-done';
import { keepFirst } from './setup-story';
import { STORY_ROW } from './story';

type Settings = Record<string, string | undefined>;

/** The key of the decision about a workspace with no mark, in the stored map of the story. */
const GATE = 'gate';

/**
 * Whether a workspace with no mark was used before the app waited for the end of the set-up: it has a key or a Zernio login, and a
 * check or a chat. Asked once for each workspace: later a check says nothing, because it starts by itself once an ad account is chosen.
 * What is from before the cloud adopted the workspace from an older Madison does not count: its owner chooses the ad accounts again.
 */
async function inUse(settings: Settings): Promise<boolean> {
  const workspaceId = activeWorkspaceId();
  const db = getDb();
  const [secrets, checks, chats] = await Promise.all([
    db
      .select({ name: madisonSecrets.name })
      .from(madisonSecrets)
      .where(and(eq(madisonSecrets.workspaceId, workspaceId), ne(madisonSecrets.name, MODEL_CHOICE_ROW)))
      .limit(1),
    db
      .select({ id: madisonSweeps.id })
      .from(madisonSweeps)
      .where(and(eq(madisonSweeps.workspaceId, workspaceId), notExists(adoptedAfter(madisonSweeps.createdAt))))
      .limit(1),
    db
      .select({ id: madisonChatSessions.id })
      .from(madisonChatSessions)
      .where(and(eq(madisonChatSessions.workspaceId, workspaceId), notExists(adoptedAfter(madisonChatSessions.createdAt))))
      .limit(1),
  ]);
  return (secrets.length > 0 || Boolean(zernioApiKey(settings))) && checks.length + chats.length > 0;
}

/**
 * Whether the app is open for this workspace: a person pressed the end of the set-up, or the workspace was in use before the app waited
 * for that. The second is decided at the first look and stored, and the first of two looks at once decides for both. So a key that is
 * removed later does not close the app, and a check that starts during the set-up does not open it. A read or a write that fails throws.
 */
export async function isAppOpen(settings: Settings = process.env): Promise<boolean> {
  const rows = await getDb()
    .select({ id: madisonState.customerId, map: madisonState.pendingFindings })
    .from(madisonState)
    .where(
      and(
        eq(madisonState.workspaceId, activeWorkspaceId()),
        or(
          and(eq(madisonState.customerId, SETUP_DONE), notExists(adoptedAfter(madisonState.updatedAt))),
          eq(madisonState.customerId, STORY_ROW),
        ),
      ),
    );
  if (rows.some(({ id }) => id !== STORY_ROW)) return true;
  const decided = rows[0]?.map?.[GATE];
  if (decided) return decided === 'open';
  return (await keepFirst(GATE, (await inUse(settings)) ? 'open' : 'closed')) === 'open';
}
