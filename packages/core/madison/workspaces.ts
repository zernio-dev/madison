import { eq } from 'drizzle-orm';
import { withRequestWorkspace, withWorkspace, type WorkspaceDb } from '../db/client';
import { madisonWorkspaceSettings } from '../db/schema/madison-tenancy';
import { activeCompanyConfig, installWorkspaceId } from './active-workspace';
import { parseCompanyConfig } from './company-schema';
import { madisonAccounts, type MadisonConfig } from './config';
import { cloudMode } from './install-mode';
import { NO_WORKSPACE, workspaceContext, type WorkspaceContext } from './workspace-context';
import { runInWorkspaceContext } from './workspace-context-store';
import { readZernioCredential, renewZernioCredential, type ZernioCredential } from './zernio-login/workspace-credential';

/**
 * A workspace is one client of Madison: its rows carry its id in `workspace_id`, and its settings say which ad accounts
 * the sweeps watch and how. A self-hosted install has one: the company's madison.yaml (company-config.ts), or the
 * default workspace with two disabled accounts (config.ts) when there is none. A hosted Madison with many workspaces
 * (MADISON_MODE=cloud) has one per company, opened by `withMadisonWorkspace`. The code reads its accounts through
 * `madisonAccounts()` and `madisonConfig()`.
 */
export interface MadisonWorkspace {
  id: string;
  name: string;
  /** Every account the sweeps watch for this workspace, in the order they run. */
  accounts: readonly MadisonConfig[];
}

/**
 * The workspaces the code can run for: a self-hosted install's one; in cloud mode only the workspace of
 * `withMadisonWorkspace`, and outside one this throws (the cloud's own sweeps list the workspaces from the database).
 */
export function madisonWorkspaces(): readonly MadisonWorkspace[] {
  const context = workspaceContext();
  const id = context?.workspaceId ?? (cloudMode() ? null : installWorkspaceId());
  if (id === null) throw new Error(NO_WORKSPACE);
  const { workspace } = activeCompanyConfig();
  return [
    {
      id,
      name: workspace.name ?? id,
      get accounts() {
        return madisonAccounts();
      },
    },
  ];
}

/** The workspace a row or a request names; an id no workspace has is an error. There is no default workspace. */
export function madisonWorkspace(workspaceId: string): MadisonWorkspace {
  const found = madisonWorkspaces().find((candidate) => candidate.id === workspaceId);
  if (!found) throw new Error(`Madison has no workspace ${workspaceId}`);
  return found;
}

/** The ad account ids of one workspace: what a staff read of "every account" covers for that workspace. */
export function workspaceCustomerIds(workspaceId: string): string[] {
  return madisonWorkspace(workspaceId).accounts.map((account) => account.customerId);
}

/**
 * Runs `run` for one workspace, with its database (db/client.ts › withWorkspace) and its settings. In cloud mode it first
 * reads, in that workspace's transaction, its company settings (madison_workspace_settings; none yet is a workspace with
 * no ad account) and its Zernio login or key, and the code under `run` then reads those: `madisonAccounts()`,
 * `activeWorkspaceId()` and the Zernio client (zernio-api/client.ts). A self-hosted install has one workspace, its
 * madison.yaml and its key, as before: an id other than its own throws.
 */
export async function withMadisonWorkspace<T>(
  workspaceId: string,
  run: (db: WorkspaceDb) => Promise<T>,
  settings: Record<string, string | undefined> = process.env,
  /** `renewal` runs the renewal of the Zernio token, when there is one: for a caller that measures it. */
  { renewal = (renew) => renew() }: { renewal?: (renew: () => Promise<ZernioCredential>) => Promise<ZernioCredential> } = {},
): Promise<T> {
  if (!cloudMode(settings)) {
    madisonWorkspace(workspaceId);
    return withWorkspace(workspaceId, run, settings);
  }
  const current = workspaceContext();
  if (current) {
    if (current.workspaceId !== workspaceId) throw new Error('withMadisonWorkspace: already in another workspace');
    return withWorkspace(workspaceId, run, settings);
  }
  // One transaction, unless the Zernio token must be renewed: that needs its own, between the two.
  const attempt = async (credential?: ZernioCredential): Promise<{ result: T } | null> =>
    withWorkspace(
      workspaceId,
      async (db) => {
        const context = await readWorkspaceContext(db, workspaceId, settings, credential);
        return context ? { result: await runInWorkspaceContext(context, () => run(db)) } : null;
      },
      settings,
    );
  const done = (await attempt()) ?? (await attempt(await renewal(() => renewZernioCredential(workspaceId, settings))));
  if (!done) throw new Error('withMadisonWorkspace: the workspace was not opened');
  return done.result;
}

/**
 * A workspace's company settings (madison_workspace_settings; none yet is a workspace with no ad account), and its Zernio login or
 * key, unless the caller has it. Null when the login's token must be renewed first, outside this transaction.
 */
async function readWorkspaceContext(
  db: WorkspaceDb,
  workspaceId: string,
  settings: Record<string, string | undefined>,
  known?: ZernioCredential,
): Promise<WorkspaceContext | null> {
  const credential = known ?? (await readZernioCredential(db, workspaceId, settings));
  if (credential === 'renew') return null;
  const [row] = await db
    .select({ settings: madisonWorkspaceSettings.settings })
    .from(madisonWorkspaceSettings)
    .where(eq(madisonWorkspaceSettings.workspaceId, workspaceId))
    .limit(1);
  const company = parseCompanyConfig({ raw: row?.settings ?? {}, source: `the settings of workspace ${workspaceId}` });
  return {
    workspaceId,
    // The row's own `workspace.id` cannot point at another workspace's rows.
    company: { ...company, workspace: { ...company.workspace, id: workspaceId } },
    zernioKey: credential.secret,
    zernioLogin: credential.login,
    zernioSource: credential.source ?? null,
  };
}

/**
 * Runs `run`, one request of a hosted Madison (MADISON_MODE=cloud), in the workspace of its signed-in person: the
 * workspace's settings and key, read first in one short transaction, then its database for every statement under `run`
 * (db/client.ts › withRequestWorkspace), with no transaction held while `run` works. The web app's shared paths call it:
 * `withApiErrors` for routes, `withStaffWorkspace` for pages. A self-hosted install never calls it.
 */
export async function withMadisonRequest<T>(
  workspaceId: string,
  run: () => Promise<T>,
  settings: Record<string, string | undefined> = process.env,
  userId?: string,
): Promise<T> {
  if (!cloudMode(settings)) throw new Error('withMadisonRequest: only a hosted Madison opens a workspace per request');
  const current = workspaceContext();
  if (current) {
    if (current.workspaceId !== workspaceId) throw new Error('withMadisonRequest: already in another workspace');
    return run();
  }
  const open = (credential?: ZernioCredential) =>
    withWorkspace(workspaceId, (db) => readWorkspaceContext(db, workspaceId, settings, credential), settings);
  const read = (await open()) ?? (await open(await renewZernioCredential(workspaceId, settings)));
  if (!read) throw new Error('withMadisonRequest: the workspace was not opened');
  const context = userId ? { ...read, userId } : read;
  return withRequestWorkspace(workspaceId, () => runInWorkspaceContext(context, run), settings);
}
