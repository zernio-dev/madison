import { and, eq, sql } from 'drizzle-orm';
import { getDb } from '../../db';
import { madisonState } from '../../db/schema/madison-state';
import { madisonAudit } from '../../db/schema/madison-tenancy';
import { activeWorkspaceId } from '../active-workspace';
import { readBrain } from '../brain/read-brain';
import {
  BRAIN_RUN,
  CHAT_ID,
  COMPANY_SITE,
  parseStoryRecord,
  STORY_ROW,
  type StoryOutcome,
  type StoryRecord,
  type StoryStepId,
} from './story';

/**
 * The steps that an adopted workspace has gone through already. Not the first, where its owner chooses its ad accounts again, and
 * not the brain, which counts by its content as in every workspace (`brainFilled`).
 */
const ADOPTED_DONE: readonly Exclude<StoryStepId, 'done' | 'connect' | 'brain'>[] = ['claude', 'rules'];

/** Whether the workspace's brain has the company in it, not the starter's text. A brain that is not read counts as not filled. */
async function brainFilled(): Promise<boolean> {
  try {
    return !(await readBrain()).starter;
  } catch {
    return false;
  }
}

/**
 * The stored story. A workspace that the cloud adopted from an older Madison (its `workspace.adopted` audit row, cloud/adopt.ts)
 * was set up there: its steps after the first count as gone through, so the story stops only where something is not ready (the
 * ad accounts, which the adoption starts again, or a model key), and then at Done. Its owner never walks through what works.
 * In every workspace the brain step counts as done once the brain has the company in it, from an import, a build or the older
 * Madison: read only when the person is past the steps before it (not at each look of an earlier step), and not while a build of this
 * step runs, whose end the person sees in the step; once read as filled, it is stored, and the brain is not read again.
 */
export async function readStoryRecord(): Promise<StoryRecord> {
  const workspaceId = activeWorkspaceId();
  const db = getDb();
  const [[row], adopted] = await Promise.all([
    db
      .select({ map: madisonState.pendingFindings })
      .from(madisonState)
      .where(and(eq(madisonState.workspaceId, workspaceId), eq(madisonState.customerId, STORY_ROW)))
      .limit(1),
    db
      .select({ id: madisonAudit.id })
      .from(madisonAudit)
      .where(and(eq(madisonAudit.workspaceId, workspaceId), eq(madisonAudit.action, 'workspace.adopted')))
      .limit(1),
  ]);
  const record = parseStoryRecord(row?.map);
  const outcomes = { ...record.outcomes };
  if (adopted.length > 0) for (const step of ADOPTED_DONE) outcomes[step] ??= 'done';
  if (!outcomes.brain && outcomes.connect && outcomes.claude && !record.brainRun && (await brainFilled())) {
    outcomes.brain = 'done';
    // Stored once, so that a later look reads the story row only, not the whole brain again.
    await merge({ brain: 'done' }, { under: true }).catch(() => undefined);
  }
  return { ...record, outcomes };
}

/**
 * Adds to the stored map in one statement, so that two windows that write at once both keep their change; `under` adds only keys
 * that are not stored yet. The row reuses the
 * map column of `madison_state` (`pendingFindings`, a map of strings); its other columns stay empty. Gives the map as it is stored now.
 */
async function merge(patch: Record<string, string>, { under = false }: { under?: boolean } = {}): Promise<Record<string, string>> {
  const value = JSON.stringify(patch);
  const stored = sql`coalesce(${madisonState.pendingFindings}, '{}'::jsonb)`;
  const [row] = await getDb()
    .insert(madisonState)
    .values({ workspaceId: activeWorkspaceId(), customerId: STORY_ROW, pendingFindings: patch })
    .onConflictDoUpdate({
      target: [madisonState.workspaceId, madisonState.customerId],
      // `under`: what is stored already wins, as a choice the person made while this read ran.
      set: { pendingFindings: under ? sql`${value}::jsonb || ${stored}` : sql`${stored} || ${value}::jsonb`, updatedAt: new Date() },
    })
    .returning({ map: madisonState.pendingFindings });
  return row?.map ?? patch;
}

/** Stores a value that is decided once, and gives the one that counts: of two writers at once, the first. */
export const keepFirst = async (key: string, value: string): Promise<string> =>
  (await merge({ [key]: value }, { under: true }))[key] ?? value;

export async function saveStoryOutcome(step: StoryStepId, outcome: StoryOutcome): Promise<void> {
  if (step === 'done') throw new Error('The end of the set-up is stored by markSetupDone');
  await merge({ [step]: outcome });
}

/** Keeps the chat of a brain build, or forgets it with null. `website`: the address that the person typed for it, which stays. */
export async function saveBrainRun(id: string | null, website?: string): Promise<void> {
  if (id !== null && !CHAT_ID.test(id)) throw new Error('Not the id of a chat');
  await merge({ [BRAIN_RUN]: id ?? '', ...(website ? { [COMPANY_SITE]: website } : {}) });
}
