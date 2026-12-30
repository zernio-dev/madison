import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { withWorkspace } from '@madison/core/db/client';
import { activeCompanyConfig } from '@madison/core/madison/active-workspace';
import { CONFIRMS_AT_ONCE } from '@madison/core/madison/chat/ad-change-ends';
import {
  type ConfirmedChangeRow,
  listOpenChanges,
  listPushedChanges,
  listPushedIds,
  listReturnedChanges,
} from '@madison/core/madison/chat/confirmed-changes';
import { settleAdChanges } from '@madison/core/madison/chat/settle-ad-changes';

import { afterAnswer } from '@/libs/api/after-answer';
import { NO_STORE, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';
import { type IdSegment, parseSessionId, requireChatSession } from '@/libs/chat/params';

const PAGE = 50;
const querySchema = z.object({ offset: z.coerce.number().int().min(0).max(100_000).default(0) });

/** The networks and the settings write one ad account in different ways: `act_123`, `123-456-7890`. */
const digitsOf = (account: string) => account.replace(/\D/g, '');

/**
 * The ad changes of this conversation that a person confirmed, newest first, from the audit log (chat/confirmed-changes.ts): `changes` are on the
 * ad network, and `open` are the newest that are not: waiting, in progress, failed, or with no known result. `pushedIds`: all
 * that are on the ad network, not only those of this page. `returned`: those that were not sent and are staged again, with the reason; one that a
 * person stopped has none. The answer does not wait for Zernio: it is asked after it, and the next read has what it said. Everyone who sees the conversation sees them.
 */
export const GET = withApiErrors('chat/pushed-changes', async (req: NextRequest, segment: IdSegment) => {
  const staff = await requireStaffApi();
  const sessionId = await parseSessionId(segment);
  const { workspaceId } = staff;
  await requireChatSession({ workspaceId, sessionId });
  const input = Object.fromEntries(req.nextUrl.searchParams);
  const query = querySchema.safeParse(input);
  if (!query.success) throw zodToApiError(query.error, { input });
  const [rows, open, pushedIds, returned] = await withWorkspace(workspaceId, async (db) => [
    await listPushedChanges(db, { workspaceId, sessionId, limit: PAGE, offset: query.data.offset }),
    // All of them: one that is missing here would stand as staged on the page.
    await listOpenChanges(db, { workspaceId, sessionId, limit: CONFIRMS_AT_ONCE }),
    await listPushedIds(db, { workspaceId, sessionId, limit: CONFIRMS_AT_ONCE }),
    await listReturnedChanges(db, { workspaceId, sessionId, limit: CONFIRMS_AT_ONCE }),
  ]);
  if (open.length > 0) afterAnswer(() => settleAdChanges({ workspaceId, sessionId }));
  const accounts = activeCompanyConfig().accounts ?? [];
  const shown = ({ at, chatId: _, ...row }: ConfirmedChangeRow) => ({
    ...row,
    at: at.toISOString(),
    currency: accounts.find(({ customerId }) => row.change && digitsOf(customerId) === digitsOf(row.change.adAccountId))?.currency ?? null,
  });
  return NextResponse.json(
    {
      changes: rows.slice(0, PAGE).map(shown),
      more: rows.length > PAGE,
      open: open.slice(0, CONFIRMS_AT_ONCE).map(shown),
      pushedIds,
      returned,
    },
    { headers: NO_STORE },
  );
});
