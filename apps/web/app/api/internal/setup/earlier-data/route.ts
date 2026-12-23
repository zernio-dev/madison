import { type NextRequest, NextResponse } from 'next/server';

import { requireBearerSecret } from '@/libs/api/bearer';
import { NO_STORE, withServiceErrors } from '@/libs/api/route';
import { setupAsks, setupStops, setupToken } from '@/libs/setup/earlier-data';

/**
 * `scripts/setup` asks here, from this computer, while it waits for the person's choice about the earlier data. Only with the
 * token of that run of setup. The answer is the choice and nothing else: `keep`, `fresh` or null (none yet).
 */
export const GET = withServiceErrors('internal/setup/earlier-data', async (request: NextRequest) => {
  requireBearerSecret(request, setupToken() ?? undefined);
  return NextResponse.json({ choice: setupAsks() }, { headers: NO_STORE });
});

/** Setup stopped and deletes nothing (Ctrl-C, or a stop after "fresh" before compose down). Only with the token of that run of setup. */
export const DELETE = withServiceErrors('internal/setup/earlier-data', async (request: NextRequest) => {
  requireBearerSecret(request, setupToken() ?? undefined);
  setupStops();
  return NextResponse.json({ choice: null }, { headers: NO_STORE });
});
