import { logger } from '@madison/core/logger';

import type { StaffSession } from '@/libs/auth';
import { ownsWorkspace } from '@/libs/auth/workspace-owner';

/**
 * Whether this person does the set-up steps: on a self-hosted install its owner (the one person), in the cloud an owner of the
 * workspace, because only an owner presses its steps (`requireOnboardingChange`). A member reads who the owner is instead. A read
 * that fails says no: the steps' own routes refuse what the person may not do.
 */
export async function doesSetup(staff: StaffSession): Promise<boolean> {
  try {
    return await ownsWorkspace(staff);
  } catch (error) {
    logger.warn('[setup] the role of the person is not known', { error: String(error) });
    return false;
  }
}
