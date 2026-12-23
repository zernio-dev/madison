import { readStoryRecord } from '@madison/core/madison';

import { requireStaffApi, type StaffSession } from '@/libs/auth';
import type { IdSegment } from '@/libs/chat/params';

import { doesSetup } from './first-run';

/** Whether this is the chat that builds the brain in the set-up, for the person who does the set-up: the one chat that is open until its end. */
export async function isChatOfSetup(staff: StaffSession, id: unknown): Promise<boolean> {
  return typeof id === 'string' && (await doesSetup(staff)) && (await readStoryRecord()).brainRun === id;
}

/** The same for a route of one chat. */
export const isBuildChat = async (_request: Request, segment: IdSegment): Promise<boolean> =>
  isChatOfSetup(await requireStaffApi(), (await segment.params).id);
