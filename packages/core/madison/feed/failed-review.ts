import { jobFailureOf } from '@madison/errors';
import { isPausedText } from '@madison/errors/paused';
import { namedMoment } from '../../limits/retry-time';
import type { MadisonConfig } from '../config';
import { findReviewGap, hasModelWorkedSince } from '../repositories/agent-jobs.repository';
import { isSavedSince } from '../repositories/secrets.repository';
import { accountClock } from '../schedule';
import { MODEL_CHOICE_ROW, PROVIDER_KEY_ROWS } from '../secrets/provider-key';
import { KEY_ROW } from '../setup/had-model';
import { jobErrorText } from '../stored-errors';
import type { MadisonDb } from '../types';
import { type AccountMessage, isEndedByPerson, type ReviewFailure } from './account-message';
import { REPORT_REVIEW_STALE_MS } from './list-stream';

/** The words of an older Madison for a cap of the workspace: the stored reports keep them. */
const OWN_LIMIT = /^(?:(?:Stopped: t|T)his workspace (?:reached|has a limit of) |Madison read as many files of the brain)/;
const OUT_OF_MINUTES = /^This job (?:was stopped after |took too long and was stopped)/;
/** A custom model address of a self-hosted Madison has a key of its own. */
const NO_ENDPOINT_KEY = /^Madison has no API key for the chosen OpenAI-compatible endpoint\./;

/** Why a review failed, out of the text that its job stored. */
export function reviewFailureOf(stored: string | null): ReviewFailure {
  const text = stored === null ? '' : jobErrorText(stored);
  if (isPausedText(text) || OWN_LIMIT.test(text))
    return { reason: 'own-limit', provider: null, startsAgain: namedMoment(text)?.toISOString() ?? null };
  if (OUT_OF_MINUTES.test(text)) return { reason: 'time', provider: null };
  if (NO_ENDPOINT_KEY.test(text)) return { reason: 'no-key', provider: null };
  const { kind, provider } = jobFailureOf(text) ?? { kind: 'other' as const, provider: null };
  return { reason: kind, provider };
}

const MODEL_ROWS = [...Object.values(KEY_ROW), ...Object.values(PROVIDER_KEY_ROWS), MODEL_CHOICE_ROW];

/**
 * The last daily review of the ad account gave no report, and nothing says yet that its reason ended. None while the daily checks are off: then
 * no report is expected. A reason that a person ends is over
 * once a key or the model was saved, or a model answered another job of the workspace.
 */
export async function readFailedReview(
  db: MadisonDb,
  { account, nextAt, now }: { account: MadisonConfig; nextAt: string | null; now: Date },
): Promise<AccountMessage | null> {
  if (!nextAt) return null;
  const { workspaceId, customerId, timeZone } = account;
  const { last, lastGood, since } = await findReviewGap(db, { workspaceId, customerId });
  if (!last || last.status === 'succeeded') return null;
  if (last.status === 'requested' && now.getTime() - last.requestedAt.getTime() < REPORT_REVIEW_STALE_MS) return null;
  const dayOf = (at: Date) => accountClock({ now: at, timeZone }).date;
  // One that a person started after the good one of the same day: the report of that day is there.
  if (lastGood && dayOf(lastGood) === dayOf(now)) return null;
  const failure = reviewFailureOf(last.outcome?.error ?? null);
  if (isEndedByPerson(failure.reason)) {
    const after = last.finishedAt ?? last.requestedAt;
    const [isSaved, hasWorked] = await Promise.all([
      isSavedSince(db, { workspaceId, names: MODEL_ROWS, after }),
      hasModelWorkedSince(db, { workspaceId, after }),
    ]);
    if (isSaved || hasWorked) return null;
  }
  return { kind: 'no-review', ...failure, since: (since ?? last.requestedAt).toISOString(), nextAt };
}
