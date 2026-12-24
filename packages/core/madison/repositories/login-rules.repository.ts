import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { madisonState } from '../../db/schema/madison-state';
import type { MadisonDb } from '../types';

/** What Madison knows of its alerts on the login of an ad account (setup/login-rules.ts), in one row of `madison_state`. No ad account has this id. */
const ROW = 'install:login-rules';
const t = madisonState;
const kept = sql`coalesce(${t.pendingFindings}, '{}'::jsonb)`;

const names = z.array(z.string());
/**
 * `login`: the connection that the note is about. When the ad account has another one now, Madison has not looked there yet. `before`: the
 * connection where the look before this one ended; null when there was none.
 */
const about = { login: z.string(), at: z.coerce.date() };
const open = { ...about, before: z.string().nullable() };
const loginNote = z.discriminatedUnion('state', [
  /** A person chose the login, and Madison has not looked yet where its alerts are. */
  z.object({ state: z.literal('look'), ...open }),
  /** The alerts that are on at `from` are being made here. */
  z.object({ state: z.literal('copies'), ...open, from: z.string() }),
  /** The person asked for the usual alerts, and the ones that are not here are being made. */
  z.object({ state: z.literal('usual'), ...open }),
  /**
   * Madison made nothing, and the person decides. `usual`: it can make the usual alerts. `byCheck`: no choice led to it, two hourly checks
   * found no alert of Madison here. `changed`: one saw them on another login before. `unknown`: none did.
   */
  z.object({ state: z.literal('asks'), ...open, usual: z.boolean(), byCheck: z.enum(['changed', 'unknown']).optional() }),
  /**
   * The look has ended. By name: `off`: off here. `absent`: not here. `notMade`: off or deleted on the login that the others came from.
   * `notAll`: something that a person set stays on that login only. `onlyTell`: they did more than tell there. `elsewhere`: some are on at
   * another login.
   */
  z.object({
    state: z.literal('done'),
    ...about,
    elsewhere: z.boolean(),
    off: names,
    absent: names,
    notMade: names,
    notAll: names,
    onlyTell: names,
  }),
]);
export type LoginNote = z.infer<typeof loginNote>;
export type LoginEnd = Extract<LoginNote, { state: 'done' }>;

/** `seen`: the login where a check last found alerts of Madison. `none`: the first check since then that found none on this login. */
const loginSight = z.object({ seen: z.string().nullable(), none: z.object({ login: z.string(), at: z.coerce.date() }).nullable() });
export type LoginSight = z.infer<typeof loginSight>;
const sightKey = (customerId: string) => `${customerId}:sight`;

interface Account {
  workspaceId: string;
  customerId: string;
}
const rowOf = (workspaceId: string) => and(eq(t.workspaceId, workspaceId), eq(t.customerId, ROW));

async function readText(db: MadisonDb, { workspaceId, customerId }: Account): Promise<string | null> {
  const [row] = await db.select({ values: t.pendingFindings }).from(t).where(rowOf(workspaceId)).limit(1);
  return row?.values?.[customerId] ?? null;
}

/** A note of another version of Madison counts as none. */
function parsed(text: string | null): LoginNote | null {
  try {
    return text === null ? null : (loginNote.safeParse(JSON.parse(text)).data ?? null);
  } catch {
    return null;
  }
}

export const readLoginNote = async (db: MadisonDb, account: Account): Promise<LoginNote | null> => parsed(await readText(db, account));

/**
 * Writes `next` in place of `seen`, the note that the caller read. False, and nothing changes, when the note is another one now: the person
 * chose again meanwhile, and that choice counts.
 */
export async function replaceLoginNote(
  db: MadisonDb,
  { workspaceId, customerId }: Account,
  { seen, next }: { seen: LoginNote | null; next: LoginNote },
): Promise<boolean> {
  const text = await readText(db, { workspaceId, customerId });
  // Through the same reader, so that the order of the fields says nothing.
  if (JSON.stringify(parsed(text)) !== JSON.stringify(seen && parsed(JSON.stringify(seen)))) return false;
  const values = { [customerId]: JSON.stringify(next) };
  const written = await db
    .insert(t)
    .values({ workspaceId, customerId: ROW, pendingFindings: values })
    .onConflictDoUpdate({
      target: [t.workspaceId, t.customerId],
      set: { pendingFindings: sql`${kept} || ${JSON.stringify(values)}::jsonb`, updatedAt: new Date() },
      setWhere: sql`${kept} ->> ${customerId}::text is not distinct from ${text}::text`,
    })
    .returning({ id: t.customerId });
  return written.length > 0;
}

/** What the hourly checks saw of Madison's alerts, in the same row. */
export async function readLoginSight(db: MadisonDb, { workspaceId, customerId }: Account): Promise<LoginSight> {
  const text = await readText(db, { workspaceId, customerId: sightKey(customerId) });
  try {
    return loginSight.parse(JSON.parse(text ?? ''));
  } catch {
    return { seen: null, none: null };
  }
}

export async function saveLoginSight(db: MadisonDb, { workspaceId, customerId }: Account, sight: LoginSight): Promise<void> {
  const values = { [sightKey(customerId)]: JSON.stringify(sight) };
  await db
    .insert(t)
    .values({ workspaceId, customerId: ROW, pendingFindings: values })
    .onConflictDoUpdate({
      target: [t.workspaceId, t.customerId],
      set: { pendingFindings: sql`${kept} || ${JSON.stringify(values)}::jsonb`, updatedAt: new Date() },
    });
}
