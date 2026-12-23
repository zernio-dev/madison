import { NextResponse } from 'next/server';
import { z } from 'zod';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import {
  hasAdAccountToChoose,
  readSetup,
  readStoryRecord,
  saveBrainRun,
  saveStoryOutcome,
  storyOf,
  takesOutcome,
} from '@madison/core/madison';

import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireOnboardingChange } from '@/libs/setup/require-setup-api';

const bodySchema = z.union([
  z.object({
    // `done` is the last screen: its button is POST /api/setup/done.
    step: z.enum(['connect', 'claude', 'brain', 'rules']),
    outcome: z.enum(['done', 'skipped', 'no_ad_account']),
  }),
  // "Start over" of a brain build: the step forgets its chat (the chat stays).
  z.object({ brainRun: z.null() }),
]);

const NOTHING_STORED = { outcomes: {}, brainRun: null };

const notYet = (message: string) => new ApiError({ code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409, message });

/**
 * A press of Continue or Skip on a step of the first-run page: the story is stored, so a reload or a second window opens the next
 * step. Only the brain and the rules can be skipped. Continue on the Zernio and ad accounts step, or on the model's login, needs its
 * live state to work first. `no_ad_account` goes on from the first step with Zernio alone, for a person who has no ad account to
 * choose. `{ brainRun: null }` forgets the chat of a brain build. Answers the story.
 */
export const POST = withApiErrors('setup/story', async (request: Request) => {
  await requireOnboardingChange(request);
  const input = await readJsonBody(request);
  const parsed = bodySchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  // One read of Zernio and the agent service: it checks the step, and the answer has the story with it.
  const live = await readSetup();
  if ('brainRun' in parsed.data) {
    await saveBrainRun(null);
  } else {
    const { step, outcome } = parsed.data;
    if (!takesOutcome(step, outcome)) throw notYet('Madison needs this step: it cannot be skipped.');
    if (outcome === 'done' && !storyOf({ record: NOTHING_STORED, live }).steps.find(({ id }) => id === step)?.ready)
      throw notYet(
        step === 'connect'
          ? 'Connect Zernio and choose an ad account first.'
          : 'Sign Madison in to its model (Claude, Codex or Gemini) first.',
      );
    if (outcome === 'no_ad_account') {
      if (live.zernio !== 'connected') throw notYet('Connect Zernio first.');
      if (await hasAdAccountToChoose(live.ads)) throw notYet('Choose an ad account first.');
    }
    await saveStoryOutcome(step, outcome);
  }
  return NextResponse.json({ story: storyOf({ record: await readStoryRecord(), live }) }, { headers: NO_STORE });
});
