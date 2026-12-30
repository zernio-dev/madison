/**
 * The Postgres side of the limits: the audit log (`madison_audit`), the staff changes (`madison_workspace_limits` and
 * `madison_workspaces.status`), the day mirror of each workspace's usage (`madison_usage`), its total for the kill
 * switch, the sign-ups of today, and the lists of the admin page.
 *
 * Row-level security (db/README.md): in a hosted Madison the app's login sees one workspace per transaction. So the work
 * of one workspace runs in `withWorkspace` (unless a database is given: tests, or a caller already inside one), and the
 * staff reads across all workspaces (the admin page, the kill switch's total and its audit rows) need the staff login,
 * `getStaffDb()`, which row-level security does not hold.
 */
import { and, desc, eq, gte, ilike, inArray, like, or, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { createPool, type Database, withWorkspace } from '../db/client';
import { requestStaffDatabase } from '../db/request-database';
import { TENANT_ROLE } from '../db/workspace-setting';
import { madisonWorkspaceLimits } from '../db/schema/madison-limits';
import { madisonAudit, madisonUsage, madisonWorkspaces } from '../db/schema/madison-tenancy';
import {
  type AuditEntry,
  type AuditLog,
  GLOBAL_AUDIT_SCOPE,
  type LimitsAuditAction,
  type LimitsChange,
  LimitsActionError,
  type LimitsRepository,
  nextOverrides,
  type WorkspaceLimitsRecord,
} from './admin';
import { type UsageSink, windowKey } from './counters';
import { alertAction, alertKey, type StaffAlert, type StaffAlertStage, WATCHED_CAPS, type WatchedCap } from './staff-alert';
import type { WorkspaceStatus } from './enforce';
import type { SpendLedger } from './kill-switch';
import { SERVICE_STOP_ACTIONS, type ServiceStopLog, type ServiceStopRow } from './service-stop';
import { type Caps, type CapOverrides, effectiveCaps, storedOverrides } from './policy';

/** A database or a transaction of it. */
type Executor = Pick<Database, 'insert' | 'select' | 'update'>;

/**
 * Runs `run` on one workspace's database: `db` when one is given, else in `withWorkspace(workspaceId)`. Also while the workspace
 * is being deleted: its status is what the limits answer, and what it used until then still counts.
 */
function inWorkspace<T>(db: Database | undefined, workspaceId: string, run: (db: Database) => Promise<T>): Promise<T> {
  return db ? run(db) : withWorkspace(workspaceId, (workspaceDb) => run(workspaceDb), undefined, { deleting: true });
}

/** The staff pool of a Node process (the admin page of a server); a Worker opens one per request instead. */
let staffDb: Database | undefined;
/**
 * When each staff login (by connection string) last passed its check; it runs again after `STAFF_CHECK_MS`, as
 * withWorkspace's own check. Kept per process: the check is about the login, not about one connection.
 */
const staffCheckedAt = new Map<string, number>();
const STAFF_CHECK_MS = 60_000;
/** A request's staff pool: one connection. With the app's pool of 5 (db/client.ts), a request stays at the 6 a Worker may hold. */
const REQUEST_STAFF_POOL_MAX = 1;

function staffPoolDatabase(connectionString: string, max?: number): Database {
  return drizzle(createPool(connectionString, max), { casing: 'snake_case' });
}

/**
 * The staff database: on Workers the one of this request (the `HYPERDRIVE_STAFF` binding, passed to
 * withRequestDatabase by apps/web/worker/index.ts), since a Worker must not share a connection between requests;
 * elsewhere one pool per process on `MADISON_STAFF_DATABASE_URL`.
 */
function staffDatabase(): { db: Database; key: string } {
  const perRequest = requestStaffDatabase((connectionString) => staffPoolDatabase(connectionString, REQUEST_STAFF_POOL_MAX));
  if (perRequest === null) throw new StaffDatabaseError('The staff database (the HYPERDRIVE_STAFF binding) is not set');
  if (perRequest) return { db: perRequest.database, key: perRequest.connectionString };
  if (globalThis.navigator?.userAgent === 'Cloudflare-Workers')
    throw new StaffDatabaseError('getStaffDb() on Workers runs only inside withRequestDatabase: a pool must not serve two requests');
  const url = process.env.MADISON_STAFF_DATABASE_URL;
  if (!url) throw new StaffDatabaseError('MADISON_STAFF_DATABASE_URL is not set');
  staffDb ??= staffPoolDatabase(url);
  return { db: staffDb, key: url };
}

/** The staff login is not set, or row-level security holds it (it would see no workspace's rows and sum to 0). */
export class StaffDatabaseError extends Error {
  override name = 'StaffDatabaseError';
}

/**
 * The staff login of a hosted Madison (`HYPERDRIVE_STAFF` on Workers, `MADISON_STAFF_DATABASE_URL` on a server): a Postgres login that is no member of
 * `madison_tenant`, so it reads every workspace's rows. For staff code only: the admin page, the kill switch
 * and one yes or no about rules of two workspaces (repositories/own-rules.repository.ts). It
 * throws when the variable is not set, when the login is held by row-level security (a held login would read no row, and
 * the kill switch would then never see any spend), or when it is a superuser (a login that can change the schema has no
 * place in the web app). The check runs again at most every minute, so a later GRANT counts.
 */
export async function getStaffDb(): Promise<Database> {
  const { db, key } = staffDatabase();
  if (Date.now() - (staffCheckedAt.get(key) ?? 0) >= STAFF_CHECK_MS) {
    staffCheckedAt.delete(key);
    const result = await db.execute(
      sql`select exists (select 1 from pg_roles r where r.rolname = ${TENANT_ROLE} and (pg_has_role(session_user, r.oid, 'member') or pg_has_role(current_user, r.oid, 'member'))) as held,
             (select rolsuper from pg_roles where rolname = session_user) as super`,
    );
    const login = result.rows[0] as { held?: boolean; super?: boolean } | undefined;
    if (!login) throw new StaffDatabaseError('The staff database login gave no answer to its check');
    // A superuser is a member of every role, so it is told first, with its own message.
    if (login.super !== false) throw new StaffDatabaseError('The staff database login is a superuser: use a login of its own');
    if (login.held !== false)
      throw new StaffDatabaseError(
        'The staff database login is held by row-level security: use a login that is no member of madison_tenant',
      );
    staffCheckedAt.set(key, Date.now());
  }
  return db;
}

function insertAudit(executor: Executor, entry: AuditEntry) {
  return executor.insert(madisonAudit).values({
    workspaceId: entry.workspaceId,
    action: entry.action,
    actorUserId: entry.actorUserId,
    detail: entry.detail ?? null,
    ...(entry.at ? { createdAt: entry.at, updatedAt: entry.at } : {}),
  });
}

/** The audit log read and written across workspaces (the kill switch's rows under `_global`): give it the staff login. */
export class PgAuditLog implements AuditLog {
  constructor(private readonly db: Database) {}

  async record(entry: AuditEntry): Promise<void> {
    await insertAudit(this.db, entry);
  }

  async recordedSince(workspaceId: string, action: LimitsAuditAction, since: Date): Promise<boolean> {
    const rows = await this.db
      .select({ id: madisonAudit.id })
      .from(madisonAudit)
      .where(and(eq(madisonAudit.workspaceId, workspaceId), eq(madisonAudit.action, action), gte(madisonAudit.createdAt, since)))
      .limit(1);
    return rows.length > 0;
  }
}

/** Whether staff stopped the whole service, for the app's own logins (migration 0024). A read that fails throws: the caller then starts nothing. */
export async function stoppedByStaff(db: Pick<Database, 'execute'>): Promise<boolean> {
  const { rows } = await db.execute<{ stopped: boolean }>(sql`select public.madison_service_stopped() as stopped`);
  return rows[0]!.stopped;
}

/** What the last change of a workspace's limits left. From the audit log, which a delete keeps: it removes the limits' row. */
export async function lastCapsSet(db: Pick<Database, 'select'>, workspaceId: string): Promise<CapOverrides> {
  const [last] = await db
    .select({ detail: madisonAudit.detail })
    .from(madisonAudit)
    .where(and(eq(madisonAudit.workspaceId, workspaceId), eq(madisonAudit.action, 'limits.caps_set')))
    .orderBy(desc(madisonAudit.createdAt))
    .limit(1);
  return storedOverrides(last?.detail?.after);
}

/** The staff's rows of the stop of the whole service (service-stop.ts): give it the staff login. */
export class PgServiceStopLog implements ServiceStopLog {
  constructor(private readonly db: Database) {}

  async latest(): Promise<ServiceStopRow | null> {
    const [row] = await this.db
      .select({ action: madisonAudit.action, at: madisonAudit.createdAt, detail: madisonAudit.detail })
      .from(madisonAudit)
      .where(and(eq(madisonAudit.workspaceId, GLOBAL_AUDIT_SCOPE), inArray(madisonAudit.action, [...SERVICE_STOP_ACTIONS])))
      .orderBy(desc(madisonAudit.createdAt), desc(madisonAudit.id))
      .limit(1);
    if (!row) return null;
    const reason = row.detail?.reason;
    return { action: row.action as ServiceStopRow['action'], at: row.at, reason: typeof reason === 'string' ? reason : null };
  }

  async record(entry: AuditEntry): Promise<void> {
    await insertAudit(this.db, entry);
  }
}

/** One workspace's limits. Without `db`, each call runs in `withWorkspace` of that workspace. */
export class PgLimitsRepository implements LimitsRepository {
  constructor(private readonly db?: Database) {}

  read(workspaceId: string): Promise<WorkspaceLimitsRecord | null> {
    return inWorkspace(this.db, workspaceId, (db) => this.readIn(db, workspaceId));
  }

  private async readIn(db: Database, workspaceId: string): Promise<WorkspaceLimitsRecord | null> {
    const [row] = await db
      .select({
        status: madisonWorkspaces.status,
        caps: madisonWorkspaceLimits.caps,
        flaggedAt: madisonWorkspaceLimits.flaggedAt,
        flagReason: madisonWorkspaceLimits.flagReason,
      })
      .from(madisonWorkspaces)
      .leftJoin(madisonWorkspaceLimits, eq(madisonWorkspaceLimits.workspaceId, madisonWorkspaces.id))
      .where(eq(madisonWorkspaces.id, workspaceId))
      .limit(1);
    if (!row) return null;
    return {
      workspaceId,
      status: row.status,
      overrides: storedOverrides(row.caps),
      flaggedAt: row.flaggedAt ?? null,
      flagReason: row.flagReason ?? null,
    };
  }

  async apply(workspaceId: string, change: LimitsChange, audit: AuditEntry): Promise<void> {
    await inWorkspace(this.db, workspaceId, (db) => this.applyIn(db, workspaceId, change, audit));
  }

  private async applyIn(db: Database, workspaceId: string, change: LimitsChange, audit: AuditEntry): Promise<void> {
    await db.transaction(async (tx) => {
      // The workspace's row, locked: every change of one workspace waits for the one before it, and none lands on a
      // workspace that is being deleted.
      const [workspace] = await tx
        .select({ status: madisonWorkspaces.status })
        .from(madisonWorkspaces)
        .where(eq(madisonWorkspaces.id, workspaceId))
        .for('update');
      if (!workspace) throw new LimitsActionError('no_workspace', 'No such workspace');
      const deleting = workspace.status === 'deleting';
      if (deleting && change.kind !== 'status') throw new LimitsActionError('deleting', 'The workspace is being deleted');
      let entry = audit;
      if (deleting) {
        // It stays `deleting`: nothing may open it again. A limit of no spend is a suspension too (cloud/new-workspace.ts), so a resume ends it.
        const before = await lastCapsSet(tx, workspaceId);
        if (change.kind === 'status' && change.status === 'active' && before.infraUsdPerMonth === 0) {
          const { infraUsdPerMonth: _none, ...after } = before;
          await insertAudit(tx, { ...audit, action: 'limits.caps_set', detail: { ...audit.detail, before, after } });
        }
      } else if (change.kind === 'status') {
        await tx
          .update(madisonWorkspaces)
          .set({ status: change.status, updatedAt: new Date() })
          .where(eq(madisonWorkspaces.id, workspaceId));
      } else {
        let values: Partial<typeof madisonWorkspaceLimits.$inferInsert>;
        if (change.kind === 'caps') {
          const [stored] = await tx
            .select({ caps: madisonWorkspaceLimits.caps })
            .from(madisonWorkspaceLimits)
            .where(eq(madisonWorkspaceLimits.workspaceId, workspaceId));
          const before = storedOverrides(stored?.caps);
          const after = nextOverrides(before, change);
          values = { caps: after as Record<string, number> };
          entry = { ...audit, detail: { ...audit.detail, before, after } };
        } else values = { flaggedAt: change.flag?.at ?? null, flagReason: change.flag?.reason ?? null };
        await tx
          .insert(madisonWorkspaceLimits)
          .values({ workspaceId, ...values })
          .onConflictDoUpdate({ target: madisonWorkspaceLimits.workspaceId, set: { ...values, updatedAt: new Date() } });
      }
      await insertAudit(tx, entry);
    });
  }
}

/**
 * What a workspace's Durable Object needs to build its `WorkspaceLimits`: its status (`stopped` while staff stop the whole service)
 * and caps; null when there is no such workspace. `db` undefined: in `withWorkspace` of that workspace.
 */
export async function loadWorkspaceLimits(
  db: Database | undefined,
  workspaceId: string,
  base: Caps,
): Promise<{ status: WorkspaceStatus; caps: Caps; overrides: CapOverrides } | null> {
  return inWorkspace(db, workspaceId, async (own) => {
    const record = await new PgLimitsRepository(own).read(workspaceId);
    if (!record) return null;
    const stopped = record.status === 'active' && (await stoppedByStaff(own));
    return { status: stopped ? 'stopped' : record.status, caps: effectiveCaps(base, record.overrides), overrides: record.overrides };
  });
}

/**
 * Mirrors turns, job runs and infra dollars to the workspace's row of the day in `madison_usage`, which the kill switch
 * and the admin page read. Other metrics are not kept there. Without `db`, each write runs in `withWorkspace`.
 */
export function pgUsageSink(db?: Database): UsageSink {
  return {
    async record({ workspaceId, metric, amount, at }) {
      const add =
        metric === 'infraUsd'
          ? { costUsd: amount, turns: 0, jobs: 0 }
          : metric === 'turns' || metric === 'jobs'
            ? { costUsd: 0, turns: 0, jobs: 0, [metric]: amount }
            : null;
      if (!add) return;
      await inWorkspace(db, workspaceId, (workspaceDb) =>
        workspaceDb
          .insert(madisonUsage)
          .values({ workspaceId, day: windowKey('day', at), ...add })
          .onConflictDoUpdate({
            target: [madisonUsage.workspaceId, madisonUsage.day],
            set: {
              costUsd: sql`${madisonUsage.costUsd} + excluded.cost_usd`,
              turns: sql`${madisonUsage.turns} + excluded.turns`,
              jobs: sql`${madisonUsage.jobs} + excluded.jobs`,
              updatedAt: new Date(),
            },
          }),
      );
    },
  };
}

/** What a workspace cost us today and this month (UTC), from the day mirror. */
export async function workspaceCost(workspaceId: string, now: Date, db?: Database): Promise<StaffAlert['costUsd']> {
  const today = windowKey('day', now);
  const [row] = await inWorkspace(db, workspaceId, (own) =>
    own
      .select({
        today: sql<string | null>`sum(${madisonUsage.costUsd}) filter (where ${madisonUsage.day} = ${today})`,
        month: sql<string | null>`sum(${madisonUsage.costUsd})`,
      })
      .from(madisonUsage)
      .where(and(eq(madisonUsage.workspaceId, workspaceId), gte(madisonUsage.day, `${windowKey('month', now)}-01`))),
  );
  return { today: Number(row?.today ?? 0), month: Number(row?.month ?? 0) };
}

/**
 * The audit row of a staff alert, which is also the mark on the admin page. False: it was there already (its id is made of the
 * alert's key). Without `db`, in `withWorkspace`.
 */
export async function recordStaffAlert(alert: StaffAlert, at: Date, db?: Database): Promise<boolean> {
  const { workspaceId, stage, cap, window, used, max, refused, costUsd } = alert;
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(alertKey(alert))));
  const id = [...hash.slice(0, 12)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const detail = { cap, window, used, max, ...(refused ? { refused } : {}), costTodayUsd: costUsd.today, costMonthUsd: costUsd.month };
  const written = await inWorkspace(db, workspaceId, (own) =>
    own
      .insert(madisonAudit)
      .values({ id, workspaceId, action: alertAction(stage), actorUserId: null, detail, createdAt: at, updatedAt: at })
      .onConflictDoNothing({ target: madisonAudit.id })
      .returning({ id: madisonAudit.id }),
  );
  return written.length > 0;
}

/** The total of all workspaces: give it the staff login. */
export class PgSpendLedger implements SpendLedger {
  constructor(private readonly db: Database) {}

  async totalUsdOn(day: string): Promise<number> {
    const [row] = await this.db
      .select({ usd: sql<string | null>`sum(${madisonUsage.costUsd})` })
      .from(madisonUsage)
      .where(eq(madisonUsage.day, day));
    return Number(row?.usd ?? 0);
  }
}

/** How many workspaces were made since 00:00 UTC today: the meter of the sign-up cap. */
export async function countSignUpsToday(db: Database, now = new Date()): Promise<number> {
  const [row] = await db
    .select({ count: sql<string>`count(*)` })
    .from(madisonWorkspaces)
    .where(gte(madisonWorkspaces.createdAt, new Date(`${windowKey('day', now)}T00:00:00.000Z`)));
  return Number(row?.count ?? 0);
}

export type AdminWorkspaceRow = {
  id: string;
  name: string;
  status: WorkspaceStatus;
  plan: string;
  createdAt: Date;
  /** Infra dollars this UTC month, from the day mirror. */
  monthUsd: number;
  monthTurns: number;
  monthJobs: number;
  overrides: CapOverrides;
  flaggedAt: Date | null;
  flagReason: string | null;
  /** The staff alerts of the last days, the newest one of each cap, and of the changes of it that found no room. */
  alerts: AdminAlert[];
};

export type AdminAlert = { stage: StaffAlertStage; cap: WatchedCap; window: string; used: number; max: number; refused: boolean };
/** How long an alert stays on the admin page. */
const ALERT_SHOWN_MS = 7 * 86_400_000;
const ALERT_ACTIONS = [alertAction('high'), alertAction('reached')];

/** From audit rows, newest first. A row of another shape is left out: the page must open. */
function adminAlerts(rows: unknown): AdminAlert[] {
  // A refused change says nothing of what the workspace holds: it has its own mark.
  const byCap = new Map<string, AdminAlert>();
  for (const { action, detail } of (rows ?? []) as { action: string; detail: Record<string, unknown> | null }[]) {
    const { cap, window, used, max } = detail ?? {};
    const refused = detail?.refused === true;
    const key = `${String(cap)}|${refused}`;
    if (typeof cap !== 'string' || !Object.hasOwn(WATCHED_CAPS, cap) || byCap.has(key)) continue;
    if (typeof window !== 'string' || typeof used !== 'number' || typeof max !== 'number') continue;
    byCap.set(key, { stage: action === alertAction('reached') ? 'reached' : 'high', cap: cap as WatchedCap, window, used, max, refused });
  }
  return [...byCap.values()];
}

/** The admin page's list: flagged workspaces first, then the ones with a staff alert, then by this month's spend. `search` matches the id or the name. Give it the staff login. */
export async function listAdminWorkspaces(
  db: Database,
  { now = new Date(), search, limit = 100 }: { now?: Date; search?: string; limit?: number } = {},
): Promise<AdminWorkspaceRow[]> {
  const month = db
    .select({
      workspaceId: madisonUsage.workspaceId,
      usd: sql<string>`sum(${madisonUsage.costUsd})`.as('usd'),
      turns: sql<string>`sum(${madisonUsage.turns})`.as('turns'),
      jobs: sql<string>`sum(${madisonUsage.jobs})`.as('jobs'),
    })
    .from(madisonUsage)
    .where(gte(madisonUsage.day, `${windowKey('month', now)}-01`))
    .groupBy(madisonUsage.workspaceId)
    .as('month');
  const alerts = db
    .select({
      workspaceId: madisonAudit.workspaceId,
      rows: sql<unknown>`json_agg(json_build_object('action', ${madisonAudit.action}, 'detail', ${madisonAudit.detail}) order by ${madisonAudit.createdAt} desc, ${madisonAudit.action})`.as(
        'rows',
      ),
    })
    .from(madisonAudit)
    .where(and(inArray(madisonAudit.action, ALERT_ACTIONS), gte(madisonAudit.createdAt, new Date(now.getTime() - ALERT_SHOWN_MS))))
    .groupBy(madisonAudit.workspaceId)
    .as('alerts');
  const term = search?.trim();
  const pattern = term ? `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const rows = await db
    .select({
      id: madisonWorkspaces.id,
      name: madisonWorkspaces.name,
      status: madisonWorkspaces.status,
      plan: madisonWorkspaces.plan,
      createdAt: madisonWorkspaces.createdAt,
      usd: month.usd,
      turns: month.turns,
      jobs: month.jobs,
      caps: madisonWorkspaceLimits.caps,
      flaggedAt: madisonWorkspaceLimits.flaggedAt,
      flagReason: madisonWorkspaceLimits.flagReason,
      alerts: alerts.rows,
    })
    .from(madisonWorkspaces)
    .leftJoin(alerts, eq(alerts.workspaceId, madisonWorkspaces.id))
    .leftJoin(month, eq(month.workspaceId, madisonWorkspaces.id))
    .leftJoin(madisonWorkspaceLimits, eq(madisonWorkspaceLimits.workspaceId, madisonWorkspaces.id))
    .where(pattern ? or(ilike(madisonWorkspaces.id, pattern), ilike(madisonWorkspaces.name, pattern)) : undefined)
    .orderBy(
      sql`${madisonWorkspaceLimits.flaggedAt} is null`,
      sql`${alerts.workspaceId} is null`,
      desc(sql`coalesce(${month.usd}, 0)`),
      madisonWorkspaces.id,
    )
    .limit(Math.min(Math.max(1, limit), 500));
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    status: row.status,
    plan: row.plan,
    createdAt: row.createdAt,
    monthUsd: Number(row.usd ?? 0),
    monthTurns: Number(row.turns ?? 0),
    monthJobs: Number(row.jobs ?? 0),
    overrides: storedOverrides(row.caps),
    flaggedAt: row.flaggedAt ?? null,
    flagReason: row.flagReason ?? null,
    alerts: adminAlerts(row.alerts),
  }));
}

export type LimitsAuditRow = {
  at: Date;
  workspaceId: string;
  action: string;
  actorUserId: string | null;
  detail: Record<string, unknown> | null;
};

/** The latest `limits.*` audit rows of all workspaces, newest first: the log of the admin page. Give it the staff login. */
export async function listLimitsAudit(db: Database, { limit = 50 }: { limit?: number } = {}): Promise<LimitsAuditRow[]> {
  const rows = await db
    .select({
      at: madisonAudit.createdAt,
      workspaceId: madisonAudit.workspaceId,
      action: madisonAudit.action,
      actorUserId: madisonAudit.actorUserId,
      detail: madisonAudit.detail,
    })
    .from(madisonAudit)
    .where(like(madisonAudit.action, 'limits.%'))
    .orderBy(desc(madisonAudit.createdAt))
    .limit(Math.min(Math.max(1, limit), 200));
  return rows.map((row) => ({ ...row, detail: row.detail ?? null }));
}
