import { and, eq, sql } from 'drizzle-orm';
import { getDb } from '../../db';
import { madisonState } from '../../db/schema/madison-state';
import { activeWorkspaceId } from '../active-workspace';
import { MADISON_VERSION } from '../version';
import { isNewer, NEWEST_RELEASE, updateCommand, versionOf, versionOfRedirect } from './release';

// The update notice of a self-hosted Madison. Once a day, while its owner has a page open, it asks GitHub for the number of the newest
// release. The request says nothing about the install, and a check that fails is silent. The hosted Madison never does it: its routes
// refuse (apps/web/app/api/updates).

/** The row of `madison_state` with the switch, the time of the last check and the newest version. No ad account has this id. */
const UPDATES = 'install:updates';
const DAY_MS = 24 * 3_600_000;
const ANSWER_MS = 5_000;
/** Of two pages at once, one can read the time of the other as a moment after its own. */
const AHEAD_MS = 5 * 60_000;

export interface Updates {
  /** The version that runs. */
  version: string;
  /** Whether Madison checks for new versions. */
  on: boolean;
  /** Whether the check of the day is still to do. */
  due: boolean;
  /** The newer release, with the command that gets it (null: the install does not say one). Null when there is none, or when it is off. */
  update: { version: string; command: string | null } | null;
}

const stored = sql`coalesce(${madisonState.pendingFindings}, '{}'::jsonb)`;
/** The times that count as a check of the last 24 hours. A time far after now is of a clock that was wrong. */
const lastDay = (now: Date) => ({
  from: new Date(now.getTime() - DAY_MS).toISOString(),
  to: new Date(now.getTime() + AHEAD_MS).toISOString(),
});

export async function readUpdates(now = new Date()): Promise<Updates> {
  const [row] = await getDb()
    .select({ map: madisonState.pendingFindings })
    .from(madisonState)
    .where(and(eq(madisonState.workspaceId, activeWorkspaceId()), eq(madisonState.customerId, UPDATES)))
    .limit(1);
  const { off, checkedAt, newest } = row?.map ?? {};
  const on = off !== 'yes';
  const { from, to } = lastDay(now);
  const version = on ? versionOf(newest) : null;
  return {
    version: MADISON_VERSION,
    on,
    due: on && !(checkedAt && checkedAt > from && checkedAt <= to),
    update:
      version && isNewer(version, MADISON_VERSION)
        ? {
            version,
            command: updateCommand(process.env.MADISON_UPDATE_COMMAND, version),
          }
        : null,
  };
}

async function store(patch: Record<string, string>): Promise<void> {
  await getDb()
    .insert(madisonState)
    .values({
      workspaceId: activeWorkspaceId(),
      customerId: UPDATES,
      pendingFindings: patch,
    })
    .onConflictDoUpdate({
      target: [madisonState.workspaceId, madisonState.customerId],
      set: {
        pendingFindings: sql`${stored} || ${JSON.stringify(patch)}::jsonb`,
        updatedAt: new Date(),
      },
    });
}

export const switchUpdates = (on: boolean): Promise<void> => store({ off: on ? 'no' : 'yes' });

/**
 * Takes the check of the day, before the request: of many pages at once, one gets it, and a request that fails is not tried again that
 * day. The same statement reads the switch, so a page from before the person turned it off starts nothing.
 */
async function takeCheck(now: Date): Promise<boolean> {
  const { from, to } = lastDay(now);
  const at = now.toISOString();
  const checkedAt = sql`(${stored}->>'checkedAt') collate "C"`;
  const taken = await getDb()
    .insert(madisonState)
    .values({
      workspaceId: activeWorkspaceId(),
      customerId: UPDATES,
      pendingFindings: { checkedAt: at },
    })
    .onConflictDoUpdate({
      target: [madisonState.workspaceId, madisonState.customerId],
      set: {
        pendingFindings: sql`${stored} || ${JSON.stringify({ checkedAt: at })}::jsonb`,
        updatedAt: now,
      },
      setWhere: sql`${stored}->>'off' is distinct from 'yes' and (${checkedAt} > ${from} and ${checkedAt} <= ${to}) is not true`,
    })
    .returning({ id: madisonState.customerId });
  return taken.length > 0;
}

/** Asks GitHub for the newest release. Null for every other answer, and when there is none. */
async function askGitHub(): Promise<string | null> {
  try {
    const { headers } = await fetch(NEWEST_RELEASE, {
      method: 'HEAD',
      redirect: 'manual',
      credentials: 'omit',
      headers: { 'user-agent': 'Madison' },
      signal: AbortSignal.timeout(ANSWER_MS),
    });
    return versionOfRedirect(headers.get('location'));
  } catch {
    return null;
  }
}

/** The check of the day, when it is still to do. */
export async function checkForUpdate(now = new Date()): Promise<void> {
  if (!(await takeCheck(now))) return;
  const newest = await askGitHub();
  if (newest) await store({ newest });
}
