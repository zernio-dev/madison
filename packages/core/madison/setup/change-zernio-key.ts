import { z } from 'zod';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { logger } from '@madison/core/logger';
import { envZernioKey, ZernioApiError, zernioV2 } from '../../zernio-api';
import { activeCompanyConfig } from '../active-workspace';
import { tellAgentZernioKeyChanged } from '../services/agent-client';

/** The Zernio key that a signed-in person types in the page. No error and no log of this file holds the key. */

type Env = Record<string, string | undefined>;

const TIMEOUT_MS = 15_000;
/** Visible ASCII only: another character cannot be in a header, and the error of the request would repeat the key. */
const keySchema = z.strictObject({
  key: z
    .string()
    .trim()
    .regex(/^[\x21-\x7e]{16,500}$/),
});

const refuse = (status: number, message: string, code: (typeof ErrorCodes)[keyof typeof ErrorCodes] = ErrorCodes.INVALID_RESOURCE_STATE) =>
  new ApiError({ code, status, message });

function refuseEnvKey(env: Env): void {
  if (envZernioKey(env))
    throw refuse(
      409,
      'Madison’s settings have a Zernio key (ZERNIO_API_KEY), and that one wins. Change it there, or remove it there first',
    );
}

/**
 * The 403 codes that Zernio gives to a key that it knows, and that may not do this (Zernio docs: "insufficient_permissions",
 * "workspace_forbidden"). A 401 is a key that it does not know. Any other 403, such as one of a firewall, proves nothing.
 */
const KNOWN_KEY_REFUSALS: ReadonlySet<string> = new Set(['insufficient_permissions', 'workspace_forbidden']);
/** Whether Zernio knows the key, and does not let it read what was asked. */
export const isLimitedKey = (error: unknown): boolean =>
  error instanceof ZernioApiError &&
  error.details.status === 403 &&
  Boolean(error.details.code && KNOWN_KEY_REFUSALS.has(error.details.code));

/** `details.reason` of the refusal of such a key: Zernio takes it, so it is no wrong key. */
const NO_ACCOUNTS = 'no_accounts';
export const isKeyWithoutAccounts = (error: unknown): boolean => error instanceof ApiError && error.details?.reason === NO_ACCOUNTS;

/**
 * A key that Zernio knows. One that may not read accounts (403) is fine once an ad account is chosen: it can still read ads. Before
 * that the person could choose none with it.
 */
export async function checkZernioKey(key: string, env: Env): Promise<void> {
  try {
    await zernioV2(key, env, { timeoutMs: TIMEOUT_MS }).get('/account-health', { platform: 'googleads', limit: 1 }, z.unknown());
  } catch (error) {
    if (isLimitedKey(error)) {
      if (activeCompanyConfig().accounts?.length) return;
      throw new ApiError({
        code: ErrorCodes.INVALID_FIELD_VALUE,
        status: 400,
        message:
          'This key may not read your accounts in Zernio, so you cannot choose an ad account with it. Use a key with access to accounts',
        details: { reason: NO_ACCOUNTS },
      });
    }
    if (error instanceof ZernioApiError && error.details.status === 401)
      throw refuse(
        400,
        'Zernio does not accept this key. Copy it again from zernio.com/dashboard/api-keys',
        ErrorCodes.INVALID_FIELD_VALUE,
      );
    throw refuse(502, 'Zernio gave no clear answer about this key, so it is not saved. Try again', ErrorCodes.TEMPORARILY_UNAVAILABLE);
  }
}

/** An error of the database names the values of its query, so it goes no further. */
async function change(write: () => Promise<void>): Promise<void> {
  try {
    await write();
  } catch (error) {
    // Madison's own refusal has words of its own.
    if (error instanceof ApiError) throw error;
    throw refuse(503, 'Madison’s database did not take the change. Try again', ErrorCodes.TEMPORARILY_UNAVAILABLE);
  }
  // The key is stored, whatever the agent service says now: it asks again by itself, and the page shows whether it has a key.
  const taken = await tellAgentZernioKeyChanged().catch(() => false);
  if (!taken) logger.warn('[madison/setup] the agent service did not take the changed Zernio key');
}

interface Change {
  canStore: boolean;
  env: Env;
  allow: (key: string) => Promise<void>;
  store: (key: string) => Promise<void>;
}

/**
 * Tries the key at Zernio, then stores it with `store`. Gives the key as it was stored (trimmed). `allow` runs for a key that Zernio
 * takes, before it is stored: it throws to refuse the key.
 */
export async function changeZernioKey(input: unknown, { canStore, env, allow, store }: Change): Promise<string> {
  refuseEnvKey(env);
  if (!canStore)
    throw refuse(
      503,
      'Madison can store no key: MADISON_SECRET_KEY is not set, or is not 64 characters 0-9 and a-f',
      ErrorCodes.TEMPORARILY_UNAVAILABLE,
    );
  const parsed = keySchema.safeParse(input);
  // Not the error of zod, which can repeat what it read.
  if (!parsed.success) throw new ApiError({ code: ErrorCodes.INVALID_FIELD_VALUE, message: 'This is not a Zernio API key', param: 'key' });
  const { key } = parsed.data;
  await checkZernioKey(key, env);
  await allow(key);
  await change(() => store(key));
  return key;
}
