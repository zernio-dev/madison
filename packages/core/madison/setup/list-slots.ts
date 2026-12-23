import { and, eq, sql, type SQL } from 'drizzle-orm';
import { ApiError } from '../../api/errors';
import { ErrorCodes } from '../../api/error-codes';
import { getDb } from '../../db';
import { madisonState } from '../../db/schema/madison-state';
import { logger } from '../../logger';
import { activeWorkspaceId } from '../active-workspace';
import { LISTS_ARE_BUSY } from './connect-contract';

// How many calls to Zernio a workspace makes at the same time while it lists ad accounts, whatever the number of its pages, people and
// server processes: each call runs under a slot of one row of `madison_state`.

const MOST_AT_ONCE = 3;
/** A slot is for seconds, and its holder renews it: when a person closes the page, the request can end with no last word. */
const SLOT_MS = 10_000;
const RENEW_MS = 3_000;
const LOOK_AGAIN_MS = 300;
/** Between two calls of a list that has another slot: long enough for one that waits to take the slot. */
export const LET_OTHERS_MS = LOOK_AGAIN_MS + 100;

/** The row with the slots that are taken (its id → when it ends). No ad account has this id. */
const SLOTS = 'install:list-slots';
const held = sql`coalesce(${madisonState.pendingFindings}, '{}'::jsonb)`;

export type FreeSlot = () => Promise<void>;

/** Takes a slot, in one statement, so that two calls never get the last one. Null when all are taken. */
export async function takeListSlot(now = new Date()): Promise<FreeSlot | null> {
  const db = getDb();
  const workspaceId = activeWorkspaceId();
  const id = crypto.randomUUID();
  const slot = { [id]: new Date(now.getTime() + SLOT_MS).toISOString() };
  const time = now.toISOString();
  const taken = await db
    .insert(madisonState)
    .values({ workspaceId, customerId: SLOTS, pendingFindings: slot })
    .onConflictDoUpdate({
      target: [madisonState.workspaceId, madisonState.customerId],
      set: {
        pendingFindings: sql`(select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) from jsonb_each(${held}) where value #>> '{}' > ${time}) || ${JSON.stringify(slot)}::jsonb`,
        updatedAt: now,
      },
      setWhere: sql`(select count(*) from jsonb_each_text(${held}) where value > ${time}) < ${MOST_AT_ONCE}`,
    })
    .returning({ id: madisonState.customerId });
  if (taken.length === 0) return null;
  const change = (pendingFindings: SQL) =>
    db
      .update(madisonState)
      .set({ pendingFindings })
      .where(and(eq(madisonState.workspaceId, workspaceId), eq(madisonState.customerId, SLOTS), sql`${held} ? ${id}::text`))
      // It ends by itself.
      .catch(() => undefined);
  const renew = setInterval(() => {
    const until = new Date(Date.now() + SLOT_MS).toISOString();
    void change(sql`${held} || ${JSON.stringify({ [id]: until })}::jsonb`);
  }, RENEW_MS);
  return async () => {
    clearInterval(renew);
    await change(sql`${held} - ${id}::text`);
  };
}

/** Waits for a slot, for `waitMs` at most. */
export async function waitForListSlot(waitMs: number): Promise<FreeSlot> {
  const end = Date.now() + waitMs;
  for (;;) {
    const free = await takeListSlot().catch((error: unknown) => {
      logger.warn('[madison/setup] no slot for a list of ad accounts', { error: String(error) });
      return null;
    });
    if (free) return free;
    if (Date.now() >= end)
      throw new ApiError({
        code: ErrorCodes.TEMPORARILY_UNAVAILABLE,
        status: 503,
        message: 'Madison reads your ad accounts already. Try again in a minute.',
        details: { reason: LISTS_ARE_BUSY },
      });
    await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS));
  }
}
