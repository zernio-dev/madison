import type { Instrumentation } from 'next';

import { logger } from '@madison/core/logger';
import { errorForLog } from '@madison/errors';

/**
 * An error that no route of ours caught, in one masked line of the log. `digest` is the number that the error page shows as the error id
 * (components/shell/ProblemPage.tsx). In the cloud `VINEXT_QUIET` turns off vinext's own line, which is not masked (wrangler.jsonc).
 */
export const onRequestError: Instrumentation.onRequestError = (error, request, context) => {
  const { digest } = error as { digest?: string };
  // The pattern of the route, never the address: an address can hold a token or an id.
  logger.error(`error ${digest ?? 'with no id'} ${request.method} ${context.routePath}: ${errorForLog(error)}`);
};
