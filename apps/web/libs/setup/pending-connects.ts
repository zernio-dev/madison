import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import type { MadisonPlatform } from '@madison/core/madison/config';

/** The logins that the owner started in Zernio and has not come back from. A login that takes longer than this is over in Zernio too. */
const TTL_MS = 60 * 60 * 1000;
/** Far more than one person starts; the oldest go first, so a program that asks without end cannot fill the memory. */
const MAX_PENDING = 20;

interface Pending {
  platform: MadisonPlatform;
  connectionId: string;
  until: number;
}

/** On the process, not in this module: Next can load the module once for the pages and once for the routes. */
const held = globalThis as { __madisonPendingConnects?: Map<string, Pending> };
const pending = (): Map<string, Pending> => (held.__madisonPendingConnects ??= new Map());

function dropOld(now: number): void {
  for (const [state, { until }] of pending()) if (until <= now) pending().delete(state);
  while (pending().size >= MAX_PENDING) pending().delete(pending().keys().next().value!);
}

/** A new state: 128 random bits that the way back carries. It ties the return to the login that Madison started. */
export const newConnectState = (): string => randomBytes(16).toString('hex');

export function rememberConnect(state: string, platform: MadisonPlatform, connectionId: string, now = Date.now()): void {
  dropOld(now);
  pending().set(state, { platform, connectionId, until: now + TTL_MS });
}

/** The login that this state names, or null when it is not one of ours (made up, old, or from before a restart). */
export function recallConnect(state: string, now = Date.now()): Pick<Pending, 'platform' | 'connectionId'> | null {
  const found = pending().get(state);
  if (!found || found.until <= now) return null;
  return { platform: found.platform, connectionId: found.connectionId };
}

/** For tests. */
export const forgetConnects = (): void => pending().clear();

/**
 * The cloud keeps no login in memory: a person's way back can reach another instance of the app, and every workspace shares it.
 * The login that a person started goes in a cookie of their browser, signed with the app's secret, that names the workspace, the
 * person, the state of the way back, the platform and Zernio's connection: one login at a time, for TTL_MS, and read once.
 */
export const CLOUD_CONNECT_COOKIE = 'madison_connect';
/** Only the connect route gets it back. */
export const CLOUD_CONNECT_PATH = '/api/setup/connect';
export const CLOUD_CONNECT_MAX_AGE_S = TTL_MS / 1000;

interface CloudPending extends Pending {
  workspaceId: string;
  userId: string;
  state: string;
}

/** A key of its own for these cookies, from the app's secret: a signature here never signs anything else. */
const macOf = (secret: string, payload: string): Buffer =>
  createHmac('sha256', createHmac('sha256', secret).update('madison-connect-cookie').digest()).update(payload).digest();

export function sealCloudConnect(
  secret: string,
  login: { workspaceId: string; userId: string; state: string; platform: MadisonPlatform; connectionId: string },
  now = Date.now(),
): string {
  const payload = Buffer.from(JSON.stringify({ ...login, until: now + TTL_MS } satisfies CloudPending)).toString('base64url');
  return `${payload}.${macOf(secret, payload).toString('base64url')}`;
}

/**
 * The login of this cookie, if it is signed by this app, not over, and for this workspace and this state; else null. The state is the
 * one thing that the way back carries: everything else comes from the cookie, and Zernio is asked how the login ended.
 */
export function openCloudConnect(
  secret: string,
  cookie: string | undefined,
  { workspaceId, userId, state }: { workspaceId: string; userId: string; state: string },
  now = Date.now(),
): Pick<Pending, 'platform' | 'connectionId'> | null {
  const [payload, mac, ...rest] = (cookie ?? '').split('.');
  if (!payload || !mac || rest.length > 0) return null;
  const expected = macOf(secret, payload);
  const given = Buffer.from(mac, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let login: CloudPending;
  try {
    login = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as CloudPending;
  } catch {
    return null;
  }
  if (login.workspaceId !== workspaceId || login.userId !== userId || login.state !== state || !(login.until > now)) return null;
  if (login.platform !== 'google' && login.platform !== 'meta') return null;
  if (typeof login.connectionId !== 'string' || !/^[0-9a-f]{24}$/.test(login.connectionId)) return null;
  return { platform: login.platform, connectionId: login.connectionId };
}
