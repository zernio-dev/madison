import { eq } from 'drizzle-orm';
import { getDb, withWorkspace } from '@madison/core/db/client';
import { isWorkspaceDeleted } from '@madison/core/db/workspace-deleted';
import { madisonWorkspaceSettings, madisonWorkspaces } from '@madison/core/db/schema/madison-tenancy';
import { parseCompanyConfig } from '@madison/core/madison/company-schema';
import { cloudMode } from '@madison/core/madison/install-mode';
import type { CloudWorkspace } from './dispatch';

export interface WorkspaceReadLogger {
  warn(message: string, context?: Record<string, unknown>): void;
}

/** How the dispatcher reads the workspaces: the entry gives them, with its own database and its own mode. */
export interface WorkspaceReads {
  /** The ids of the `active` workspaces. */
  listIds(): Promise<string[]>;
  /** A workspace's company settings, read in that workspace; null before set-up writes them. */
  readSettings(workspaceId: string): Promise<unknown>;
}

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
          return row?.settings ?? null;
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
  const workspaces: CloudWorkspace[] = [];
  for (const id of ids) {
    let settings: unknown;
    try {
      settings = await readSettings(id);
    } catch (error) {
      // Its delete began after the list was read.
      if (isWorkspaceDeleted(error)) continue;
      throw error;
    }
    if (!isObject(settings) || !Array.isArray(settings.accounts) || settings.accounts.length === 0) continue;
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
      continue;
    }
    workspaces.push({
      id,
      schedules: {
        timeZone: company.schedules.timeZone,
        hourly: company.schedules.hourly,
        daily: company.schedules.daily,
        weekly: company.schedules.weekly,
      },
      accounts: (company.accounts ?? []).map((account) => ({ customerId: account.customerId, enabled: account.enabled ?? true })),
    });
  }
  return workspaces;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
