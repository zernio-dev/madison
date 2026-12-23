import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';

import { NO_STORE } from '@/libs/api/route';
import { isCloudMode } from '@/libs/auth/cloud-staff';

/**
 * A route of madison-agentd's callbacks (api/internal/madison: a bearer secret, no person): a hosted Madison
 * (MADISON_MODE=cloud) has no madison-agentd, so there the route does not exist (404), before any check of who calls. Its
 * work runs in the workspace object and the cloud's queue instead. A self-hosted install is as before.
 */
export function selfHostedOnly<Args extends unknown[]>(
  handler: (...args: Args) => Promise<Response>,
): (...args: Args) => Promise<Response> {
  return async (...args) => {
    if (!isCloudMode()) return handler(...args);
    const response = new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'Not found' }).toResponse();
    response.headers.set('Cache-Control', NO_STORE['Cache-Control']);
    return response;
  };
}
