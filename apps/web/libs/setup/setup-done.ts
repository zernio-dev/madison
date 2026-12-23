import { logger } from '@madison/core/logger';
import { wasSetupDone } from '@madison/core/madison';

/**
 * Whether the person pressed the end of the set-up, in the cloud per workspace. Without it the Set up tab stays, also where the app is
 * open because the workspace was in use before (setup-gate.ts). A read that fails says yes.
 */
export async function opensWithoutSetup(): Promise<boolean> {
  try {
    return await wasSetupDone();
  } catch (error) {
    logger.warn('[setup] not known whether the set-up was done', { error: String(error) });
    return true;
  }
}
