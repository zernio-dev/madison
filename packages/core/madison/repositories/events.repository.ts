import { and, asc, between, count, desc, eq, gte, inArray, isNotNull, isNull, like, lt, lte, ne, or, sql } from 'drizzle-orm';
import { inCustomers, type CustomerScope } from './customer-scope';
import {
  CHANGE_HISTORY_REPORT,
  GOOGLE_CLIENTS,
  GOOGLE_REPORT_ACTORS,
  PLATFORM_ACTORS,
  STAFF_CLIENTS,
  staffEmailDomains,
} from '../classify-change';
import { madisonEvents } from '../../db/schema/madison-events';
import { madisonFindings } from '../../db/schema/madison-findings';
import type {
  ChangeEvent,
  ChangeFacet,
  ChangeFilter,
  ChangeOrigin,
  EventFilter,
  EventRow,
  EventType,
  FeedFilter,
  MadisonDb,
  MadisonQueries,
  ScopeRow,
  SweepKind,
} from '../types';
import { CHANGE_CHECK_KEY } from './findings.repository';

/**
 * The export stamps one row per action with the second its first change landed, while the API stamps every change
 * of that action. Within 3 seconds pairs every export row with the API changes of the same action; the
 * export also has kinds that the API never reports.
 */
const SAME_ACTION_SECONDS = 3;
const DELETE_BATCH = 200;

const notAboutAChange = and(
  ne(madisonEvents.type, 'change'),
  or(
    isNull(madisonEvents.findingId),
    sql`${madisonEvents.findingId} not in (select ${madisonFindings.id} from ${madisonFindings} where ${madisonFindings.workspaceId} = ${madisonEvents.workspaceId} and ${madisonFindings.checkKey} = ${CHANGE_CHECK_KEY})`,
  ),
);

const CHANGE_FACETS = {
  actor: sql<string | null>`${madisonEvents.actor}`,
  resourceType: sql<string | null>`${madisonEvents.details}->'change'->>'resourceType'`,
  operation: sql<string | null>`${madisonEvents.details}->'change'->>'operation'`,
  client: sql<string | null>`${madisonEvents.details}->'change'->>'client'`,
} satisfies Record<ChangeFacet, unknown>;

/** Who made a change, the way `changeOrigin` in classify-change.ts decides it, for filters and facets in SQL. */
/** A function: the staff's email domains are the workspace's. */
const changeOriginSql = () => sql<ChangeOrigin>`case
  when ${madisonEvents.details}->'change'->'activity'->>'automated' = 'true' then 'automation'
  when ${CHANGE_FACETS.client} = ${CHANGE_HISTORY_REPORT} then case when ${inArray(madisonEvents.actor, GOOGLE_REPORT_ACTORS)} then 'platform' else 'staff' end
  when ${or(...staffEmailDomains().map((domain) => like(madisonEvents.actor, `%${domain}`))) ?? sql`false`} then 'staff'
  when ${inArray(CHANGE_FACETS.client, STAFF_CLIENTS)} then 'staff'
  when ${inArray(CHANGE_FACETS.client, GOOGLE_CLIENTS)} then 'platform'
  when ${inArray(madisonEvents.actor, PLATFORM_ACTORS)} then 'platform'
  when ${madisonEvents.actor} is null then 'platform'
  else 'staff' end`;

function changeClauses({ resourceType, operation, client }: ChangeFilter = {}) {
  return [
    ...(resourceType ? [sql`${CHANGE_FACETS.resourceType} = ${resourceType}`] : []),
    ...(operation ? [sql`${CHANGE_FACETS.operation} = ${operation}`] : []),
    ...(client ? [sql`${CHANGE_FACETS.client} = ${client}`] : []),
  ];
}

function matching({
  workspaceId,
  customerId,
  since,
  until,
  severity,
  type,
  withoutChanges,
  actor,
  origin,
  hideAutomation,
  change,
  campaignId,
  adGroupId,
  onCampaigns,
}: EventFilter) {
  return and(
    eq(madisonEvents.workspaceId, workspaceId),
    inCustomers(madisonEvents.customerId, customerId),
    ...(onCampaigns ? [or(isNull(madisonEvents.campaignId), inArray(madisonEvents.campaignId, onCampaigns))] : []),
    ...(since ? [gte(madisonEvents.at, since)] : []),
    ...(until ? [lt(madisonEvents.at, until)] : []),
    ...(severity ? [eq(madisonEvents.severity, severity)] : []),
    ...(type ? [eq(madisonEvents.type, type)] : []),
    ...(withoutChanges ? [notAboutAChange] : []),
    ...(actor ? [eq(madisonEvents.actor, actor)] : []),
    ...(origin ? [sql`${changeOriginSql()} = ${origin}`] : []),
    ...(hideAutomation ? [sql`${changeOriginSql()} <> 'automation'`] : []),
    ...(campaignId ? [eq(madisonEvents.campaignId, campaignId)] : []),
    ...(adGroupId ? [eq(madisonEvents.adGroupId, adGroupId)] : []),
    ...changeClauses(change),
  );
}

export async function listEvents(
  db: MadisonDb,
  { limit, offset = 0, after, ...filter }: EventFilter & { limit: number; offset?: number; after?: Pick<EventRow, 'at' | 'id'> },
): Promise<EventRow[]> {
  // The events that come after this one in the list, whatever was added since at its top.
  const later = after && or(lt(madisonEvents.at, after.at), and(eq(madisonEvents.at, after.at), lt(madisonEvents.id, after.id)));
  return db
    .select()
    .from(madisonEvents)
    .where(and(matching(filter), later))
    .orderBy(desc(madisonEvents.at), desc(madisonEvents.id))
    .limit(limit)
    .offset(offset);
}

/** One change of the workspace on these accounts by its id; null for any other event. */
export async function findChange(
  db: MadisonDb,
  { workspaceId, customerId, eventId }: { workspaceId: string; customerId: CustomerScope; eventId: string },
): Promise<EventRow | null> {
  const [row] = await db
    .select()
    .from(madisonEvents)
    .where(
      and(
        eq(madisonEvents.workspaceId, workspaceId),
        eq(madisonEvents.id, eventId),
        inCustomers(madisonEvents.customerId, customerId),
        eq(madisonEvents.type, 'change'),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** The account changes a person made, or the ones the platform made on its own, newest first. */
export async function listChangesByOrigin(
  db: MadisonDb,
  { origin, limit, ...filter }: FeedFilter & Pick<EventFilter, 'onCampaigns'> & { origin: ChangeOrigin; limit: number },
): Promise<EventRow[]> {
  return listEvents(db, { ...filter, type: 'change', origin, limit });
}

/** The campaigns someone on staff changed since `since`, each once. */
export async function listStaffChangedCampaignIds(
  db: MadisonDb,
  { workspaceId, customerId, since }: { workspaceId: string; customerId: CustomerScope; since: Date },
): Promise<string[]> {
  const rows = await db
    .select({ campaignId: madisonEvents.campaignId })
    .from(madisonEvents)
    .where(and(matching({ workspaceId, customerId, since, type: 'change', origin: 'staff' }), isNotNull(madisonEvents.campaignId)))
    .groupBy(madisonEvents.campaignId);
  return rows.flatMap((row) => (row.campaignId ? [row.campaignId] : []));
}

export async function countEvents(db: MadisonDb, filter: EventFilter): Promise<number> {
  const [row] = await db.select({ total: count() }).from(madisonEvents).where(matching(filter));
  return row?.total ?? 0;
}

/** The values one facet takes among the account changes behind the filter, most frequent first. */
export async function listChangeValues(db: MadisonDb, { facet, ...filter }: EventFilter & { facet: ChangeFacet }): Promise<string[]> {
  const value = CHANGE_FACETS[facet];
  const rows = await db
    .select({ value })
    .from(madisonEvents)
    .where(and(matching({ ...filter, type: 'change' }), sql`${value} is not null`))
    .groupBy(value)
    .orderBy(desc(count()), value);
  return rows.flatMap((row) => (row.value ? [row.value] : []));
}

const SWEEP_FINDING_CHANGES = ['opened', 'escalated'] as const satisfies EventType[];
export type SweepFindingChange = (typeof SWEEP_FINDING_CHANGES)[number];
const isSweepFindingChange = (type: EventType): type is SweepFindingChange =>
  (SWEEP_FINDING_CHANGES as readonly EventType[]).includes(type);

export async function listSweepFindingChanges(
  db: MadisonDb,
  { workspaceId, sweepId, customerId }: { workspaceId: string; sweepId: string; customerId: CustomerScope },
): Promise<Array<{ findingId: string; type: SweepFindingChange }>> {
  const rows = await db
    .select({ findingId: madisonEvents.findingId, type: madisonEvents.type })
    .from(madisonEvents)
    .where(
      and(
        eq(madisonEvents.workspaceId, workspaceId),
        inCustomers(madisonEvents.customerId, customerId),
        eq(madisonEvents.sweepId, sweepId),
        inArray(madisonEvents.type, [...SWEEP_FINDING_CHANGES]),
      ),
    );
  return rows.flatMap(({ findingId, type }) => (findingId && isSweepFindingChange(type) ? [{ findingId, type }] : []));
}

/** The findings, of these, that were escalated at some point. */
export async function listEscalatedFindingIds(
  db: MadisonDb,
  { workspaceId, customerId, findingIds }: { workspaceId: string; customerId: CustomerScope; findingIds: string[] },
): Promise<Set<string>> {
  if (findingIds.length === 0) return new Set();
  const rows = await db
    .select({ findingId: madisonEvents.findingId })
    .from(madisonEvents)
    .where(
      and(
        eq(madisonEvents.workspaceId, workspaceId),
        inCustomers(madisonEvents.customerId, customerId),
        eq(madisonEvents.type, 'escalated'),
        inArray(madisonEvents.findingId, findingIds),
      ),
    )
    .groupBy(madisonEvents.findingId);
  return new Set(rows.flatMap(({ findingId }) => (findingId ? [findingId] : [])));
}

export async function listEventScopes(
  db: MadisonDb,
  { workspaceId, customerId }: { workspaceId: string; customerId: CustomerScope },
): Promise<ScopeRow[]> {
  return db
    .select({ campaignId: madisonEvents.campaignId, adGroupId: madisonEvents.adGroupId })
    .from(madisonEvents)
    .where(
      and(
        eq(madisonEvents.workspaceId, workspaceId),
        inCustomers(madisonEvents.customerId, customerId),
        isNotNull(madisonEvents.campaignId),
      ),
    )
    .groupBy(madisonEvents.campaignId, madisonEvents.adGroupId);
}

function sameActionAs(event: ChangeEvent & { actor: string }) {
  const second = Math.floor(event.at.getTime() / 1000);
  return and(
    eq(madisonEvents.actor, event.actor),
    between(madisonEvents.at, new Date((second - SAME_ACTION_SECONDS) * 1000), new Date((second + SAME_ACTION_SECONDS) * 1000)),
  );
}

/**
 * Deletes the rows imported from an export that stand for the same action as one of `events` read from the API,
 * which carry its old and new values. One imported row can stand for several API changes of that action.
 */
export async function deleteImportedSameActions(
  tx: MadisonQueries,
  { workspaceId, events, customerId }: { workspaceId: string; events: ChangeEvent[]; customerId: CustomerScope },
): Promise<void> {
  const withActor = events.filter((event): event is ChangeEvent & { actor: string } => event.actor !== null);
  for (let start = 0; start < withActor.length; start += DELETE_BATCH) {
    await tx
      .delete(madisonEvents)
      .where(
        and(
          eq(madisonEvents.workspaceId, workspaceId),
          inCustomers(madisonEvents.customerId, customerId),
          eq(madisonEvents.type, 'change'),
          sql`${CHANGE_FACETS.client} = ${CHANGE_HISTORY_REPORT}`,
          or(...withActor.slice(start, start + DELETE_BATCH).map(sameActionAs)),
        ),
      );
  }
}

export async function writeChanges(
  tx: MadisonQueries,
  { workspaceId, events, customerId, sweepId }: { workspaceId: string; events: ChangeEvent[]; customerId: string; sweepId: string | null },
): Promise<void> {
  if (events.length === 0) return;
  await tx.insert(madisonEvents).values(
    events.map((event) => ({
      workspaceId,
      customerId,
      type: 'change' as const,
      at: event.at,
      severity: event.severity,
      campaignId: event.campaignId,
      adGroupId: event.adGroupId,
      actor: event.actor,
      details: { change: event.change },
      sweepId,
    })),
  );
}

const CHANGES_PER_INSERT = 200;

/**
 * Replaces an account's stored changes up to `upTo` with `events`, in one transaction; anything newer belongs to the sweeps.
 * @lintignore Read by apps/scheduler/, which knip does not scan.
 */
export async function replaceChangesUpTo(
  db: MadisonDb,
  { workspaceId, customerId, upTo, events }: { workspaceId: string; customerId: string; upTo: Date; events: ChangeEvent[] },
): Promise<number> {
  return db.transaction(async (tx) => {
    const removed = await tx
      .delete(madisonEvents)
      .where(
        and(
          eq(madisonEvents.workspaceId, workspaceId),
          eq(madisonEvents.customerId, customerId),
          eq(madisonEvents.type, 'change'),
          lte(madisonEvents.at, upTo),
        ),
      )
      .returning({ id: madisonEvents.id });
    for (let start = 0; start < events.length; start += CHANGES_PER_INSERT) {
      await writeChanges(tx, { workspaceId, events: events.slice(start, start + CHANGES_PER_INSERT), customerId, sweepId: null });
    }
    return removed.length;
  });
}

/**
 * When the oldest stored change of an account happened.
 * @lintignore Read by apps/scheduler/, which knip does not scan.
 */
export async function findOldestChangeAt(
  db: MadisonDb,
  { workspaceId, customerId }: { workspaceId: string; customerId: string },
): Promise<Date | null> {
  const [oldest] = await db
    .select({ at: madisonEvents.at })
    .from(madisonEvents)
    .where(and(eq(madisonEvents.workspaceId, workspaceId), eq(madisonEvents.customerId, customerId), eq(madisonEvents.type, 'change')))
    .orderBy(asc(madisonEvents.at))
    .limit(1);
  return oldest?.at ?? null;
}

export async function recordRunFailure(
  db: MadisonDb,
  {
    workspaceId,
    customerId,
    sweepId,
    kind,
    status,
    error,
    at,
  }: {
    workspaceId: string;
    customerId: string;
    sweepId: string;
    kind: SweepKind;
    status: 'failed' | 'parked';
    error: string | null;
    at: Date;
  },
): Promise<void> {
  await db.insert(madisonEvents).values({
    workspaceId,
    customerId,
    type: 'run-failed',
    at,
    severity: status === 'failed' ? 'critical' : 'warn',
    actor: 'madison',
    details: { run: { kind, status, error } },
    sweepId,
  });
}
