import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { logger } from '../../logger';
import { type ZernioApi, ZernioApiError } from '../../zernio-api/client';
import { madisonWorkspaceSettings } from '../../db/schema/madison-tenancy';
import { activeCompanyConfig } from '../active-workspace';
import { madisonAccounts, type MadisonConfig, refreshAccounts } from '../config';
import { cloudMode } from '../install-mode';
import { isMissingTable } from '../repositories/own-rules.repository';
import type { MadisonDb } from '../types';
import { whyReadOnly } from '../user-rules/zernio-rules-api';
import { accountsOf } from '../workspace-settings-write';

/**
 * What the set-up code needs before it touches Madison's rules in Zernio: the ad accounts of this install, whether the Zernio key
 * sees their connection, whether it may change rules, and the words for a person when it cannot.
 */

/** Only the accounts of this install's own settings, never the ones built into the code. */
export function chosenAccounts(): MadisonConfig[] {
  const chosen = new Set(activeCompanyConfig().accounts?.map(({ customerId }) => customerId));
  return madisonAccounts().filter(({ customerId, enabled }) => enabled && chosen.has(customerId));
}

/** Whether the settings still name this login for the ad account, read again: a try, or a check, can be older than the last choice. */
export async function isChosenNow(db: MadisonDb, { workspaceId, customerId, socialAccountId }: MadisonConfig): Promise<boolean> {
  const isIt = (account: { customerId?: unknown; socialAccountId?: unknown }) =>
    String(account.customerId) === customerId && account.socialAccountId === socialAccountId;
  if (!cloudMode()) {
    refreshAccounts();
    return chosenAccounts().some(isIt);
  }
  const t = madisonWorkspaceSettings;
  const [row] = await db.select({ settings: t.settings }).from(t).where(eq(t.workspaceId, workspaceId)).limit(1);
  return accountsOf(row?.settings ?? {}).some(isIt);
}

/** A reason that the person can act on. */
class SetupProblem extends Error {}

const connectionSchema = z.object({ platform: z.string(), profileId: z.string().optional() });

const readConnection = ({ config, v2 }: { config: MadisonConfig; v2: ZernioApi }) =>
  v2.get(`/accounts/${encodeURIComponent(config.socialAccountId)}/health`, {}, connectionSchema);

/**
 * Zernio keeps a rule on the ads connection, also when it is made through a Facebook or Instagram login, and lists the rules of exactly
 * the connection that is asked for. With a login in the settings Madison would not see its own rules, and each click would make them again.
 */
function refuseLogin({ platform }: { platform: string }): void {
  if (platform !== 'metaads')
    throw new SetupProblem(
      'The settings name a Facebook or Instagram login for this ad account. Choose the ad account again on the Ad accounts page, so that Madison uses its ads connection.',
    );
}

/**
 * The key of the rules must see the connection of the ad account. Zernio answers an empty list of rules to a key that cannot see
 * them, and Madison would then make every rule again beside the ones that are there. A Facebook or Instagram login is refused too.
 * It gives the ad account with the profile that the connection is on now: a person can move it in Zernio after the choice of the ad
 * account, and Zernio refuses an automation for a profile that the connection is not on.
 */
export async function seeConnection({ config, v2 }: { config: MadisonConfig; v2: ZernioApi }): Promise<MadisonConfig> {
  const connection = await readConnection({ config, v2 });
  if (config.platform === 'meta') refuseLogin(connection);
  return connection.profileId ? { ...config, profileId: connection.profileId } : config;
}

export const textOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const NO_CONNECTION =
  'Zernio does not find the connection of this ad account. Choose the ad account again on the Ad accounts page, or give Madison access to it in Zernio.';

/** `otherwise`: what to say of a failure that has no words of its own here. */
export function problemOf(error: unknown, otherwise = 'Madison could not read the rules of this ad account. Look again.'): string {
  if (error instanceof SetupProblem) return error.message;
  if (isMissingTable(error))
    return 'The database of Madison is older than this version. Start Madison again, so that it updates the database.';
  if (error instanceof ZernioApiError && error.details.status === 401)
    return 'Zernio does not accept this Madison. Check Zernio in Settings.';
  if (error instanceof ZernioApiError && error.details.status === 403)
    return 'Madison may not read this ad account and its rules in Zernio.';
  if (error instanceof ZernioApiError && error.details.status === 404) return NO_CONNECTION;
  return otherwise;
}

export async function readOnlyReason(): Promise<string | null> {
  try {
    return await whyReadOnly();
  } catch (error) {
    logger.warn('[setup] the access of the Zernio key was not read', { error: textOf(error) });
    return 'Madison could not check what it may do in Zernio. Try again.';
  }
}
