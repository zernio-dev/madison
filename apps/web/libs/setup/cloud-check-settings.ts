import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';

import { isCloudMode } from '@/libs/auth/cloud-staff';

/** The routes of the check settings are of a hosted workspace only: a self-hosted Madison has them in madison.yaml. Before any gate. */
export function requireCloudCheckSettings(): void {
  if (!isCloudMode())
    throw new ApiError({
      code: ErrorCodes.RESOURCE_NOT_FOUND,
      status: 404,
      message: 'This Madison has the settings of its checks in madison.yaml',
    });
}
