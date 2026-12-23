import { z } from 'zod';
import { classifyChange } from '@madison/core/madison/classify-change';
import { touchesGoals } from '@madison/core/madison/find-goal-changed-campaigns';
import { accountDateTime, accountInstant, shiftDate } from '@madison/core/madison/schedule';
import type { AccountChange, ChangeEvent } from '@madison/core/madison/types';
import { fetchGaqlRows, idSchema } from './gaql';
import type { Source, SourceContext } from './types';

const pageSchema = z.object({
  data: z.array(
    z.object({
      event_type: z.string().default('UNKNOWN'),
      event_time: z.string(),
      actor_name: z.string().nullable().optional(),
      object_type: z.string().nullable().optional(),
      object_resource_name: z.string().nullable().optional(),
      application_name: z.string().nullable().optional(),
      changed_fields: z.array(z.string()).nullable().optional(),
      extra_data: z.string().optional().catch(undefined),
    }),
  ),
  paging: z.object({ after: z.string().nullable().optional() }).optional(),
});

const changedSideSchema = z.record(z.string(), z.record(z.string(), z.unknown())).nullish();
const extraDataSchema = z.object({ old: changedSideSchema, new: changedSideSchema });

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Google wraps each side in one key named after the resource type (`{ campaignBudget: {...} }`) and repeats the
 * resource name the event already carries; both are dropped so only the changed fields are stored.
 * A payload that does not read costs the change its values, never the sweep its change history: a throw here
 * would fail the source every hour until the row left the lookback.
 */
function readChangedFields(extraData: string | undefined): Pick<AccountChange, 'old' | 'new'> {
  const parsed = extraDataSchema.safeParse(extraData ? parseJson(extraData) : null);
  if (!parsed.success) return {};
  const sides: Pick<AccountChange, 'old' | 'new'> = {};
  for (const side of ['old', 'new'] as const) {
    const [resource = {}] = Object.values(parsed.data[side] ?? {});
    const fields = Object.entries(resource).filter(([field]) => field !== 'resourceName');
    if (fields.length > 0) sides[side] = Object.fromEntries(fields);
  }
  return sides;
}

const firstId = (text: unknown, pattern: RegExp): string | null => (typeof text === 'string' ? (pattern.exec(text)?.[1] ?? null) : null);

interface NamedIds {
  campaignId: string | null;
  adGroupId: string | null;
  budgetId: string | null;
}

/** The ids a resource name spells out; `campaignBudgets/{id}` is a budget id, so it is not read as a campaign. */
function idsNamedBy({ resourceName, old, new: next }: AccountChange): NamedIds {
  return {
    campaignId:
      firstId(resourceName, /\/campaign(?!Budgets)[A-Za-z]*\/(\d+)/) ?? firstId(next?.campaign ?? old?.campaign, /\/campaigns\/(\d+)/),
    adGroupId: firstId(resourceName, /\/adGroup[A-Za-z]*\/(\d+)/),
    budgetId: firstId(resourceName, /\/campaignBudgets\/(\d+)/),
  };
}

const ownerRowSchema = z.object({
  campaign: z.object({ id: idSchema }),
  adGroup: z.object({ id: idSchema }).optional(),
  campaignBudget: z.object({ id: idSchema }).optional(),
});
type OwnerRow = z.infer<typeof ownerRowSchema>;

/** The insights route refuses a query over 10,000 characters; 400 ids of 12 digits stay well under it. */
const IDS_PER_LOOKUP = 400;

/** Owned id -> the one campaign that holds it; a budget shared by several campaigns belongs to none of them. */
async function findOwningCampaigns({
  context,
  ids,
  query,
  ownedId,
}: {
  context: SourceContext;
  ids: string[];
  query: (idList: string) => string;
  ownedId: (row: OwnerRow) => string | undefined;
}): Promise<Map<string, string>> {
  const owners = new Map<string, Set<string>>();
  for (let from = 0; from < ids.length; from += IDS_PER_LOOKUP) {
    const rows = await fetchGaqlRows({
      context,
      query: query(ids.slice(from, from + IDS_PER_LOOKUP).join(', ')),
      rowSchema: ownerRowSchema,
    });
    for (const row of rows) {
      const owned = ownedId(row);
      if (owned) owners.set(owned, (owners.get(owned) ?? new Set()).add(row.campaign.id));
    }
  }
  return new Map([...owners].flatMap(([owned, campaigns]) => (campaigns.size === 1 ? [[owned, [...campaigns][0]] as const] : [])));
}

/** The campaign of each change that does not name one: asked of Google once for the ad groups and once for the budgets. */
async function findCampaigns({ context, named }: { context: SourceContext; named: NamedIds[] }): Promise<(ids: NamedIds) => string | null> {
  const unplaced = named.filter((ids) => !ids.campaignId);
  const distinct = (pick: (ids: NamedIds) => string | null) => [...new Set(unplaced.flatMap((ids) => pick(ids) ?? []))];
  const byAdGroup = await findOwningCampaigns({
    context,
    ids: distinct((ids) => ids.adGroupId),
    ownedId: (row) => row.adGroup?.id,
    query: (idList) => `SELECT ad_group.id, campaign.id FROM ad_group WHERE ad_group.id IN (${idList})`,
  });
  const byBudget = await findOwningCampaigns({
    context,
    ids: distinct((ids) => ids.budgetId),
    ownedId: (row) => row.campaignBudget?.id,
    query: (idList) => `SELECT campaign.id, campaign_budget.id FROM campaign WHERE campaign_budget.id IN (${idList})`,
  });
  return (ids) => ids.campaignId ?? byAdGroup.get(ids.adGroupId ?? '') ?? byBudget.get(ids.budgetId ?? '') ?? null;
}

const MAX_PAGES = 10;
/** Google keeps 30 days of change history and the route 400s an older `since`; a longer outage resumes from here. */
const MAX_LOOKBACK_DAYS = 28;

type ActivityRow = z.infer<typeof pageSchema>['data'][number];

/** Rows newer than the cursor, newest first; the route pages backwards in time, so running out of pages leaves the oldest unread. */
async function readNewRows({ context, cursor }: { context: SourceContext; cursor: string }): Promise<ActivityRow[]> {
  const oldestDate = shiftDate(context.clock.date, -MAX_LOOKBACK_DAYS);
  const cursorDate = cursor.slice(0, 10);
  const since = cursorDate < oldestDate ? oldestDate : cursorDate;
  const rows: ActivityRow[] = [];
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await context.client.get(
      '/api/v1/ads/activity',
      {
        accountId: context.config.socialAccountId,
        adAccountId: context.config.customerId,
        since,
        until: context.clock.date,
        limit: '200',
        after,
      },
      pageSchema,
    );
    rows.push(...result.data.filter((row) => row.event_time > cursor));
    after = result.paging?.after ?? undefined;
    if (!after) return rows;
  }
  context.logger.warn('Change history has more pages than one sweep reads: the changes older than these are not stored', {
    pages: MAX_PAGES,
    read: rows.length,
    olderThan: after,
  });
  return rows;
}

/** `change_event` rows newer than the stored cursor; with no cursor yet the first sweep starts at now and reads nothing. */
export const fetchChangeEvents: Source<'change-events'> = {
  key: 'change-events',
  async fetch(context): Promise<ChangeEvent[]> {
    const { config } = context;
    const rows = await readNewRows({
      context,
      cursor: context.changeEventCursor ?? accountDateTime({ now: context.now, timeZone: config.timeZone }),
    });
    const changes = rows.map((row): AccountChange => ({
      operation: row.event_type,
      resourceType: row.object_type ?? null,
      resourceName: row.object_resource_name ?? null,
      client: row.application_name ?? null,
      ...readChangedFields(row.extra_data),
    }));
    const named = changes.map(idsNamedBy);
    const campaignOf = await findCampaigns({ context, named });
    return rows.map((row, index) => {
      const changedFields = row.changed_fields ?? [];
      return {
        eventTime: row.event_time,
        at: accountInstant({ dateTime: row.event_time, timeZone: config.timeZone }),
        actor: row.actor_name ?? null,
        campaignId: campaignOf(named[index]),
        adGroupId: named[index].adGroupId,
        changedFields,
        severity: touchesGoals({ change: changes[index], changedFields })
          ? 'warn'
          : classifyChange({ resourceType: changes[index].resourceType, changedFields, config }),
        change: changes[index],
      };
    });
  },
};
