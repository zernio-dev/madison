import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { relayedText } from '@madison/errors';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { logger } from '@madison/core/logger';
import type { MadisonPlatform } from '../config';
import { type ZernioApi, ZernioApiError } from '../../zernio-api';
import { pagination } from './ad-account-list';
import type { ConnectOutcome, PaymentWords, ZernioPage } from './connect-contract';
import { ask, CONNECT_MS, logRefusal } from './zernio-ask';
import { needsAfterLogin } from './zernio-billing';

/**
 * Starts the login of an ad platform in Zernio, for the signed-in owner of a self-hosted Madison or of a cloud workspace (with its own key), and reads how it ended. Zernio's
 * own sign-in page does the login (Zernio-branded); Madison only asks for its link and gives it a way back. Zernio's v2 API:
 * `POST /v2/connections` answers `awaiting_authorization` with an `authUrl`, and `GET /v2/connections/{id}` says how the login ended.
 * The agent's tool gate refuses these operations (apps/server/src/guard.ts).
 */

/** What Zernio's `POST /v2/connections` takes for each platform. Meta Ads opens Facebook Login for Business, which has its own token. */
const LOGIN: Record<MadisonPlatform, { platform: 'googleads' | 'metaads'; loginMode?: 'business' }> = {
  google: { platform: 'googleads' },
  meta: { platform: 'metaads', loginMode: 'business' },
};

/**
 * The person refused on the platform's page: Meta's code is `meta_ads_authorization_denied`. Google Ads has one code for a refusal and
 * for other failures, and then Google's own `access_denied` is in the message.
 */
const DENIED = /\b(?:[a-z]+_)*(?:access|authorization)_denied\b/;

const connectionSchema = z.object({
  id: z.string().regex(/^[0-9a-f]{24}$/),
  status: z.enum(['awaiting_authorization', 'awaiting_selection', 'connected', 'failed', 'expired']),
  authUrl: z.string().nullish(),
  error: z.object({ code: z.string().nullish(), message: z.string() }).nullish(),
});
const profilesSchema = z.object({
  data: z.array(z.object({ id: z.string(), isDefault: z.boolean().nullish() })),
  pagination,
});
const healthPageSchema = z.object({ data: z.array(z.object({ profileId: z.string() })) });

/** The link goes to the person's browser: only a web address, never a script or a file. */
function isWebAddress(text: string): boolean {
  return URL.canParse(text) && /^https?:$/.test(new URL(text).protocol);
}

const noProfile = () =>
  new ApiError({
    code: ErrorCodes.INVALID_RESOURCE_STATE,
    status: 409,
    message: 'Your Zernio workspace has no profile. Make one in Zernio, then connect again.',
    details: { zernioPage: 'profiles' satisfies ZernioPage },
  });

const takenSchema = z.object({ existingProfileId: z.string() });

async function readProfile(zernio: ZernioApi): Promise<string | undefined> {
  const { data } = await zernio.get('/profiles', { limit: 100 }, profilesSchema);
  return (data.find(({ isDefault }) => isDefault) ?? data[0])?.id;
}

/** Makes the profile. Null when its name is taken by one that this key does not reach: a name is used once by a person, in all their workspaces. */
async function makeProfile(zernio: ZernioApi, name: string): Promise<string | null> {
  try {
    const made = await zernio.request({
      method: 'POST',
      path: '/profiles',
      body: { name },
      idempotencyKey: randomUUID(),
      schema: z.object({ id: z.string() }),
    });
    logger.info('[madison/setup] a profile made in Zernio');
    return made.id;
  } catch (error) {
    if (!(error instanceof ZernioApiError) || error.details.code !== 'profile_name_conflict') throw error;
    return takenSchema.safeParse(error.details.info).data?.existingProfileId ?? null;
  }
}

/** A Zernio workspace can have no profile, and a login needs one: it gets the profile that Zernio gives to a new workspace. */
async function firstProfile(zernio: ZernioApi): Promise<string> {
  let refusal: ZernioApiError | undefined;
  try {
    // A name that is taken can be of a second press, or of a second page: the list has it then.
    const id = (await makeProfile(zernio, 'Default')) ?? (await readProfile(zernio)) ?? (await makeProfile(zernio, 'Madison'));
    if (id) return id;
  } catch (error) {
    // This Zernio login may not make one: the person makes it in Zernio.
    if (!(error instanceof ZernioApiError) || error.details.status !== 403) throw error;
    refusal = error;
  }
  logRefusal({ route: 'POST /profiles', status: refusal?.details.status ?? 409, code: refusal?.details.code ?? 'profile_name_conflict' });
  throw noProfile();
}

/**
 * The profile that holds the login: the one of a connection of this platform that the key already has (so a login that ended is
 * made again where it was), else the default profile, else the oldest, else a new one.
 */
async function profileOf(zernio: ZernioApi, platform: MadisonPlatform): Promise<string> {
  const { data: connections } = await zernio.get('/account-health', { platform: LOGIN[platform].platform, limit: 1 }, healthPageSchema);
  if (connections[0]) return connections[0].profileId;
  return (await readProfile(zernio)) ?? firstProfile(zernio);
}

/**
 * Asks Zernio for the link of the login of one ad platform. `returnUrl` is where Zernio sends the person after the login, and the
 * caller made it from the address of this Madison and nothing else. Gives the link and the id of the connection that Zernio opened.
 */
export function startAdsLogin(platform: MadisonPlatform, returnUrl: string): Promise<{ url: string; connectionId: string }> {
  return ask(
    async (zernio) => {
      const profileId = await profileOf(zernio, platform);
      const connection = await zernio.post('/connections', { ...LOGIN[platform], profileId, redirectUrl: returnUrl }, connectionSchema);
      if (connection.status !== 'awaiting_authorization' || !connection.authUrl || !isWebAddress(connection.authUrl)) {
        throw new ApiError({
          code: ErrorCodes.TEMPORARILY_UNAVAILABLE,
          status: 502,
          message: 'Zernio did not give a link to log in. Try again',
        });
      }
      return { url: connection.authUrl, connectionId: connection.id };
    },
    { allMs: CONNECT_MS },
  );
}

/**
 * How the login that `startAdsLogin` opened has ended, from Zernio and never from the address the person came back to. `words`: the reason
 * that the address brings, which counts only when Zernio says that its billing refused the login.
 */
export function readAdsLogin(connectionId: string, words: PaymentWords = {}): Promise<ConnectOutcome> {
  return ask(async (zernio) => {
    const connection = await zernio.get(`/connections/${connectionId}`, {}, connectionSchema);
    switch (connection.status) {
      case 'connected':
        return { status: 'connected', message: null };
      case 'failed': {
        if (DENIED.test(`${connection.error?.code} ${connection.error?.message}`)) {
          logger.warn('[madison/setup] a person did not allow access to an ad platform', { connectionId });
          return { status: 'failed', message: 'Access was not allowed.', denied: true };
        }
        const needs = needsAfterLogin(connection.error?.code, words);
        if (needs) logRefusal({ route: 'GET /connections/{id}', code: connection.error?.code ?? undefined, reason: words.reason });
        return {
          status: 'failed',
          message:
            needs?.text ??
            (connection.error
              ? relayedText({
                  where: 'ad platform login',
                  said: connection.error.message,
                  text: needs
                    ? 'Zernio needs something in its billing first. Look there, then connect again.'
                    : 'Zernio could not finish the login. Connect again.',
                  log: (line) => logger.error(line),
                })
              : 'Zernio could not finish the login.'),
          ...(needs?.page ? { zernioPage: needs.page } : {}),
        };
      }
      case 'expired':
        return { status: 'failed', message: 'The login took too long. Connect again.' };
      default:
        return { status: 'pending', message: null };
    }
  });
}
