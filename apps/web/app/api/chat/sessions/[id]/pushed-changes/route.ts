import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { withWorkspace } from '@madison/core/db/client';
import { activeCompanyConfig } from '@madison/core/madison/active-workspace';
import { listPushedChanges } from '@madison/core/madison/chat/pushed-changes';

import { NO_STORE, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';
import { type IdSegment, parseSessionId, requireChatSession } from '@/libs/chat/params';

const PAGE = 50;
const querySchema = z.object({ offset: z.coerce.number().int().min(0).max(100_000).default(0) });

/** The networks and the settings write one ad account in different ways: `act_123`, `123-456-7890`. */
const digitsOf = (account: string) => account.replace(/\D/g, '');

/**
 * The ad changes of this conversation that a person confirmed, newest first, from the audit log (chat/pushed-changes.ts). It asks Zernio
 * nothing. Everyone who sees the conversation sees them.
 */
export const GET = withApiErrors('chat/pushed-changes', async (req: NextRequest, segment: IdSegment) => {
  const staff = await requireStaffApi();
  const sessionId = await parseSessionId(segment);
  await requireChatSession({ workspaceId: staff.workspaceId, sessionId });
  const input = Object.fromEntries(req.nextUrl.searchParams);
  const query = querySchema.safeParse(input);
  if (!query.success) throw zodToApiError(query.error, { input });
  const rows = await withWorkspace(staff.workspaceId, (db) =>
    listPushedChanges(db, { workspaceId: staff.workspaceId, sessionId, limit: PAGE, offset: query.data.offset }),
  );
  const accounts = activeCompanyConfig().accounts ?? [];
  const changes = rows.slice(0, PAGE).map(({ at, ...row }) => ({
    ...row,
    at: at.toISOString(),
    currency: accounts.find(({ customerId }) => row.change && digitsOf(customerId) === digitsOf(row.change.adAccountId))?.currency ?? null,
  }));
  return NextResponse.json({ changes, more: rows.length > PAGE }, { headers: NO_STORE });
});
