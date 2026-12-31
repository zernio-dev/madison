import { createHash } from 'node:crypto';

import { errorForLog } from '@madison/errors';

import { neverConnected } from '@madison/core/madison/zernio-login/hosted-login';
import { zernioV2Url } from '@madison/core/zernio-api/client';

import { afterAnswer } from '@/libs/api/after-answer';

import { type AdsTracking, adsTracking } from './config';
import { type Visitor, visitorOf } from './visitor';

/**
 * What the ads bring to the hosted service: a person's first account, and the first Zernio connection of a workspace. Each goes once, through
 * Zernio's own conversions API, after the answer to the person. Zernio finds the ad click by the visitor's id, so nothing else about the
 * person goes along but the country: no name, no email, no IP address. A failure is a line in the log and nothing more.
 */
type Env = Record<string, string | undefined>;

/** Names of Madison's own. A common name such as `CompleteRegistration` could reach the ad accounts of another product. */
const EVENTS = { signUp: 'MadisonSignUp', connected: 'MadisonConnected' } as const;
const WAIT_MS = 5_000;
const RETRY_AFTER_MS = 1_000;

/** The website asks for the measuring of ads only, so `adPersonalization` stays out. A `DENIED` there would stop the event. */
const GRANTED = { adStorage: 'GRANTED', adUserData: 'GRANTED', analyticsStorage: 'GRANTED' };

interface Report {
  event: keyof typeof EVENTS;
  /** The user or the workspace. Only its hash leaves: the same one gives the same event, however often it is sent. */
  of: string;
  visitor: Visitor;
}

const mayPass = (status: number) => status === 409 || status === 429 || status >= 500;

/** Sends one event, and once more when the first try can have failed for a moment. The key and the body stay the same, so it counts once. */
async function send({ key, profileId }: AdsTracking, { event, of, visitor }: Report, settings: Env): Promise<void> {
  const eventId = `${event}-${createHash('sha256').update(`${event}:${of}`).digest('hex').slice(0, 32)}`;
  const body = JSON.stringify({
    profileId,
    events: [
      {
        eventName: EVENTS[event],
        eventTime: Math.floor(Date.now() / 1000),
        eventId,
        actionSource: 'web',
        user: { visitorId: visitor.id, ...(visitor.country ? { country: visitor.country } : {}) },
        ...(visitor.saidYes ? { consent: GRANTED } : {}),
      },
    ],
  });
  const attempt = () =>
    fetch(`${zernioV2Url(settings)}/tracking/events`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'Idempotency-Key': eventId },
      body,
      signal: AbortSignal.timeout(WAIT_MS),
    });
  let answer = await attempt().catch(() => null);
  if (!answer || mayPass(answer.status)) {
    await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER_MS));
    answer = await attempt();
  }
  if (!answer.ok) throw new Error(`Zernio answered ${answer.status}`);
}

function report(tracking: AdsTracking, what: Report, settings: Env): void {
  afterAnswer(() =>
    send(tracking, what, settings).catch((error: unknown) =>
      console.error(`[ads-tracking] ${what.event} was not sent:`, errorForLog(error)),
    ),
  );
}

/** Reports the account that better-auth just made for a new person. */
export function reportSignUp(headers: Headers | null | undefined, userId: string, settings: Env = process.env): void {
  const tracking = adsTracking(settings);
  const visitor = tracking && visitorOf(headers);
  if (tracking && visitor) report(tracking, { event: 'signUp', of: userId, visitor }, settings);
}

/**
 * Asked before a workspace gets a Zernio login or key: gives what reports the connection, for the caller to run when it was stored. It does
 * nothing when the workspace was connected before, or when nobody is to be reported; then the database is not asked either.
 */
export async function firstConnection(
  headers: Headers | null | undefined,
  workspaceId: string,
  { settings = process.env, isNeverConnected = neverConnected }: { settings?: Env; isNeverConnected?: typeof neverConnected } = {},
): Promise<() => void> {
  const nothing = () => {};
  const tracking = adsTracking(settings);
  const visitor = tracking && visitorOf(headers);
  if (!tracking || !visitor) return nothing;
  try {
    if (!(await isNeverConnected(workspaceId, settings))) return nothing;
  } catch (error) {
    console.error('[ads-tracking] whether the workspace was ever connected was not read:', errorForLog(error));
    return nothing;
  }
  return () => report(tracking, { event: 'connected', of: workspaceId, visitor }, settings);
}
