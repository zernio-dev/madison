import { and, eq, sql } from 'drizzle-orm';

import { madisonState } from '../../db/schema/madison-state';
import type { MadisonDb } from '../types';

/**
 * Who closed the bar "Madison can't make alerts yet.", in one row of `madison_state`: the person, and the mark of what they closed it for
 * (`rightMark` of zernio-login/login.ts). Another mark opens it again. No ad account has this id.
 */
const ROW = 'install:access-bar';
const t = madisonState;

interface Person {
  workspaceId: string;
  userId: string;
}

export async function readClosedBar(db: MadisonDb, { workspaceId, userId }: Person): Promise<string | null> {
  const [row] = await db
    .select({ values: t.pendingFindings })
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), eq(t.customerId, ROW)))
    .limit(1);
  return row?.values?.[userId] ?? null;
}

export async function saveClosedBar(db: MadisonDb, { workspaceId, userId }: Person, mark: string): Promise<void> {
  const values = { [userId]: mark };
  await db
    .insert(t)
    .values({ workspaceId, customerId: ROW, pendingFindings: values })
    .onConflictDoUpdate({
      target: [t.workspaceId, t.customerId],
      set: {
        pendingFindings: sql`coalesce(${t.pendingFindings}, '{}'::jsonb) || ${JSON.stringify(values)}::jsonb`,
        updatedAt: new Date(),
      },
    });
}
