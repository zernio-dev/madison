import { createHash, timingSafeEqual } from 'node:crypto';

import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';

const digest = (value: string) => createHash('sha256').update(value).digest();

/**
 * A 401 unless the request carries `Authorization: Bearer <secret>`. Hashed first, so the comparison takes the same time
 * whatever the length. An unset or empty secret refuses everyone, so a missing env var never opens the route.
 */
export function requireBearerSecret(request: Request, secret: string | undefined): void {
  const given = request.headers.get('authorization') ?? '';
  if (!secret || !timingSafeEqual(digest(given), digest(`Bearer ${secret}`))) {
    throw new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Invalid or missing bearer token' });
  }
}
