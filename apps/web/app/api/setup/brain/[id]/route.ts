import { type NextRequest, NextResponse } from 'next/server';

import { newDatabaseId } from '@madison/core/api/database-id';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { getDb } from '@madison/core/db';
import { agentBackend, readStoryRecord, sendChatMessage } from '@madison/core/madison';
import { readCompanySite } from '@madison/core/madison/repositories/company-site.repository';

import { afterAnswer } from '@/libs/api/after-answer';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';
import { type IdSegment, parseSessionId, requireChatSession, sessionNotFound } from '@/libs/chat/params';
import { brainAgainMessage } from '@/libs/setup/brain-build';
import { readBuild } from '@/libs/setup/read-build';
import { requireOnboardingChange } from '@/libs/setup/require-setup-api';
import { startBrainBuild } from '@/libs/setup/start-brain-build';

export const maxDuration = 60;

/**
 * The Brain step's run: its chat's state (`queued`, `running`, `waiting` on a card, `idle`) and the brain
 * files it staged, so the step shows them and its Approve in place, with no trip to the chat. In both modes: the chat's
 * stored events on a self-hosted Madison, the workspace's object in the cloud.
 */
export const GET = withApiErrors('setup/brain/run', async (_req: NextRequest, segment: IdSegment) => {
  const staff = await requireStaffApi();
  const sessionId = await parseSessionId(segment);
  await requireChatSession({ workspaceId: staff.workspaceId, sessionId });
  const run = await readBuild({ workspaceId: staff.workspaceId, sessionId });
  if (!run) throw sessionNotFound();
  return NextResponse.json(run, { headers: NO_STORE });
});

const refused = (message: string) => new ApiError({ code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409, message });

/**
 * "Try again" on a run that failed or was stopped, by the person who does the set-up. The same chat goes on, so what it wrote stays. A chat that cannot
 * go on, or whose model is not the one that Madison works with now, gives a new one for the same website. Answers the chat of the run.
 */
export const POST = withApiErrors('setup/brain/again', async (request: NextRequest, segment: IdSegment) => {
  await requireOnboardingChange(request);
  const staff = await requireStaffApi();
  const { workspaceId } = staff;
  const sessionId = await parseSessionId(segment);
  if ((await readStoryRecord()).brainRun !== sessionId)
    throw refused('This build is not the one that Madison keeps now. Reload this page.');
  await requireChatSession({ workspaceId, sessionId });
  const backend = agentBackend();
  const [run, website, { runtime, newChats }] = await Promise.all([
    readBuild({ workspaceId, sessionId }),
    readCompanySite(getDb(), { workspaceId }),
    backend.readRuntimes({ sessionId }),
  ]);
  if (!run) throw sessionNotFound();
  // Pressed twice, or in two windows: it works again already, or it is done by now.
  if (run.status !== 'idle' || !(run.end?.failed || run.end?.stopped)) return NextResponse.json({ sessionId }, { headers: NO_STORE });
  if (run.end.chatOver || (runtime !== null && newChats !== null && runtime !== newChats)) {
    // They are in this chat only: a new one starts without them.
    if (run.staged.length > 0) throw refused('This chat cannot go on. Publish or discard its brain files in the chat first.');
    if (!website) throw refused('This chat cannot go on. Use "Build my brain", with your website.');
    return NextResponse.json(
      { sessionId: await startBrainBuild(staff, { website, instead: sessionId }) },
      { status: 201, headers: NO_STORE },
    );
  }
  const sent = await sendChatMessage({
    workspaceId,
    sessionId,
    messageId: newDatabaseId(),
    text: brainAgainMessage({ website }),
    images: [],
    userEmail: staff.email,
    later: afterAnswer,
  });
  if (!sent) throw sessionNotFound();
  return NextResponse.json({ sessionId }, { headers: NO_STORE });
});
