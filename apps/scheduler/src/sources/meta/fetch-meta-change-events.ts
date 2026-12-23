import { z } from 'zod';
import {
  IGNORED_META_EVENTS,
  metaChangeEvent,
  metaInstant,
  metaObjectsNamedBy,
  type MetaActivityRow,
  type MetaObjects,
} from '@madison/core/madison/meta-activity';
import { accountDateTime, shiftDate } from '@madison/core/madison/schedule';
import type { ChangeEvent } from '@madison/core/madison/types';
import type { Source, SourceContext } from '../types';
import { fetchMetaAdSets } from './fetch-meta-campaigns';

export const metaActivityPageSchema = z.object({
  data: z.array(
    z.object({
      event_type: z.string().default('unknown'),
      event_time: z.string(),
      translated_event_type: z.string().nullable().optional(),
      actor_id: z.coerce.string().nullable().optional(),
      actor_name: z.string().nullable().optional(),
      application_id: z.coerce.string().nullable().optional(),
      application_name: z.string().nullable().optional(),
      object_id: z.coerce.string().nullable().optional(),
      object_name: z.string().nullable().optional(),
      object_type: z.string().nullable().optional(),
      extra_data: z.string().optional().catch(undefined),
    }),
  ),
  paging: z.object({ after: z.string().nullable().optional() }).nullable().optional(),
});

export type LocalActivityRow = MetaActivityRow & { localTime: string };

const MAX_PAGES = 10;
/** Meta keeps the activity log far longer; past this an outage resumes from here, as Google's does. */
const MAX_LOOKBACK_DAYS = 28;

async function readNewRows({ context, cursor }: { context: SourceContext; cursor: string }): Promise<LocalActivityRow[]> {
  const { config } = context;
  const oldestDate = shiftDate(context.clock.date, -MAX_LOOKBACK_DAYS);
  const cursorDate = shiftDate(cursor.slice(0, 10), -1);
  const rows: LocalActivityRow[] = [];
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await context.client.get(
      '/api/v1/ads/activity',
      {
        accountId: config.socialAccountId,
        adAccountId: config.customerId,
        since: cursorDate < oldestDate ? oldestDate : cursorDate,
        until: shiftDate(context.clock.date, 1),
        limit: '200',
        after,
      },
      metaActivityPageSchema,
    );
    for (const row of result.data) {
      const localTime = accountDateTime({ now: metaInstant(row.event_time), timeZone: config.timeZone });
      if (localTime > cursor && !IGNORED_META_EVENTS.test(row.event_type)) rows.push({ ...row, localTime });
    }
    after = result.paging?.after ?? undefined;
    if (!after || result.data.every((row) => accountDateTime({ now: metaInstant(row.event_time), timeZone: config.timeZone }) <= cursor))
      return rows;
  }
  context.logger.warn('Meta activity has more pages than one sweep reads: the changes older than these are not stored', {
    pages: MAX_PAGES,
    read: rows.length,
  });
  return rows;
}

/**
 * The ads sync knows removed objects too; the live ad sets answer for one it has not synced yet, and for a sweep without a database.
 * Rows that name no ad or ad set ask the sync nothing. A failed ask throws, so the source fails and its changes are read again.
 */
async function objectsOf({ context, rows }: { context: SourceContext; rows: MetaActivityRow[] }): Promise<MetaObjects> {
  const ids = metaObjectsNamedBy(rows);
  const named = ids.adIds.length > 0 || ids.adSetIds.length > 0;
  const stored = named ? await context.findMetaObjects?.(ids) : undefined;
  const objects: MetaObjects = stored ?? {
    adSetOfAd: new Map(),
    campaignOfAdSet: new Map(),
    adSetNames: new Map(),
    campaignNames: new Map(),
  };
  if (ids.adSetIds.every((id) => objects.campaignOfAdSet.has(id)) && ids.adIds.length === 0) return objects;
  for (const adSet of await fetchMetaAdSets(context)) {
    if (adSet.platformCampaignId && !objects.campaignOfAdSet.has(adSet.platformAdSetId))
      objects.campaignOfAdSet.set(adSet.platformAdSetId, adSet.platformCampaignId);
  }
  return objects;
}

/** Rows as account changes, placed on their campaigns: Meta files an ad set's change, and an ad's, under the ad set or nothing. */
export async function metaChangeEvents({ context, rows }: { context: SourceContext; rows: LocalActivityRow[] }): Promise<ChangeEvent[]> {
  if (rows.length === 0) return [];
  const objects = await objectsOf({ context, rows });
  return rows.map((row) => metaChangeEvent({ row, eventTime: row.localTime, objects, config: context.config }));
}

/** The Meta ad account's activity newer than the stored cursor, as account changes. */
export const fetchMetaChangeEvents: Source<'change-events'> = {
  key: 'change-events',
  async fetch(context): Promise<ChangeEvent[]> {
    const rows = await readNewRows({
      context,
      cursor: context.changeEventCursor ?? accountDateTime({ now: context.now, timeZone: context.config.timeZone }),
    });
    return metaChangeEvents({ context, rows });
  },
};
