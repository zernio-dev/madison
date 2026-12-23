import { cookies } from 'next/headers';
import { cache } from 'react';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { logger } from '@madison/core/logger';
import { isAppOpen } from '@madison/core/madison/setup/setup-gate';

import { returnAddress } from '@/libs/addresses';

import { hasSetup } from './self-hosted';
import { SETUP_SKIP_COOKIE } from './setup-skip';

/**
 * Whether the app waits for the end of the set-up in the workspace of this request: then every page leads to the set-up, and a route
 * that changes something refuses, but for what the set-up itself needs and what only stops something (`duringSetup` of `withStaffWorkspace`, and the list of
 * open-during-setup.ts for the routes). A guide, not a lock: a read that fails opens the app, and so does "Open Monitoring" of a set-up that cannot be read,
 * for the session of the browser. The single hosted install has no set-up.
 */
export const waitsForSetup = cache(async (): Promise<boolean> => {
  if (!hasSetup()) return false;
  try {
    if (await isAppOpen()) return false;
  } catch (error) {
    logger.warn('[setup] not known whether the set-up was finished: the app opens', { error: String(error) });
    return false;
  }
  return !(await cookies()).has(SETUP_SKIP_COOKIE);
});

/** The way back from a login at Zernio or at an ad platform, and the first visit: the set-up page reads these itself. */
const OF_THE_SETUP = ['connect', 'zernio', 'welcome'];

/**
 * The set-up page, for a person who asked for the page `asked`: it opens that page after the last step (`next`). What the first page
 * got for the set-up goes there as it is.
 */
export function setupAddress(asked: string | null): string {
  const page = returnAddress(asked);
  if (!page || page === '/') return '/setup';
  const query = new URLSearchParams(page.split('?')[1]);
  if (OF_THE_SETUP.some((name) => query.has(name))) return `/setup?${query}`;
  return `/setup?${new URLSearchParams({ next: page })}`;
}

/** What a route that changes something answers until then. */
export const setupFirst = () =>
  new ApiError({ code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409, message: 'Finish the set-up of Madison first.' });
