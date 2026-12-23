import { sql } from 'drizzle-orm';
import { NextResponse } from 'next/server';

import { getDb } from '@madison/core/db';
import { logger } from '@madison/core/logger';

import { NO_STORE } from '@/libs/api/route';

/**
 * Is the web app up, and does its database answer? Public, with no data in the answer: the cloud deploy
 * (.github/workflows/cloud-deploy.yml) waits for a 200 here after each deploy. `now()` is volatile, so Hyperdrive
 * sends it to the database instead of answering from its cache.
 */
export async function GET(): Promise<NextResponse> {
  try {
    await getDb().execute(sql`select now()`);
    return NextResponse.json({ status: 'ok' }, { headers: NO_STORE });
  } catch (error) {
    logger.warn('Health check: the database did not answer', { error });
    return NextResponse.json({ status: 'unavailable' }, { status: 503, headers: NO_STORE });
  }
}
