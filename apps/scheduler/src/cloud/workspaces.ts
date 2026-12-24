import { and, eq, gte, max } from 'drizzle-orm';
import { getDb, withWorkspace } from '@madison/core/db/client';
import { isWorkspaceDeleted } from '@madison/core/db/workspace-deleted';
import { madisonSweeps } from '@madison/core/db/schema/madison-sweeps';
import { madisonWorkspaceSettings, madisonWorkspaces } from '@madison/core/db/schema/madison-tenancy';
import { parseCompanyConfig } from '@madison/core/madison/company-schema';
import { cloudMode } from '@madison/core/madison/install-mode';
import { listSecondChecks } from '@madison/core/madison/repositories/ended-sweeps';
import type { SecondCheck } from '@madison/core/madison/second-check';
import type { CloudWorkspace } from './dispatch';

export interface WorkspaceReadLogger {
  warn(message: string, context?: Record<string, unknown>): void;
}

/** How the dispatcher reads the workspaces: the entry gives them, with its own database and its own mode. */
export interface WorkspaceReads {
  /** The ids of the `active` workspaces. */
  listIds(): Promise<string[]>;
  /** A workspace's company settings, read in that workspace; null before set-up writes them. And its last hourly checks, and the second tries that wait. */
  readSettings(workspaceId: string): Promise<{ settings: unknown; lastChecks: LastChecks; secondChecks: ReadonlyMap<string, SecondCheck> }>;
}

/** When the last hourly check of each ad account started. One with none in the last days is not in it. */
export type LastChecks = ReadonlyMap<string, Date>;
const LAST_CHECKS_MS = 3 * 24 * 3_600_000;

/**
 * The reads of a runtime with core's pool (`DATABASE_URL` in `process.env`, as in Node). `settings` says the mode
 * (`MADISON_MODE`) to `withWorkspace`: pass the entry's own. It must be cloud mode: elsewhere `withWorkspace` sets no
 * workspace, and a login that row-level security holds would read no settings at all, so every workspace would look
 * still in set-up. `madison_workspaces` holds no workspace's data, so every login reads all its rows; each workspace's
 * settings are one short `withWorkspace`.
 */
export function poolWorkspaceReads(settings: Record<string, string | undefined>): WorkspaceReads {
  if (!cloudMode(settings)) throw new Error('poolWorkspaceReads: the cloud entry needs MADISON_MODE=cloud in its settings');
  return {
    async listIds() {
      const rows = await getDb()
        .select({ id: madisonWorkspaces.id })
        .from(madisonWorkspaces)
        .where(eq(madisonWorkspaces.status, 'active'))
        .orderBy(madisonWorkspaces.id);
      return rows.map((row) => row.id);
    },
    readSettings(workspaceId) {
      return withWorkspace(
        workspaceId,
        async (db) => {
          const [row] = await db
            .select({ settings: madisonWorkspaceSettings.settings })
            .from(madisonWorkspaceSettings)
            .where(eq(madisonWorkspaceSettings.workspaceId, workspaceId))
            .limit(1);
          if (!row?.settings) return { settings: null, lastChecks: new Map(), secondChecks: new Map() };
          const checks = await db
            .select({ customerId: madisonSweeps.customerId, startedAt: max(madisonSweeps.startedAt) })
            .from(madisonSweeps)
            .where(
              and(
                eq(madisonSweeps.workspaceId, workspaceId),
                eq(madisonSweeps.kind, 'hourly'),
                gte(madisonSweeps.startedAt, new Date(Date.now() - LAST_CHECKS_MS)),
              ),
            )
            .groupBy(madisonSweeps.customerId);
          return {
            settings: row.settings,
            secondChecks: await listSecondChecks(db, { workspaceId, now: new Date() }),
            lastChecks: new Map(checks.flatMap(({ customerId, startedAt }) => (startedAt ? [[customerId, startedAt]] : []))),
          };
        },
        settings,
      );
    },
  };
}

/**
 * Of these `active` workspaces, the ones the hourly cron looks at: whose settings (`madison_workspace_settings`, the shape
 * of madison.yaml, under the workspace's id) name an ad account. A workspace still in its set-up (no settings, no account)
 * is left out without a word, and one whose settings do not parse with a warning; the others still run. A read that fails
 * throws, so the dispatcher tries these again and the cron's run shows the failure.
 */
export async function readCloudWorkspaces(
  ids: readonly string[],
  logger: WorkspaceReadLogger,
  { readSettings }: Pick<WorkspaceReads, 'readSettings'>,
): Promise<CloudWorkspace[]> {
  const read = async (id: string): Promise<CloudWorkspace | null> => {
    let found: Awaited<ReturnType<WorkspaceReads['readSettings']>>;
    try {
      found = await readSettings(id);
    } catch (error) {
      // Its delete began after the list was read.
      if (isWorkspaceDeleted(error)) return null;
      throw error;
    }
    const { settings, lastChecks, secondChecks } = found;
    if (!isObject(settings) || !Array.isArray(settings.accounts) || settings.accounts.length === 0) return null;
    let company: ReturnType<typeof parseCompanyConfig>;
    try {
      company = parseCompanyConfig({
        raw: { ...settings, workspace: { ...(isObject(settings.workspace) ? settings.workspace : {}), id } },
        source: `the settings of workspace ${id}`,
      });
    } catch (error) {
      logger.warn('Workspace left out of the sweeps: its settings are wrong', {
        workspaceId: id,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
    return {
      id,
      schedules: {
        timeZone: company.schedules.timeZone,
        hourly: company.schedules.hourly,
        daily: company.schedules.daily,
        weekly: company.schedules.weekly,
      },
      accounts: (company.accounts ?? []).map(({ customerId, enabled, timeZone }) => ({
        customerId,
        enabled: enabled ?? true,
        lastCheckAt: lastChecks.get(customerId) ?? null,
        timeZone,
        ...(secondChecks.has(customerId) && { second: secondChecks.get(customerId) }),
      })),
    };
  };
  const workspaces: Array<CloudWorkspace | null> = [];
  for (let first = 0; first < ids.length; first += READS_AT_A_TIME)
    workspaces.push(...(await Promise.all(ids.slice(first, first + READS_AT_A_TIME).map(read))));
  return workspaces.filter((workspace) => workspace !== null);
}

/** Each read holds a connection for its short transaction. The checks of an hour before may still run, and the database has few. */
const READS_AT_A_TIME = 2;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
