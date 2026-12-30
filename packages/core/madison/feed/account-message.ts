import { companyOf, type JobFailure, type ModelProviderName, planOf } from '@madison/errors';
import { localMoment } from '../../limits/retry-time';
import { MADISON_PLATFORM_LABELS, type MadisonPlatform } from '../config';
import { dayRange } from '../format';
import { missingDaysText } from '../missing-days';
import type { MissingDays, SweepKind } from '../types';

// Why the checks of an ad account are stopped, in the same words everywhere. Zernio answers the same for a connection that was removed and
// for one that this login may not see any more, so they do not say which.
const NOT_FOUND = 'no longer finds this connection in Zernio';
export const CONNECTION_GONE = `Madison ${NOT_FOUND}`;
export const CHECKS_STOPPED = `Madison stopped the checks, because it ${NOT_FOUND}.`;

/** What a check that is no good one could not read. */
export const unreadOf = (kind: SweepKind): string => (kind === 'weekly' ? 'any data' : 'the campaigns');

/** In History, when the checks of an ad account started again. */
export const changesMissed = (from: string, to: string): string => `Changes made between ${from} and ${to} are not in this list`;

/** Why the daily review gave no report. `own-limit`: a safety cap of the workspace, with the time when it starts again. */
export type ReviewFailure =
  | { reason: JobFailure['kind']; provider: ModelProviderName | null }
  | { reason: 'own-limit'; provider: null; startsAgain: string | null };
type Reason = ReviewFailure['reason'];

/** What a person can end, in this order: one message for all of them names the first. */
const BY_PERSON = [
  'credit',
  'limit',
  'no-key',
  'key',
  'login',
  'model',
  'no-quota',
  'feature',
  'place',
  'plan',
  'day',
] as const satisfies Reason[];
const REASONS: readonly Reason[] = [
  ...BY_PERSON,
  'own-limit',
  'request',
  'too-long',
  'time',
  'overloaded',
  'busy',
  'down',
  'answer',
  'other',
];
export const isEndedByPerson = (reason: Reason): boolean => (BY_PERSON as readonly Reason[]).includes(reason);

/** What keeps Madison from the numbers of one ad account, or from its report, for the person who looks. */
export type AccountMessage =
  /** Its connection was removed in Zernio, so nothing is checked. `nextAt`: when Madison looks for the connection again. */
  | { kind: 'stopped'; nextAt: string | null }
  /** Google gives no numbers of an ad account that is not active. The checks go on, so the message goes when the numbers come. */
  | { kind: 'not-active' }
  /** The last daily check read no numbers. `since`: the first check in a row that did. `nextAt`: the next try, null when none is planned. */
  | { kind: 'no-report'; since: string; nextAt: string | null; tooMuch: boolean }
  /** The numbers are there, and Madison's review of them failed. `since`: the first in a row that did. `nextAt`: the next daily check. */
  | (ReviewFailure & { kind: 'no-review'; since: string; nextAt: string | null })
  /** The daily report is there, without the numbers of some older days. */
  | { kind: 'missing-days'; missing: MissingDays };

/** One message for an ad account at a time: the first of these that is true. An ended login goes before the others, and has its own bar. */
const ORDER: ReadonlyArray<AccountMessage['kind']> = ['stopped', 'not-active', 'no-report', 'no-review', 'missing-days'];

export const firstMessage = (messages: ReadonlyArray<AccountMessage | null>): AccountMessage | null =>
  ORDER.flatMap((kind) => messages.filter((message) => message?.kind === kind))[0] ?? null;

const dayOf = (at: Date, timeZone: string | undefined): string => new Intl.DateTimeFormat('en-CA', { timeZone }).format(at);

export type NoReview = Extract<AccountMessage, { kind: 'no-review' }>;

/** The one message for the failed reviews of all ad accounts in view: the first reason, since a day on which none of them had a report. */
export function firstReview(reviews: readonly NoReview[]): NoReview | null {
  const [first] = [...reviews].sort((a, b) => REASONS.indexOf(a.reason) - REASONS.indexOf(b.reason));
  const since = reviews.map((one) => one.since).sort();
  return first ? { ...first, since: since.at(-1)! } : null;
}

/** What an owner changes in Settings to end the reason. */
export function reviewFix(reason: Reason): 'add-key' | 'key' | 'login' | 'model' | null {
  if (reason === 'no-key') return 'add-key';
  if (reason === 'key' || reason === 'login') return reason;
  return isEndedByPerson(reason) && reason !== 'credit' && reason !== 'limit' ? 'model' : null;
}

/** Why there is no report and what comes next, in one sentence for an owner, and in one that says who does it for anybody else. */
function reviewWords(message: NoReview, { isOwner, at, now }: { isOwner: boolean; at: (iso: string) => string; now: Date }): string {
  const { reason, provider, nextAt } = message;
  const company = provider ? companyOf(provider) : 'the model provider';
  const plan = provider ? planOf(provider) : 'model';
  const say = (owner: string, member: string) => (isOwner ? owner : `the owner must ${member}`);
  const next = !nextAt ? '' : ` The next one comes ${new Date(nextAt) > now ? at(nextAt) : 'soon'}.`;
  switch (reason) {
    case 'credit':
      return `${say(`add credit at ${company}.`, `add credit at ${company}.`)}${next}`;
    case 'limit':
      return `${say(`check your key and billing at ${company}.`, `check the key and billing at ${company}.`)}${next}`;
    case 'no-key':
      return provider ? say(`add your ${company} key.`, `add the ${company} key.`) : 'add the key of your model endpoint.';
    case 'key':
      return say(`${company} refused your key.`, `change the ${company} key.`);
    case 'login':
      return say(`log in to ${company} again.`, `log in to ${company} again.`);
    case 'plan':
      return `${isOwner ? 'your' : 'the'} ${plan} plan reached its limit.`;
    case 'no-quota':
      return say(`your ${company} key has no quota for this model.`, 'choose another model.');
    case 'day':
      return `${isOwner ? 'your' : 'the'} ${company} key used all its calls for the day.`;
    case 'model':
      return say('your key cannot use the chosen model.', 'choose another model.');
    case 'feature':
      return say(`your ${company} organization does not allow a feature that Madison needs.`, 'choose another provider.');
    case 'place':
      return say(`${company} does not offer its API here.`, 'choose another provider.');
    case 'request':
      return 'this is a fault in Madison.';
    case 'too-long':
      return 'there was more data than the model reads at once.';
    case 'overloaded':
      return `${company} was busy.${next}`;
    case 'down':
      return `${company} did not answer.${next}`;
    case 'busy':
      return `${company} got too many calls from your key.${next}`;
    case 'time':
      return `Madison ran out of time.${next}`;
    case 'answer':
      return `Madison's answer had a mistake.${next}`;
    case 'other':
      return `the review did not finish.${next}`;
    case 'own-limit': {
      const { startsAgain } = message;
      if (!startsAgain) return 'Madison is paused for this workspace.';
      const paused = 'Madison is paused for this workspace because of unusually high use.';
      // It can last longer than the next check.
      return nextAt && startsAgain > nextAt ? `${paused} It starts again ${at(startsAgain)}.` : `${paused}${next}`;
    }
  }
}

/** The words of a message. The days and times are the reader's own, unless a zone is named. */
export function messageWords(
  message: AccountMessage,
  {
    platform,
    isBack = false,
    mayConnect = true,
    isOnly = false,
    now = new Date(),
    timeZone,
  }: {
    platform: MadisonPlatform;
    /** With `stopped`: the connection is there again, and the next check starts the others. */
    isBack?: boolean;
    /** Only an owner connects an ad account, or changes the key and the model. Null while the page does not know who looks. */
    mayConnect?: boolean | null;
    /** With `no-review`: no ad account in view has a report, so none is named. */
    isOnly?: boolean;
    now?: Date;
    timeZone?: string;
  },
): { title: string; text: string | null } {
  const name = MADISON_PLATFORM_LABELS[platform];
  const at = (iso: string) => localMoment(new Date(iso), now, timeZone);
  const fromDay = (since: string) => {
    const from = dayOf(new Date(since), timeZone);
    return from === dayOf(now, timeZone) ? 'today' : `since ${dayRange(from, from)}`;
  };
  switch (message.kind) {
    case 'stopped':
      if (!isBack)
        return {
          title: `Madison stopped the checks of ${name}, because it ${NOT_FOUND}.`,
          text: mayConnect === null ? null : mayConnect ? 'Connect it again to start the checks.' : 'Ask the owner to connect it again.',
        };
      return {
        title: `${name} is connected again`,
        text: message.nextAt && new Date(message.nextAt) > now ? `The checks start ${at(message.nextAt)}.` : 'The checks start soon.',
      };
    case 'not-active':
      return {
        title: 'Google says that this ad account is not active',
        text: `Madison gets no new numbers until it is active again in ${name}.`,
      };
    case 'no-report': {
      const { since, nextAt, tooMuch } = message;
      const next = !nextAt ? '' : new Date(nextAt) > now ? ` Madison tries again ${at(nextAt)}.` : ' Madison tries again soon.';
      return {
        title: `No daily report of ${name} ${fromDay(since)}`,
        text: `${tooMuch ? 'Meta has too much data to send at once.' : `Madison could not read the numbers of ${name}.`}${next}`,
      };
    }
    case 'no-review':
      return {
        title: `No daily report ${isOnly ? '' : `of ${name} `}${fromDay(message.since)}: ${reviewWords(message, { isOwner: mayConnect === true, at, now })}`,
        text: null,
      };
    case 'missing-days':
      return { title: missingDaysText(message.missing), text: null };
  }
}
