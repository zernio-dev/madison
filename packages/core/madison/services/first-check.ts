import { logger } from '@madison/core/logger';
import { getDb } from '@madison/core/db';
import { activeCompanyConfig, activeWorkspaceId } from '../active-workspace';
import { findRulesSetup } from '../repositories/rules-setup.repository';
import { findLatestSweepsPerKind } from '../repositories/sweeps.repository';
import { queueFirstCheck, queueSweep } from './sweep-queue';

/**
 * In the cloud, puts the first hourly check on the queue for each ad account that never had one. The set-up asks for it when the step of
 * the alerts is saved, and again with "Open Madison": a person who leaves the last step open has results too, and the second call finds
 * the order or the check of the first. When the alerts of the ad account were made after that check began, it did not see them: one more
 * runs. It never fails: without it, the next hour runs the check.
 */
export async function startFirstChecks(): Promise<void> {
  for (const { platform, customerId, enabled } of activeCompanyConfig().accounts ?? []) {
    if (enabled === false) continue;
    try {
      const db = getDb();
      const account = { workspaceId: activeWorkspaceId(), customerId };
      const { hourly } = (await findLatestSweepsPerKind(db, account)).latest;
      if (!hourly) {
        await queueSweep({ kind: 'hourly', platform });
        continue;
      }
      const rules = await findRulesSetup(db, account);
      if (rules?.state === 'ready' && rules.updatedAt > hourly.startedAt) await queueFirstCheck({ platform, customerId });
    } catch (error) {
      logger.warn('[setup] the first check did not start: the next hour runs it', { platform, error: String(error) });
    }
  }
}

/** Whether each ad account had an hourly check that ended, well or not: then the set-up announces no first one. Not known is no. */
export async function hadFirstChecks(): Promise<boolean> {
  const accounts = (activeCompanyConfig().accounts ?? []).filter(({ enabled }) => enabled !== false);
  if (accounts.length === 0) return false;
  try {
    const db = getDb();
    const workspaceId = activeWorkspaceId();
    const sweeps = await Promise.all(accounts.map(({ customerId }) => findLatestSweepsPerKind(db, { workspaceId, customerId })));
    return sweeps.every(({ finished }) => finished.hourly !== undefined);
  } catch (error) {
    logger.warn('[setup] not read whether the first check ran', { error: String(error) });
    return false;
  }
}
