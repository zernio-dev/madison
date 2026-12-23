import { and, count, desc, eq, gte, inArray, lt, ne, or, sql, type SQL } from 'drizzle-orm';
import { inCustomers, type CustomerScope } from './customer-scope';
import { madisonEvents } from '../../db/schema/madison-events';
import { madisonFindings } from '../../db/schema/madison-findings';
import type { ReconcilePlan, ResolvedFinding } from '../reconcile-findings';
import { shownAsImportant } from './reviews.repository';
import type {
  FeedFilter,
  FindingFilter,
  FindingRow,
  LiveCount,
  LiveFinding,
  MadisonDb,
  MadisonQueries,
  ScopeRow,
  Severity,
} from '../types';

const LIVE_STATES = ['open', 'acked', 'snoozed'] as const;
/** Live and not cleared by staff: what counts as an open problem. */
const OPEN_STATES = ['open', 'snoozed'] as const;

/** The retired check that turned account changes into findings: no check writes it any more, and the rows it left are never listed. */
export const CHANGE_CHECK_KEY: string = 'unexpected-change';
const notTheRetiredCheck = sql`${madisonFindings.checkKey} <> ${CHANGE_CHECK_KEY}`;

export async function listLiveFindings(
  db: MadisonDb,
  { workspaceId, customerId }: { workspaceId: string; customerId: CustomerScope },
): Promise<LiveFinding[]> {
  return db
    .select({
      id: madisonFindings.id,
      key: madisonFindings.key,
      checkKey: madisonFindings.checkKey,
      lifecycle: madisonFindings.lifecycle,
      severity: madisonFindings.severity,
      state: madisonFindings.state,
      firstSeenAt: madisonFindings.firstSeenAt,
      lastSeenAt: madisonFindings.lastSeenAt,
      occurrences: madisonFindings.occurrences,
      snoozedUntil: madisonFindings.snoozedUntil,
      scope: madisonFindings.scope,
      evidence: madisonFindings.evidence,
    })
    .from(madisonFindings)
    .where(
      and(
        eq(madisonFindings.workspaceId, workspaceId),
        inCustomers(madisonFindings.customerId, customerId),
        ne(madisonFindings.state, 'resolved'),
      ),
    );
}

/**
 * The conditions that resolved since `since`, the ones a new detection of the same key may revive.
 *
 * @lintignore Read by apps/scheduler/, which knip does not scan.
 */
export async function listRecentlyResolvedFindings(
  db: MadisonDb,
  { workspaceId, customerId, since }: { workspaceId: string; customerId: CustomerScope; since: Date },
): Promise<ResolvedFinding[]> {
  const rows = await db
    .select({
      id: madisonFindings.id,
      key: madisonFindings.key,
      checkKey: madisonFindings.checkKey,
      lifecycle: madisonFindings.lifecycle,
      severity: madisonFindings.severity,
      state: madisonFindings.state,
      firstSeenAt: madisonFindings.firstSeenAt,
      lastSeenAt: madisonFindings.lastSeenAt,
      occurrences: madisonFindings.occurrences,
      snoozedUntil: madisonFindings.snoozedUntil,
      scope: madisonFindings.scope,
      evidence: madisonFindings.evidence,
      resolvedAt: madisonFindings.resolvedAt,
    })
    .from(madisonFindings)
    .where(
      and(
        eq(madisonFindings.workspaceId, workspaceId),
        inCustomers(madisonFindings.customerId, customerId),
        eq(madisonFindings.state, 'resolved'),
        eq(madisonFindings.lifecycle, 'condition'),
        gte(madisonFindings.resolvedAt, since),
      ),
    );
  return rows.flatMap(({ resolvedAt, ...row }) => (resolvedAt ? [{ ...row, resolvedAt }] : []));
}

function scopeClauses({ campaignId, adGroupId }: Pick<FeedFilter, 'campaignId' | 'adGroupId'>): SQL[] {
  return [
    ...(campaignId ? [sql`${madisonFindings.scope}->>'campaignId' = ${campaignId}`] : []),
    ...(adGroupId ? [sql`${madisonFindings.scope}->>'adGroupId' = ${adGroupId}`] : []),
  ];
}

/** What Madison saw or closed inside the window; a problem that is still open but was not detected in it is left out. */
function matchingFindings({
  workspaceId,
  customerId,
  since,
  campaignId,
  adGroupId,
  severity,
  checkKey,
  important,
  showCleared,
  openOnly,
}: FindingFilter): SQL | undefined {
  return and(
    eq(madisonFindings.workspaceId, workspaceId),
    inCustomers(madisonFindings.customerId, customerId),
    ...(since ? [or(gte(madisonFindings.lastSeenAt, since), gte(madisonFindings.resolvedAt, since))] : []),
    ...scopeClauses({ campaignId, adGroupId }),
    ...(severity ? [eq(madisonFindings.severity, severity)] : []),
    ...(checkKey ? [eq(madisonFindings.checkKey, checkKey)] : []),
    // The cleared list is where a signal is restored, so Madison's importance verdict never hides one there.
    ...(important && !showCleared ? [shownAsImportant(new Date())] : []),
    showCleared ? eq(madisonFindings.state, 'acked') : ne(madisonFindings.state, 'acked'),
    ...(openOnly ? [ne(madisonFindings.state, 'resolved')] : []),
    notTheRetiredCheck,
  );
}

const BY_URGENCY = [
  sql`case ${madisonFindings.state} when 'open' then 0 when 'acked' then 1 when 'snoozed' then 2 else 3 end`,
  sql`case ${madisonFindings.severity} when 'critical' then 0 when 'warn' then 1 else 2 end`,
  desc(madisonFindings.lastSeenAt),
  desc(madisonFindings.id),
];

export async function listFindings(
  db: MadisonDb,
  { limit, offset, ...filter }: FindingFilter & { limit: number; offset: number },
): Promise<FindingRow[]> {
  return db
    .select()
    .from(madisonFindings)
    .where(matchingFindings(filter))
    .orderBy(...BY_URGENCY)
    .limit(limit)
    .offset(offset);
}

export async function countFindings(db: MadisonDb, filter: FindingFilter): Promise<number> {
  const [row] = await db.select({ total: count() }).from(madisonFindings).where(matchingFindings(filter));
  return row?.total ?? 0;
}

/** Open problems only: a cleared one never counts, whatever list is showing. */
export async function countLiveFindings(db: MadisonDb, filter: FindingFilter): Promise<LiveCount[]> {
  return db
    .select({ checkKey: madisonFindings.checkKey, severity: madisonFindings.severity, state: madisonFindings.state, count: count() })
    .from(madisonFindings)
    .where(and(matchingFindings({ ...filter, showCleared: false }), ne(madisonFindings.state, 'resolved')))
    .groupBy(madisonFindings.checkKey, madisonFindings.severity, madisonFindings.state);
}

/** What the Problems tab lists as still happening, whatever the dates: the findings a sweep review reads. Cleared ones are left out. */
export async function listLiveProblems(
  db: MadisonDb,
  { workspaceId, customerId }: { workspaceId: string; customerId: CustomerScope },
): Promise<FindingRow[]> {
  return db
    .select()
    .from(madisonFindings)
    .where(
      and(
        eq(madisonFindings.workspaceId, workspaceId),
        inCustomers(madisonFindings.customerId, customerId),
        inArray(madisonFindings.state, [...OPEN_STATES]),
        notTheRetiredCheck,
      ),
    )
    .orderBy(...BY_URGENCY);
}

/** The severity of each of `ids` that is still a live problem; ids that are not (resolved, an account change, made up) are left out. */
export async function listLiveProblemSeverities(
  db: MadisonDb,
  { workspaceId, customerId, ids }: { workspaceId: string; customerId: CustomerScope; ids: string[] },
): Promise<Map<string, Severity>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: madisonFindings.id, severity: madisonFindings.severity })
    .from(madisonFindings)
    .where(
      and(
        eq(madisonFindings.workspaceId, workspaceId),
        inCustomers(madisonFindings.customerId, customerId),
        inArray(madisonFindings.id, ids),
        inArray(madisonFindings.state, [...LIVE_STATES]),
        notTheRetiredCheck,
      ),
    );
  return new Map(rows.map((row) => [row.id, row.severity]));
}

/**
 * Clears live problems (staff saw them; they stop counting as open until they get worse) or brings cleared ones back.
 * Only findings in the state being left change; returns their ids.
 */
export async function setFindingsCleared(
  db: MadisonDb,
  {
    workspaceId,
    ids,
    customerId,
    cleared,
    actor,
    now,
  }: {
    workspaceId: string;
    ids: string[];
    customerId: CustomerScope;
    cleared: boolean;
    actor: string;
    now: Date;
  },
): Promise<string[]> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(madisonFindings)
      .set(cleared ? { state: 'acked', ackedBy: actor, updatedAt: now } : { state: 'open', ackedBy: null, updatedAt: now })
      .where(
        and(
          eq(madisonFindings.workspaceId, workspaceId),
          inCustomers(madisonFindings.customerId, customerId),
          inArray(madisonFindings.id, ids),
          cleared ? inArray(madisonFindings.state, [...OPEN_STATES]) : eq(madisonFindings.state, 'acked'),
        ),
      )
      .returning({
        id: madisonFindings.id,
        customerId: madisonFindings.customerId,
        severity: madisonFindings.severity,
        scope: madisonFindings.scope,
      });
    if (cleared && rows.length > 0) {
      await tx.insert(madisonEvents).values(
        rows.map((row) => ({
          workspaceId,
          customerId: row.customerId,
          findingId: row.id,
          type: 'acked' as const,
          at: now,
          actor,
          severity: row.severity,
          campaignId: row.scope.campaignId ?? null,
          adGroupId: row.scope.adGroupId ?? null,
          details: null,
          sweepId: null,
        })),
      );
    }
    return rows.map((row) => row.id);
  });
}

/** Every campaign and ad group a finding has ever named, one row per distinct combination. */
export async function listFindingScopes(
  db: MadisonDb,
  { workspaceId, customerId }: { workspaceId: string; customerId: CustomerScope },
): Promise<ScopeRow[]> {
  const fields = {
    campaignId: sql<string | null>`${madisonFindings.scope}->>'campaignId'`,
    campaignName: sql<string | null>`${madisonFindings.scope}->>'campaignName'`,
    adGroupId: sql<string | null>`${madisonFindings.scope}->>'adGroupId'`,
    adGroupName: sql<string | null>`${madisonFindings.scope}->>'adGroupName'`,
  };
  return db
    .select(fields)
    .from(madisonFindings)
    .where(
      and(
        eq(madisonFindings.workspaceId, workspaceId),
        inCustomers(madisonFindings.customerId, customerId),
        sql`${fields.campaignId} is not null`,
      ),
    )
    .groupBy(fields.campaignId, fields.campaignName, fields.adGroupId, fields.adGroupName);
}

/** Deletes the findings that resolved before `olderThan`; returns how many. */
export async function pruneResolvedFindings(
  db: MadisonDb,
  { workspaceId, customerId, olderThan }: { workspaceId: string; customerId: CustomerScope; olderThan: Date },
): Promise<number> {
  const deleted = await db
    .delete(madisonFindings)
    .where(
      and(
        eq(madisonFindings.workspaceId, workspaceId),
        inCustomers(madisonFindings.customerId, customerId),
        eq(madisonFindings.state, 'resolved'),
        lt(madisonFindings.resolvedAt, olderThan),
      ),
    )
    .returning({ id: madisonFindings.id });
  return deleted.length;
}

export async function findFindingsByIds(
  db: MadisonDb,
  { workspaceId, ids }: { workspaceId: string; ids: string[] },
): Promise<FindingRow[]> {
  if (ids.length === 0) return [];
  return db
    .select()
    .from(madisonFindings)
    .where(and(eq(madisonFindings.workspaceId, workspaceId), inArray(madisonFindings.id, ids)));
}

/** Inserts, updates and events of one reconcile; `opened` events are linked to the ids the inserts receive. */
export async function writeReconcilePlan(
  tx: MadisonQueries,
  {
    workspaceId,
    plan,
    sweepId,
    customerId,
    now,
  }: {
    workspaceId: string;
    plan: ReconcilePlan;
    sweepId: string;
    customerId: string;
    now: Date;
  },
): Promise<void> {
  const idByKey = new Map<string, string>();
  if (plan.inserts.length > 0) {
    const inserted = await tx
      .insert(madisonFindings)
      .values(
        plan.inserts.map((finding) => ({
          workspaceId,
          customerId,
          key: finding.key,
          checkKey: finding.checkKey,
          lifecycle: finding.lifecycle,
          title: finding.title,
          scope: finding.scope,
          severity: finding.severity,
          state: 'open' as const,
          firstSeenAt: now,
          lastSeenAt: now,
          occurrences: 1,
          evidence: finding.evidence,
          baseline: finding.baseline,
        })),
      )
      .returning({ id: madisonFindings.id, key: madisonFindings.key });
    for (const row of inserted) idByKey.set(row.key, row.id);
  }
  for (const update of plan.updates) {
    await tx
      .update(madisonFindings)
      .set(update.set)
      .where(and(eq(madisonFindings.workspaceId, workspaceId), eq(madisonFindings.id, update.id)));
  }
  const events = plan.events.flatMap((event) => {
    const findingId = event.findingId ?? (event.findingKey ? idByKey.get(event.findingKey) : undefined);
    if (!findingId) return [];
    const { type, severity, campaignId, adGroupId, details } = event;
    return [{ workspaceId, customerId, findingId, type, at: now, actor: 'madison', severity, campaignId, adGroupId, details, sweepId }];
  });
  if (events.length > 0) await tx.insert(madisonEvents).values(events);
}
