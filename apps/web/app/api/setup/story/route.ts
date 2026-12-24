import { NextResponse } from 'next/server';
import { z } from 'zod';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import {
  brainOutcome,
  hasAdAccountToChoose,
  readSetup,
  readStoryRecord,
  saveBrainRun,
  saveStoryOutcome,
  startFirstChecks,
  storyOf,
  takesOutcome,
} from '@madison/core/madison';
import { CHAT_ID } from '@madison/core/madison/setup/story';

import { brokeOff } from '@/libs/setup/broke-off';
import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { isCloudMode } from '@/libs/auth/cloud-staff';
import { requireOnboardingChange } from '@/libs/setup/require-setup-api';

const bodySchema = z.union([
  z.object({
    // `done` is the last screen: its button is POST /api/setup/done.
    step: z.enum(['connect', 'brain', 'rules']),
    outcome: z.enum(['done', 'skipped', 'no_ad_account']),
  }),
  // The step of the model, from a page of an older version that is still open: there is no such step now, so the answer is the story.
  z.object({ step: z.literal('claude') }),
  // "Start over" of a brain build: the step forgets its chat (the chat stays). `was`: the one that the person looked at.
  z.object({ brainRun: z.null(), was: z.string().regex(CHAT_ID).optional() }),
]);

const NOTHING_STORED = { outcomes: {}, brainRun: null };

const notYet = (message: string) => new ApiError({ code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409, message });

/**
 * A press of Continue or Skip on a step of the first-run page: the story is stored, so a reload or a second window opens the next
 * step. Only the brain and the rules can be skipped. Continue on the Zernio and ad accounts step needs its live state to work first. `no_ad_account` goes on from the first step with Zernio alone, for a person who has no ad account to
 * choose. Continue on the brain while Madison builds it is kept as `running`. `{ brainRun: null }` forgets the chat of a brain build. Answers the story.
 */
export const POST = withApiErrors('setup/story', async (request: Request) => {
  await requireOnboardingChange(request);
  const input = await readJsonBody(request);
  const parsed = bodySchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  // One read of what the step needs: it checks the step, and the answer has the story with it. Only the first step needs Zernio.
  // "Open Madison" checks all of it again (POST /api/setup/done), so nobody ends the set-up without it.
  const live = await readSetup(undefined, 'step' in parsed.data && parsed.data.step === 'connect' ? 'states' : 'nothing');
  if ('brainRun' in parsed.data) {
    const { was } = parsed.data;
    // Another window can have started a new build since: that one stays.
    if (!was || (await readStoryRecord()).brainRun === was) await saveBrainRun(null);
  } else if ('outcome' in parsed.data) {
    const { step, outcome } = parsed.data;
    if (!takesOutcome(step, outcome)) throw notYet('Madison needs this step: it cannot be skipped.');
    // The other steps need nothing that works: a brain that was built counts too when the model stopped since.
    if (step === 'connect' && outcome === 'done' && !storyOf({ record: NOTHING_STORED, live }).steps[0]!.ready)
      throw notYet('Connect Zernio and choose an ad account first.');
    if (outcome === 'no_ad_account') {
      if (live.zernio !== 'connected') throw notYet('Connect Zernio first.');
      if (await hasAdAccountToChoose(live.ads)) throw notYet('Choose an ad account first.');
    }
    await saveStoryOutcome(step, step === 'brain' && outcome === 'done' ? await brainOutcome(await brokeOff()) : outcome);
    // The last step says "First check: Now". A self-hosted scheduler starts it with "Open Madison".
    if (step === 'rules' && isCloudMode()) await startFirstChecks();
  }
  return NextResponse.json({ story: storyOf({ record: await readStoryRecord(), live }) }, { headers: NO_STORE });
});
