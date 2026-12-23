import { hasErrorId, jobFailureWords, reportError, storedErrorText } from '@madison/errors';
import { withCleanEvent } from './chat/event-errors';
import { ZernioApiError } from '../zernio-api/client';

/**
 * The errors that Madison stores and shows later: of a check, of a job and of a routine. A writer stores plain words with an error id
 * (`stored…`), and the log has what happened under that id. A reader (`…ErrorText`) shows only such a text, or one of the fixed words
 * below: a row of an older Madison holds the raw error, which can have SQL, an address or a provider's answer in it.
 */
type Log = (line: string) => void;

const CHECK_FAILED = 'The check stopped before it finished. The next one runs as planned.';

/** What a failed check stores and shows. */
export function storedCheckError({ where, error, log }: { where: string; error: unknown; log: Log }): string {
  const status = error instanceof ZernioApiError ? error.details.status : undefined;
  const text =
    status === 401 || status === 403
      ? 'Zernio did not accept this Madison, so the check did not finish. The owner can check Zernio in Settings.'
      : error instanceof ZernioApiError
        ? 'Zernio did not answer as it should, so the check did not finish. The next one runs as planned.'
        : 'Something went wrong in Madison, so the check did not finish. The next one runs as planned.';
  return reportError({ where, error, text, log }).text;
}

/** What a check stores for a source that it could not read. `describe-checks.ts` reads "rate limited" out of it. */
export function storedSourceError({ where, error, log }: { where: string; error: unknown; log: Log }): string {
  if (error instanceof ZernioApiError && error.reason === 'rate-limited') {
    log(`${where}: ${RATE_LIMITED}`);
    return RATE_LIMITED;
  }
  return reportError({ where, error, text: SOURCE_NOT_READ, log }).text;
}

const RATE_LIMITED = 'rate limited';
const SOURCE_NOT_READ = 'Madison could not read this.';
/** What a check stores for a source that it had no time left for. */
export const OUT_OF_TIME = 'the check ran out of time';
/** The same, when the reads campaign by campaign can never fit in the time of one check. */
export const TOO_MANY_CAMPAIGNS = 'too many campaigns for one check';

/** Madison's own words for a source: skipped after a rate limit, or an ad rule that is not set up (`NotSetUpError` of the scheduler). */
const OWN_SOURCE_TEXT = /^(rate limited( earlier in this sweep)?|[^{}\n]{1,200}: run pnpm sync-rules --apply)$/;

function sourceErrorText(stored: string): string {
  if (stored === OUT_OF_TIME || stored === TOO_MANY_CAMPAIGNS || OWN_SOURCE_TEXT.test(stored)) return stored;
  return /rate.?limit/i.test(stored) ? RATE_LIMITED : storedErrorText(stored, SOURCE_NOT_READ);
}

/** What a check that read no source at all stores: Madison's own words. */
export const NOTHING_READ = 'every source failed';

export const checkErrorText = (stored: string): string => (stored === NOTHING_READ ? stored : storedErrorText(stored, CHECK_FAILED));

/** Before the words of a limit, which Madison wrote for the person: the only text that is shown out of an error with no id. */
export const JOB_LIMIT = 'a cap of the workspace: ';
/** The agent service's error code before the text that it wrote for the person. */
const CODE = /^[a-z_]+: /;

/** The words for a job's error, as stored now or by an older Madison. */
export function jobErrorText(stored: string): string {
  if (hasErrorId(stored)) return stored.replace(CODE, '');
  return stored.startsWith(JOB_LIMIT) ? stored.slice(JOB_LIMIT.length) : jobFailureWords(stored);
}

/** What a job that did not deliver stores: the agent's own text when it has an id, else words for the raw error, which goes to the log. */
export function storedJobError({ where, error, log }: { where: string; error: string; log: Log }): string {
  const text = jobErrorText(error);
  return hasErrorId(text) ? text : reportError({ where, error, text, log }).text;
}

/** Why a routine's run waits or does not come: Madison's own words, stored as they are. */
export const ROUTINE_WAITS = {
  stillRunning: 'previous run still running',
  threadGone: 'the conversation was deleted or closed',
  threadInDeleted: 'the conversation is in Deleted; the routine runs again once it is restored',
  stopped: 'the routine was deleted or paused before its run started',
  busy: 'Madison worked in another chat; she tries again in 5 minutes',
  restarting: 'Madison was restarting; she tries again in 5 minutes',
  missed: 'it did not run at its time',
  makerGone: 'the person who made this routine is no longer in the workspace; make a new one to go on',
  makerLeft: 'the person who made this routine has left; change its prompt or schedule and turn it on, and it runs in your name',
  limit: 'the workspace reached a limit of its use; Madison tries again in an hour',
  noModel: 'the model of this routine is not connected; connect it in Settings',
} as const;
/** Why a follow-up that never ran was turned off: its chat still shows it, so that a person can run or delete it. */
export const FOLLOWUP_MISSED: readonly string[] = [ROUTINE_WAITS.missed, ROUTINE_WAITS.makerGone];
/** Whether a routine is off because its person left: no reason any more once another person takes it over. */
export const isMakerGone = (error: string | null): boolean => error === ROUTINE_WAITS.makerLeft || error === ROUTINE_WAITS.makerGone;
const OWN_ROUTINE_TEXTS: ReadonlySet<string> = new Set(Object.values(ROUTINE_WAITS));

/**
 * What a routine stores when its run failed. A run whose message was on its way to the agent, or that a person started by hand, may have
 * started: a second one can be one too many. `not-started`: nothing was sent (`-soon`: the run comes round again before its next time). `sent-once`: a one-off, which runs again after an hour.
 */
const ROUTINE_FAILED = {
  'not-started': 'Madison could not start this run. She tries again at its next time.',
  'not-started-soon': 'Madison could not start this run. She tries again soon.',
  sent: 'Madison got no clear answer when this run started. Look for its chat first: if there is no answer in it, run it again.',
  'sent-once': 'Madison got no clear answer when this run started. She looks again in an hour, and does not run it twice.',
} as const;

export function storedRoutineError({
  where,
  error,
  log,
  run,
}: {
  where: string;
  error: unknown;
  log: Log;
  run: keyof typeof ROUTINE_FAILED;
}): string {
  return reportError({ where, error, text: ROUTINE_FAILED[run], log }).text;
}

export const routineErrorText = (stored: string): string =>
  OWN_ROUTINE_TEXTS.has(stored) ? stored : storedErrorText(stored, 'the run did not start');

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value);
const withError = (value: unknown, clean: (stored: string) => string): unknown =>
  isRow(value) && typeof value.error === 'string' ? { ...value, error: clean(value.error) } : value;

/** The rows with stored errors, for the export of a workspace: an older one can hold a raw error, which does not leave with it. */
const CLEAN_ROWS: Record<string, (row: Row) => Row> = {
  madison_sweeps: (row) => {
    const { summary } = row;
    const sources = isRow(summary) && isRow(summary.sources) ? summary.sources : null;
    const cleaned =
      sources && Object.fromEntries(Object.entries(sources).map(([key, source]) => [key, withError(source, sourceErrorText)]));
    return { ...(withError(row, checkErrorText) as Row), ...(cleaned && { summary: { ...(summary as Row), sources: cleaned } }) };
  },
  madison_chat_events: (row) => (isRow(row.payload) ? { ...row, payload: withCleanEvent(row.type, row.payload) } : row),
  madison_events: (row) =>
    isRow(row.details)
      ? { ...row, details: { ...row.details, ...(row.details.run ? { run: withError(row.details.run, checkErrorText) } : {}) } }
      : row,
  madison_agent_jobs: (row) => ({ ...row, outcome: withError(row.outcome, jobErrorText) }),
  madison_chat_routines: (row) => (typeof row.lastError === 'string' ? { ...row, lastError: routineErrorText(row.lastError) } : row),
};

export const withCleanErrors = (table: string, row: Row): Row => CLEAN_ROWS[table]?.(row) ?? row;
