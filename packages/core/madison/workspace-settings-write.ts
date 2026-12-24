import { eq, sql } from 'drizzle-orm';
import { ApiError } from '../api/errors';
import { ErrorCodes } from '../api/error-codes';
import { withWorkspace } from '../db/client';
import { madisonWorkspaceSettings } from '../db/schema/madison-tenancy';
import { recordAudit } from './audit-log';
import type { MadisonPlatform } from './config';
import { type CompanyConfig, parseCompanyConfig } from './company-schema';
import { holdWorkspace } from './hold-workspace';
import { NO_WORKSPACE, workspaceContext } from './workspace-context';
import type { LockingDb } from './zernio-login/lock';

/**
 * The writes of a workspace's company settings in a hosted Madison with many workspaces (MADISON_MODE=cloud): its row of
 * madison_workspace_settings, in the shape of madison.yaml. The same changes as the agent service makes in a self-hosted
 * install's madison.yaml (apps/server/src/company-accounts.ts): the set-up and Ad accounts pages are the same in both.
 */

export type Raw = Record<string, unknown>;

/** The ad account a person chose for one platform, as the settings name it. */
export interface SettingsAdAccount {
  customerId: string;
  socialAccountId: string;
  profileId: string;
  currency: string;
  timeZone: string;
}

/** A change that cannot be made, with the reason for the person in the page: 409, as the agent service answers. */
const refused = (message: string) => new ApiError({ code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409, message });

export const isRaw = (value: unknown): value is Raw => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The settings after `change`, as they are stored (`next`) and checked (`parsed`). */
function changed({ settings, change, workspaceId }: { settings: Raw; change: (settings: Raw) => Raw; workspaceId: string }) {
  const next = change(structuredClone(settings));
  // The id is the workspace's, whatever the change or the old row says.
  next.workspace = { ...(isRaw(next.workspace) ? next.workspace : {}), id: workspaceId };
  // A workspace of its own lists its ad accounts; a new one has none yet.
  next.accounts ??= [];
  return { next, parsed: parseCompanyConfig({ raw: next, source: `the settings of workspace ${workspaceId}` }) };
}

/** What the settings of the workspace of this request would be after `change`, checked in the same way. Nothing is stored. */
export async function previewWorkspaceSettings(change: (settings: Raw) => Raw): Promise<CompanyConfig> {
  const context = workspaceContext();
  if (!context) throw new Error(NO_WORKSPACE);
  const { workspaceId } = context;
  const t = madisonWorkspaceSettings;
  const [row] = await withWorkspace(workspaceId, (db) =>
    db.select({ settings: t.settings }).from(t).where(eq(t.workspaceId, workspaceId)).limit(1),
  );
  return changed({ settings: row?.settings ?? {}, change, workspaceId }).parsed;
}

/** Reads the stored settings again for the rest of this request: another one can have saved since it began. */
export async function readWorkspaceSettingsAgain(): Promise<void> {
  const company = await previewWorkspaceSettings((settings) => settings);
  const context = workspaceContext();
  if (context) context.company = { ...company, workspace: { ...company.workspace, id: context.workspaceId } };
}

/**
 * Applies `change` to the settings of the workspace of this request, checks the result as madison.yaml is checked, and
 * stores it, in one transaction that locks the row: two changes at once do not lose one. The rest of the request reads
 * the new settings. Throws outside `withMadisonWorkspace`. `first` runs in the transaction before its locks: it takes a lock of its
 * own, or throws to refuse the change.
 */
export async function changeWorkspaceSettings(
  what: string,
  change: (settings: Raw) => Raw,
  first?: (tx: LockingDb, workspaceId: string) => Promise<void>,
): Promise<CompanyConfig> {
  const context = workspaceContext();
  if (!context) throw new Error(NO_WORKSPACE);
  const { workspaceId } = context;
  // The person of this request, whom the audit names; a member, not only an owner, may change these.
  const actorUserId = context.userId ?? null;
  const t = madisonWorkspaceSettings;
  const company = await withWorkspace(workspaceId, (db) =>
    db.transaction(async (tx) => {
      await first?.(tx as unknown as LockingDb, workspaceId);
      await holdWorkspace(tx, workspaceId);
      // FOR UPDATE locks no row before the first write: the workspace's own lock, so two first changes do not lose one.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('madison_settings'), hashtext(${workspaceId}))`);
      const [row] = await tx.select({ settings: t.settings }).from(t).where(eq(t.workspaceId, workspaceId)).for('update').limit(1);
      const { next, parsed } = changed({ settings: row?.settings ?? {}, change, workspaceId });
      await tx
        .insert(t)
        .values({ workspaceId, settings: next })
        .onConflictDoUpdate({ target: t.workspaceId, set: { settings: next, updatedAt: new Date() } });
      await recordAudit(tx, { workspaceId, action: 'settings.changed', actorUserId, detail: { what } });
      return parsed;
    }),
  );
  context.company = { ...company, workspace: { ...company.workspace, id: workspaceId } };
  return context.company;
}

export const accountsOf = (settings: Raw): Raw[] => (Array.isArray(settings.accounts) ? settings.accounts.filter(isRaw) : []);

/**
 * `settings` with `account` as the account of `platform`. Another ad account starts with the default settings: the limits
 * of the old one are not its own. For the same ad account only the connection changes.
 */
export function withSettingsAdAccount(settings: Raw, platform: MadisonPlatform, account: SettingsAdAccount): Raw {
  const accounts = accountsOf(settings);
  const chosen = { platform, ...account };
  const index = accounts.findIndex((one) => one.platform === platform);
  if (index < 0) accounts.push(chosen);
  else if (String(accounts[index]!.customerId) === account.customerId) accounts[index] = { ...accounts[index], ...chosen };
  else accounts[index] = chosen;
  return { ...settings, accounts };
}

/** `settings` without the account of `platform`. The last account stays: the page chooses an account, and does not go back to none. */
export function withoutSettingsAdAccount(settings: Raw, platform: MadisonPlatform): Raw {
  const accounts = accountsOf(settings);
  const index = accounts.findIndex((one) => one.platform === platform);
  if (index < 0) throw refused('Madison does not work on an ad account of this platform');
  if (accounts.length === 1) throw refused('Madison needs one ad account. Choose another one first');
  accounts.splice(index, 1);
  return { ...settings, accounts };
}

/** `settings` with the company's name. The id never changes. */
export function withSettingsName(settings: Raw, name: string): Raw {
  return { ...settings, workspace: { ...(isRaw(settings.workspace) ? settings.workspace : {}), name } };
}
