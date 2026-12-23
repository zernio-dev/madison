import { ne } from 'drizzle-orm';
import { getDb, withWorkspace } from '@madison/core/db/client';
import { madisonWorkspaces } from '@madison/core/db/schema/madison-tenancy';
import { readZernioLogin } from '@madison/core/madison/zernio-login/login';
import { renewZernioCredential } from '@madison/core/madison/zernio-login/workspace-credential';
import type { WorkspaceReadLogger } from './workspaces';

/** The hour (UTC) of the cron run that looks for quiet logins: once a day is enough for a limit of 30 days. */
export const QUIET_LOGINS_HOUR = 3;
const QUIET_MS = 7 * 24 * 60 * 60_000;

export interface QuietLoginPorts {
  /** Every workspace that is not being deleted: also a suspended one, or one past its caps, which no sweep wakes. */
  listIds(): Promise<string[]>;
  /** When the login's tokens were last renewed; null without a login that works. */
  renewedAt(workspaceId: string): Promise<string | null>;
  /** Renews it, and says how the login is after. */
  renew(workspaceId: string): Promise<string | null>;
  logger: WorkspaceReadLogger;
}

/**
 * Zernio ends a login whose tokens rest for 30 days. A workspace that nobody opens and that has no sweep would lose its login
 * without a word, so the scheduler renews each one that rested for a week. One workspace at a time, and one that fails does not
 * stop the others: tomorrow's run tries it again, and there are three weeks left.
 */
export async function renewQuietLogins(ports: QuietLoginPorts, now: Date): Promise<{ renewed: number; failed: number }> {
  const count = { renewed: 0, failed: 0 };
  for (const workspaceId of await ports.listIds()) {
    try {
      const renewedAt = await ports.renewedAt(workspaceId);
      if (renewedAt === null || now.getTime() - Date.parse(renewedAt) < QUIET_MS) continue;
      const login = await ports.renew(workspaceId);
      if (login === 'connected') count.renewed++;
      else {
        count.failed++;
        ports.logger.warn('A quiet Zernio login was not renewed', { workspaceId, zernioLogin: login ?? 'none' });
      }
    } catch (error) {
      count.failed++;
      ports.logger.warn('A quiet Zernio login was not renewed', { workspaceId, error: error instanceof Error ? error.name : 'unknown' });
    }
  }
  return count;
}

/** The reads and the renewal on core's pool. `settings` holds the mode; `secrets` open the logins and renew their tokens. */
export function poolQuietLogins(
  settings: Record<string, string | undefined>,
  secrets: Record<string, string | undefined>,
  logger: WorkspaceReadLogger,
): QuietLoginPorts {
  const all = { ...settings, ...secrets };
  return {
    async listIds() {
      const rows = await getDb()
        .select({ id: madisonWorkspaces.id })
        .from(madisonWorkspaces)
        .where(ne(madisonWorkspaces.status, 'deleting'))
        .orderBy(madisonWorkspaces.id);
      return rows.map((row) => row.id);
    },
    async renewedAt(workspaceId) {
      const stored = await withWorkspace(workspaceId, (db) => readZernioLogin(db, workspaceId, all), settings);
      return 'login' in stored && stored.state === 'connected' ? stored.login.refreshedAt : null;
    },
    renew: async (workspaceId) => (await renewZernioCredential(workspaceId, all)).login,
    logger,
  };
}
