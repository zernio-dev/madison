import { and, eq, inArray } from 'drizzle-orm';
import { logger } from '@madison/core/logger';
import { madisonSecrets } from '../../db/schema/madison-secrets';
import { readAgentLogin } from '../agent-login';
import type { AgentEndpoint } from '../agent-transport';
import { readWorkspaceModelChoice } from '../secrets/workspace-model-choice';
import type { MadisonDb } from '../types';
import type { CloudProvider } from './cloud-keys-contract';
import { hasModel, hasNoLogin, loginNeeded, type SetupStatus } from './contract';
import { hadModel, KEY_ROW } from './had-model';

/**
 * Whether Madison has a model to think with.
 * - `ready`: a login that works. Hosted: a key is stored. Whether it opens or works is not asked: a run says so.
 * - `none`: nobody gave Madison a model yet, or a hosted workspace's owner removed the key. Nothing is broken: work that needs a
 *   model is not asked for, and no screen or log is red.
 * - `lost`: the login is refused, ended, or cannot work. A person must hear of it.
 * - `unknown`: no clear answer. It holds nothing back.
 */
export type ModelState = 'ready' | 'none' | 'lost' | 'unknown';

/** The row of the workspace's choice (secrets/workspace-model-choice.ts). */
const CHOICE_ROW = 'model-choice';

/** Self-hosted: the state of the login that the agent service reports. */
export async function loginState(
  getDb: () => MadisonDb,
  workspaceId: string,
  login: Pick<SetupStatus, 'claude' | 'model'>,
): Promise<ModelState> {
  if (loginNeeded(login)) return hasNoLogin(login) && !(await hadModel(getDb, workspaceId)) ? 'none' : 'lost';
  return hasModel(login) ? 'ready' : 'unknown';
}

/** Hosted: asks only which rows are there. No key is read. `settings` opens the row of the choice, which is not a key. */
async function hostedState(
  db: MadisonDb,
  workspaceId: string,
  { settings, provider }: { settings: Record<string, string | undefined>; provider?: CloudProvider },
): Promise<ModelState> {
  const rows = await db
    .select({ name: madisonSecrets.name })
    .from(madisonSecrets)
    .where(and(eq(madisonSecrets.workspaceId, workspaceId), inArray(madisonSecrets.name, [...Object.values(KEY_ROW), CHOICE_ROW])));
  const names = new Set(rows.map(({ name }) => name));
  let runs = provider;
  if (!runs && names.has(CHOICE_ROW)) {
    runs = (await readWorkspaceModelChoice(db, workspaceId, settings))?.provider;
    // The choice does not open: which key counts is not known.
    if (!runs) return 'unknown';
  }
  return names.has(KEY_ROW[runs ?? 'claude']) ? 'ready' : 'none';
}

/**
 * The state of the model of a workspace, for every caller that must know before it starts work: the scheduler, a routine, a review that a
 * person asks for, a chat. Self-hosted: `agent`, the agent service, asked for `limitMs` at most. Hosted: `settings` (MADISON_SECRET_KEY), with `provider` for work in
 * a chat that exists: a chat keeps the provider that it started with. Without it, the provider that the workspace chose. It never throws.
 */
export async function readModelState(
  db: MadisonDb,
  workspaceId: string,
  from: { agent: AgentEndpoint; limitMs?: number } | { settings: Record<string, string | undefined>; provider?: CloudProvider },
): Promise<ModelState> {
  try {
    if ('settings' in from) return await hostedState(db, workspaceId, from);
    const login = await readAgentLogin(from.agent, from.limitMs);
    return login ? await loginState(() => db, workspaceId, login) : 'unknown';
  } catch (error) {
    logger.warn('[madison/setup] not known whether Madison has a model', { error: error instanceof Error ? error.name : 'unknown' });
    return 'unknown';
  }
}
