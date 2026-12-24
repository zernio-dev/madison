import { NextResponse } from 'next/server';

import { logger } from '@madison/core/logger';
import { getDb } from '@madison/core/db';
import {
  hadFirstChecks,
  loadZernioKey,
  readCompanyStatus,
  readSetup,
  readStoryRecord,
  storyOf,
  type NextRuns,
  type SetupAnswer,
  type SetupStatus,
  type SetupStory,
} from '@madison/core/madison';

import { nextRunsNow } from '@madison/core/madison/setup/next-runs';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { earlierData } from '@/libs/setup/earlier-data';
import { isCloudMode } from '@/libs/auth/cloud-staff';
import { requireOnboardingApi } from '@/libs/setup/require-setup-api';
import { isSelfHosted } from '@/libs/setup/self-hosted';

/** The step of the first-run page: what is stored, read against the live state. Null when the database does not say. */
async function readStory(live: SetupStatus): Promise<SetupStory | null> {
  try {
    return storyOf({ record: await readStoryRecord(), live });
  } catch {
    logger.warn('[setup] the step of the set-up is not read');
    return null;
  }
}

/**
 * When the scheduler runs each sweep next, as Monitoring says it too. Null when the settings are not read.
 */
async function readNextRuns(now = new Date()): Promise<NextRuns | null> {
  try {
    return nextRunsNow(now);
  } catch {
    logger.warn('[setup] the schedules are not read');
    return null;
  }
}

/**
 * The live state of the set-up steps, for the homepage and Settings: of a self-hosted install, or of the workspace of the request in
 * the cloud. The single hosted install has none (404). Only a self-hosted install has earlier data of `scripts/setup`. `?look=quick`: the
 * first look of the set-up page, which does not wait long for Zernio (readSetup).
 */
export const GET = withApiErrors('setup', async (request: Request) => {
  await requireOnboardingApi();
  // First, so that the state below is the one of the key that is stored now.
  const zernioKey = await loadZernioKey(getDb).catch(() => {
    logger.warn('[setup] the stored Zernio key is not read');
    return null;
  });
  const setup = await readSetup(undefined, new URL(request.url).searchParams.get('look') === 'quick' ? 'quick' : 'all');
  const [story, nextRuns] = await Promise.all([readStory(setup), readNextRuns()]);
  // The person can come back to the last step hours after its check ran.
  const checked = story?.current === 'done' && (await hadFirstChecks());
  const answer: SetupAnswer = {
    ...setup,
    ...(isCloudMode() ? { cloud: true as const } : {}),
    zernioKey,
    company: readCompanyStatus(),
    earlierData: isSelfHosted() ? earlierData() : null,
    story,
    ...(checked ? { checked } : {}),
    nextRuns,
  };
  return NextResponse.json(answer, { headers: NO_STORE });
});
