import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { hasErrorId, reportError } from '@madison/errors';
import { logger } from '@madison/core/logger';
import { getDb } from '@madison/core/db';
import { activeCompanyConfig, activeWorkspaceId } from '../active-workspace';
import { cloudMode } from '../install-mode';
import type { MadisonPlatform } from '../config';
import type { SweepKind } from '../types';
import { findLatestSweepsPerKind } from '../repositories/sweeps.repository';
import { requireModel } from './require-model';
import { modelNeededOf } from '../setup/model-needed';
import { type CheckRefusal, checkRefusalOf } from './check-refusal';
import { firstOf, noAccountToCheck, queueSweep, type SweepsToWaitFor } from './sweep-queue';

interface SweepRequestResult {
  sweepId: string;
  status: string;
  counts: { opened: number; escalated: number; resolved: number; refreshed: number } | null;
}

const NO_SCHEDULER =
  "No check can start by hand here: the scheduler is not set up for it, or it refuses the app. The person who runs Madison finds the reason in the app's log.";
const SCHEDULER_SILENT = "Madison's scheduler does not answer. Check that it runs.";
const SCHEDULER_FAILED = 'The check did not run. Try again in a minute.';
const told = (error: unknown, text: string): string =>
  reportError({ where: 'run a check by hand', error, text, log: (line) => logger.error(line) }).text;

const refusedFor = (reason: CheckRefusal) => ({ details: { reason } });

const SWEEP_RELAY_TIMEOUT_MS = 4.5 * 60_000;

interface Asked {
  kind: SweepKind;
  platform?: MadisonPlatform;
}

/**
 * Asks the madison-scheduler worker to run a sweep now, of one platform's account or of every account. At its 409 (a sweep of that kind is
 * running) the answer is that run, for the page to wait for. It asks the scheduler for nothing, and answers 409, when no ad account is
 * chosen (of that platform, or at all) or, for "every account", none is switched on. A switched-off account is swept when its platform is
 * named. In the cloud the check goes on the queue instead (sweep-queue.ts), and the answer comes before it has run.
 */
export async function requestSweep(asked: Asked): Promise<SweepRequestResult | SweepsToWaitFor> {
  try {
    return await askForSweep(asked);
  } catch (error) {
    // Fixed words only: nothing of the person, the workspace or the ad account.
    if (error instanceof ApiError && error.status === 409)
      logger.info('[sweep] a check by hand was refused', {
        kind: asked.kind,
        reason: modelNeededOf(error.details) ? 'no-model' : (checkRefusalOf(error.details) ?? 'other'),
      });
    throw error;
  }
}

async function askForSweep({ kind, platform }: Asked): Promise<SweepRequestResult | SweepsToWaitFor> {
  if (cloudMode()) return queueSweep({ kind, platform });
  // A new install has no ad account until a person chooses one: the two of config.ts stand for none. An account that is chosen
  // and switched off is still swept by hand when its platform is named, as the scheduler lets it; "every account" is the switched-on ones.
  const chosen = activeCompanyConfig().accounts?.filter((account) => !platform || account.platform === platform) ?? [];
  if (chosen.length === 0) throw noAccountToCheck(platform);
  if (!platform && chosen.every(({ enabled }) => enabled === false))
    throw new ApiError({
      code: ErrorCodes.INVALID_RESOURCE_STATE,
      status: 409,
      message: 'All your ad accounts are switched off in Madison. Switch one on in madison.yaml.',
      ...refusedFor('off'),
    });
  // The daily and the weekly check end in Madison's review.
  if (kind !== 'hourly') await requireModel({ workspaceId: activeWorkspaceId() });
  const baseUrl = process.env.MADISON_SCHEDULER_URL;
  const secret = process.env.CRON_SECRET;
  if (!baseUrl || !secret) {
    throw new ApiError({
      code: ErrorCodes.TEMPORARILY_UNAVAILABLE,
      status: 503,
      message: told('MADISON_SCHEDULER_URL or CRON_SECRET is not set', NO_SCHEDULER),
    });
  }
  const response = await fetch(`${baseUrl.replace(/\/$/, '')}/sweep`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(platform ? { kind, customerId: chosen[0].customerId } : { kind }),
    signal: AbortSignal.timeout(SWEEP_RELAY_TIMEOUT_MS),
  }).catch((error: unknown) => {
    if (error instanceof Error && error.name === 'TimeoutError') {
      throw new ApiError({
        code: ErrorCodes.TEMPORARILY_UNAVAILABLE,
        status: 504,
        message: `The ${kind} sweep is taking longer than ${SWEEP_RELAY_TIMEOUT_MS / 60_000} minutes. It keeps running; the Runs tab shows how it ends.`,
      });
    }
    throw new ApiError({ code: ErrorCodes.INTERNAL_ERROR, status: 502, message: told(error, SCHEDULER_SILENT), ...refusedFor('again') });
  });
  if (response.status === 409) {
    const asked = platform ? chosen.slice(0, 1) : chosen.filter(({ enabled }) => enabled !== false);
    const last = await Promise.all(
      asked.map(async (account) => {
        const { latest } = await findLatestSweepsPerKind(getDb(), { workspaceId: activeWorkspaceId(), customerId: account.customerId });
        return latest[kind] ? [{ platform: account.platform, since: latest[kind].startedAt }] : [];
      }),
    );
    if (last.flat().length > 0) return firstOf(last.flat());
    // It runs, but its row is not there yet: two presses at the same time.
    throw new ApiError({
      code: ErrorCodes.TEMPORARILY_UNAVAILABLE,
      status: 409,
      message: `The ${kind} check is running.`,
      ...refusedFor('runs'),
    });
  }
  if (!response.ok) {
    const reason = await response.json().then(
      (body: unknown) => (body as { error?: string }).error,
      () => undefined,
    );
    throw new ApiError({
      code: ErrorCodes.INTERNAL_ERROR,
      status: 502,
      // The scheduler's own text has an error id already.
      message:
        reason && hasErrorId(reason)
          ? reason
          : told(
              `madison-scheduler answered ${response.status}: ${reason ?? 'no reason'}`,
              // Its own refusals: CRON_SECRET differs, or is too short there. Another try does not help.
              response.status === 401 || response.status === 503 ? NO_SCHEDULER : SCHEDULER_FAILED,
            ),
    });
  }
  return response.json() as Promise<SweepRequestResult>;
}
