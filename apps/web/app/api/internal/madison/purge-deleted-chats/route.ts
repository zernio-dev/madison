import { type NextRequest, NextResponse } from 'next/server';

import { reportError } from '@madison/errors';
import { logger } from '@madison/core/logger';
import { purgeExpiredChats, purgeExpiredRoutines } from '@madison/core/madison';

import { requireBearerSecret } from '@/libs/api/bearer';
import { NO_STORE, withServiceErrors } from '@/libs/api/route';
import { selfHostedOnly } from '@/libs/api/self-hosted-only';

// Each chat asks madison-agentd to purge it first (at most 20 s each); the purge starts no new chat after 240 s.
export const maxDuration = 300;

async function purgeOrFail<T extends object>(what: string, purge: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await purge();
  } catch (error) {
    const text = `The deleted ${what} are still there. The next daily run tries again.`;
    return { error: reportError({ where: `purge of deleted ${what}`, error, text, log: (line) => logger.error(line) }).text };
  }
}

/**
 * The daily purge of deleted chats. madison-agentd posts here once a day (and when it starts), so the purge runs on
 * its timer: every chat deleted more than 30 days ago goes for good, on madison-agentd and in Madison's database, and so
 * does every routine deleted more than 30 days ago (only in the database: madison-agentd keeps no routines).
 */
export const POST = selfHostedOnly(
  withServiceErrors('internal/madison/purge-deleted-chats', async (request: NextRequest) => {
    requireBearerSecret(request, process.env.MADISON_AGENT_CALLBACK_TOKEN);
    // Each purge runs even when the other fails; a failure is logged, answered as a 500 (madison-agentd logs the answer),
    // and tried again on the next day's run.
    const [routines, chats] = [await purgeOrFail('routines', purgeExpiredRoutines), await purgeOrFail('chats', purgeExpiredChats)];
    const failed = 'error' in routines || 'error' in chats;
    return NextResponse.json({ ...chats, routines }, { status: failed ? 500 : 200, headers: NO_STORE });
  }),
);
