import { sql } from 'drizzle-orm';
import { NextResponse } from 'next/server';

import { getDb } from '@madison/core/db';
import { logger } from '@madison/core/logger';

import { NO_STORE } from '@/libs/api/route';

/** How long an answer is used again: a deploy asks every 6 seconds, so each of its calls gets a new one. */
const KEEP_MS = 5_000;

/** The last answer of this instance: a plain value, never a call that is still open, which on Workers belongs to one request. */
let last: { ok: boolean; at: number } | null = null;

function answer(ok: boolean): NextResponse {
  return ok
    ? NextResponse.json({ status: 'ok' }, { headers: NO_STORE })
    : NextResponse.json({ status: 'unavailable' }, { status: 503, headers: NO_STORE });
}

/**
 * Is the web app up, and does its database answer? Public, with no data in the answer: the cloud deploy
 * (.github/workflows/cloud-deploy.yml) waits for a 200 here after each deploy. `now()` is volatile, so Hyperdrive
 * sends it to the database instead of answering from its cache. Anyone can call it, so an instance asks once in 5 seconds.
 */
export async function GET(): Promise<NextResponse> {
  const age = last ? Date.now() - last.at : KEEP_MS;
  if (last && age >= 0 && age < KEEP_MS) return answer(last.ok);
  let ok = true;
  try {
    await getDb().execute(sql`select now()`);
  } catch (error) {
    ok = false;
    logger.warn('Health check: the database did not answer', { error });
  }
  last = { ok, at: Date.now() };
  return answer(ok);
}
