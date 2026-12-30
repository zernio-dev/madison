import { type NextRequest, NextResponse } from 'next/server';

import { agentBackend } from '@madison/core/madison';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';
import { mayDo } from '@/libs/auth/member-level';
import { type IdSegment, parseSessionId, requireChatSession } from '@/libs/chat/params';
import { chatNames } from '@/libs/chat/chat-names';
import { placeStagedAdChanges } from '@/libs/chat/place-ad-changes';

// madison-agentd reads each staged change from Zernio before it answers; its call allows 120 s.
export const maxDuration = 150;

/**
 * The ad changes Madison staged in this conversation and nobody has decided on yet, each with its before and after and its
 * place in the account. `canDecide`: whether this person may confirm them (in the cloud, its
 * owner and the people with Chat and approve; the others see them only). `alsoIn`: the other chats that also staged a change for the same campaign.
 */
export const GET = withApiErrors('chat/ad-changes', async (_req: NextRequest, segment: IdSegment) => {
  const staff = await requireStaffApi();
  const sessionId = await parseSessionId(segment);
  await requireChatSession({ workspaceId: staff.workspaceId, sessionId });
  const [{ changes: staged, alsoIn }, canDecide] = await Promise.all([
    agentBackend().listAdChanges({ sessionId }),
    mayDo(staff, 'approve'),
  ]);
  const [placed, names] = await Promise.all([
    placeStagedAdChanges(staged),
    chatNames({ workspaceId: staff.workspaceId, chatIds: Object.values(alsoIn).flat() }),
  ]);
  const changes = placed.map((change) => {
    const chats = (alsoIn[change.id] ?? []).flatMap((chatId) => names.get(chatId) ?? []);
    return chats.length > 0 ? { ...change, alsoIn: chats } : change;
  });
  return NextResponse.json({ changes, canDecide }, { headers: NO_STORE });
});
