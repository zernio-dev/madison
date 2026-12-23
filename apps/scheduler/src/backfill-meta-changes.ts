import { accountClock, accountDateTime, accountInstant, shiftDate } from '@madison/core/madison/schedule';
import { IGNORED_META_EVENTS, metaInstant } from '@madison/core/madison/meta-activity';
import type { MadisonConfig } from '@madison/core/madison/config';
import { findOldestChangeAt, replaceChangesUpTo } from '@madison/core/madison/repositories/events.repository';
import { zernioReads } from '@madison/core/ads/zernio-reads';
import { findState } from '@madison/core/madison/repositories/state.repository';
import type { MadisonDb } from '@madison/core/madison/types';
import type { SourceContext, SourceLogger } from './sources';
import { metaActivityPageSchema, metaChangeEvents, type LocalActivityRow } from './sources/meta/fetch-meta-change-events';
import type { ZernioClient } from './zernio-client';

const MAX_PAGES = 200;

export interface BackfillResult {
  since: string;
  upTo: string;
  read: number;
  stored: number;
  automated: number;
  removed: number;
  dryRun: boolean;
}

/**
 * Rewrites the Meta account's stored changes from Meta's activity log, up to the sweep's cursor: what is newer is the sweep's to store. By
 * default it reaches back as far as the Google account's change history. Run it again freely: it replaces what it wrote.
 */
export async function backfillMetaChanges({
  db,
  client,
  config,
  google,
  now,
  logger,
  since,
  dryRun,
}: {
  db: MadisonDb;
  client: ZernioClient;
  config: MadisonConfig;
  google: MadisonConfig;
  now: Date;
  logger: SourceLogger;
  since?: string;
  dryRun: boolean;
}): Promise<BackfillResult> {
  const state = await findState(db, { workspaceId: config.workspaceId, customerId: config.customerId });
  const cursor = state?.changeEventCursor;
  if (!cursor) throw new Error('The Meta account has no change cursor: let an hourly sweep run first');
  const oldestGoogle = await findOldestChangeAt(db, { workspaceId: google.workspaceId, customerId: google.customerId });
  const from = since ?? oldestGoogle?.toISOString().slice(0, 10);
  if (!from) throw new Error('The Google account has no stored change to match: pass `since`');
  const clock = accountClock({ now, timeZone: config.timeZone });
  const rows: LocalActivityRow[] = [];
  let read = 0;
  let after: string | undefined;
  for (let page = 0; ; page++) {
    if (page === MAX_PAGES) throw new Error(`Meta activity has more than ${MAX_PAGES} pages since ${from}: nothing was written`);
    const result = await client.get(
      '/api/v1/ads/activity',
      {
        accountId: config.socialAccountId,
        adAccountId: config.customerId,
        since: from,
        until: shiftDate(clock.date, 1),
        limit: '200',
        after,
      },
      metaActivityPageSchema,
    );
    read += result.data.length;
    for (const row of result.data) {
      const localTime = accountDateTime({ now: metaInstant(row.event_time), timeZone: config.timeZone });
      if (localTime <= cursor && !IGNORED_META_EVENTS.test(row.event_type)) rows.push({ ...row, localTime });
    }
    after = result.paging?.after ?? undefined;
    if (!after) break;
  }
  const context: SourceContext = {
    kind: 'hourly',
    client,
    config,
    now,
    clock,
    logger,
    sleep: async () => {},
    changeEventCursor: cursor,
    readOwnRuleIds: async () => ({}), // the change history reads no rule
    unfollowedRuleIds: new Set(),
    findMetaObjects: (ids) => zernioReads().findMetaObjects({ customerId: config.customerId, ...ids }),
  };
  const events = await metaChangeEvents({ context, rows });
  const upTo = accountInstant({ dateTime: cursor, timeZone: config.timeZone });
  const removed = dryRun
    ? 0
    : await replaceChangesUpTo(db, { workspaceId: config.workspaceId, customerId: config.customerId, upTo, events });
  return {
    since: from,
    upTo: upTo.toISOString(),
    read,
    stored: events.length,
    automated: events.filter((event) => event.change.activity?.automated).length,
    removed,
    dryRun,
  };
}
