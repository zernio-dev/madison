import { type NextRequest, NextResponse } from 'next/server';

import { madisonCampaignNoteBodySchema, madisonCampaignParamsSchema, setCampaignNote } from '@madison/core/madison';

import { parseBody, parseParams, type Segment } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireRight } from '@/libs/auth/member-level';

/** Writes the staff note on a campaign, signed by the staff member; null clears it. */
export const PATCH = withApiErrors('campaigns/note', async (req: NextRequest, segment: Segment) => {
  const staff = await requireRight('chat');
  const { id } = await parseParams(segment, madisonCampaignParamsSchema);
  const { staffNote, platform } = await parseBody(req, madisonCampaignNoteBodySchema);
  const notes = await setCampaignNote({ workspaceId: staff.workspaceId, campaignId: id, platform, note: staffNote, actor: staff.email });
  return NextResponse.json({ notes }, { headers: NO_STORE });
});
