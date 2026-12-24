import { and, count, eq, gt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ANTHROPIC_KEY_PATTERN, anthropicKeyProblem, anthropicKeyProblemText } from '@madison/errors/anthropic-key';
import { reportError } from '@madison/errors';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { logger } from '@madison/core/logger';
import { madisonAudit } from '../../db/schema/madison-tenancy';
import { activeWorkspaceId } from '../active-workspace';
import { recordAudit } from '../audit-log';
import { cloudMode } from '../install-mode';
import { KEY_FORM_HELP, KEY_PATTERNS } from '../providers/providers';
import { readClosedBar, saveClosedBar } from '../repositories/access-bar.repository';
import { readAnthropicKeyStatus, removeAnthropicKey, storeAnthropicKey } from '../secrets/anthropic-key';
import { readModelChoice, readProviderKeyStatus, removeProviderKey, storeModelChoice, storeProviderKey } from '../secrets/provider-key';
import { SealError, sealKeys } from '../secrets/seal';
import { readZernioKeyStatus, removeZernioKey, storeZernioKey } from '../secrets/zernio-key';
import type { MadisonDb } from '../types';
import { workspaceContext } from '../workspace-context';
import { readZernioTokenOwner } from '../zernio-login/identity';
import { loginTransaction } from '../zernio-login/install-token';
import { askKeyThatGoes, givenOf } from '../zernio-login/hosted-login';
import { mayTakeWorkspace, NoClearAnswer } from '../zernio-login/keep-workspace';
import { takeLoginLock } from '../zernio-login/lock';
import { readZernioLoginStatus } from '../zernio-login/login';
import { ANTHROPIC_CHECK_TEXT, checkAnthropicKey } from './change-anthropic-key';
import { checkProviderKey, refusalText } from './change-provider';
import { checkZernioKey } from './change-zernio-key';
import {
  CLOUD_KEY_NAMES,
  CLOUD_PROVIDERS,
  isCloudModelId,
  type CloudKeyName,
  type CloudKeys,
  type CloudKeyState,
  type CloudModel,
  type CloudZernioLogin,
} from './cloud-keys-contract';

/**
 * The keys of a hosted workspace, as its owner types them in Settings: the Zernio API key, and the Anthropic, OpenAI
 * and Gemini API keys that the cloud's model calls use (infra/worker/src/outbound.ts reads them, by workspace-key.ts). Each is
 * sealed with MADISON_SECRET_KEY in its own row of the workspace of the request (`activeWorkspaceId()`, from the session): never a
 * workspace that the page names. No answer, error or log of this file holds a key: the page gets the last 4 characters at most.
 *
 * Unlike the self-hosted code (change-*-key.ts) there is no agent service to tell, and no `.env` key that wins: the cloud reads the
 * workspace's row at each call. A subscription sign-in (a Claude login, ChatGPT) is for a self-hosted Madison only.
 */

type Env = Record<string, string | undefined>;

const refuse = (status: number, message: string, code: (typeof ErrorCodes)[keyof typeof ErrorCodes] = ErrorCodes.INVALID_RESOURCE_STATE) =>
  new ApiError({ code, status, message });
const fieldError = (message: string) => new ApiError({ code: ErrorCodes.INVALID_FIELD_VALUE, status: 400, message, param: 'key' });
const OTHER_WORKSPACE_KEY =
  'This key is of another Zernio workspace. Use a key of the workspace that this Madison works with, or contact support to move Madison to another one';
const NO_DATABASE = () => refuse(503, 'Madison’s database did not take the change. Try again.', ErrorCodes.TEMPORARILY_UNAVAILABLE);

/** A setting of the hosted Madison is wrong: the person can do nothing about it, and whoever runs it reads the log. */
const cannotStore = (what: 'key' | 'choice') =>
  refuse(
    503,
    reportError({
      where: `cloud settings, store a ${what}`,
      error: 'MADISON_SECRET_KEY is not set, or is not 64 characters 0-9 and a-f',
      text: `Madison cannot store your ${what} right now. Nothing was changed. Try again later.`,
      log: (line) => logger.error(line),
    }).text,
    ErrorCodes.TEMPORARILY_UNAVAILABLE,
  );

/** Every function here is of a hosted workspace: a self-hosted Madison has its own key pages. */
function requireCloud(env: Env): void {
  if (!cloudMode(env)) throw refuse(404, 'This Madison has no workspace keys', ErrorCodes.RESOURCE_NOT_FOUND);
}

function canStoreWith(env: Env): boolean {
  try {
    return sealKeys(env) !== null;
  } catch (error) {
    if (error instanceof SealError) return false;
    throw error;
  }
}

const stateOf = (status: { source: string; last4: string | null }): CloudKeyState =>
  status.source === 'stored'
    ? { state: 'set', last4: status.last4 }
    : status.source === 'unreadable'
      ? { state: 'unreadable', last4: status.last4 }
      : { state: 'none', last4: null };

/**
 * The model of the workspace, as the page shows it. Only the providers of the allow list, and never a custom endpoint: a row that
 * holds another provider is read as the default, as the workspace's object reads it (secrets/workspace-model-choice.ts).
 */
async function readCloudModel(db: () => MadisonDb, env: Env): Promise<CloudModel> {
  const { choice } = await readModelChoice(db, env);
  return (CLOUD_PROVIDERS as readonly string[]).includes(choice.provider)
    ? { provider: choice.provider, model: choice.model && isCloudModelId(choice.model) ? choice.model : null }
    : { provider: 'claude', model: null };
}

/** The workspace's Zernio login, as a page shows it to this person. */
async function readLogin(db: () => MadisonDb, env: Env, userId: string | null): Promise<CloudZernioLogin> {
  const workspaceId = activeWorkspaceId();
  const [login, closed] = await Promise.all([
    readZernioLoginStatus(db(), workspaceId, env),
    userId === null ? null : readClosedBar(db(), { workspaceId, userId }),
  ]);
  const { state, failure, zernioWorkspaceName, mayWrite, readOnlyChosen, rightMark, connectedBy } = login;
  const cannot = state === 'unreadable' || (state === 'connected' && failure?.why === 'client');
  return {
    state: cannot ? 'unavailable' : state,
    workspaceName: zernioWorkspaceName,
    mayWrite,
    readOnlyChosen,
    barClosed: rightMark !== null && closed === rightMark,
    connectedBy,
  };
}

/** This person closes the bar about the missing right, for the login or the choice that is there now. It says nothing about what they want. */
export async function closeRightBar(db: MadisonDb, userId: string, env: Env = process.env): Promise<void> {
  requireCloud(env);
  const workspaceId = activeWorkspaceId();
  const { rightMark } = await readZernioLoginStatus(db, workspaceId, env);
  if (rightMark !== null) await saveClosedBar(db, { workspaceId, userId }, rightMark);
}

/**
 * The state of the workspace's keys: set or not, and the last 4 characters. `canChange` is the caller's to add. `userId`: who looks, for the
 * bar that they closed.
 */
export async function readCloudKeys(
  db: () => MadisonDb,
  env: Env = process.env,
  userId: string | null = null,
): Promise<Omit<CloudKeys, 'canChange'> & { zernioLogin: CloudZernioLogin }> {
  requireCloud(env);
  const [zernioLogin, zernio, anthropic, openai, gemini, model] = await Promise.all([
    readLogin(db, env, userId),
    readZernioKeyStatus(db, env),
    readAnthropicKeyStatus(db, env),
    readProviderKeyStatus(db, 'openai', env),
    readProviderKeyStatus(db, 'gemini', env),
    readCloudModel(db, env),
  ]);
  return {
    keys: { zernio: stateOf(zernio), anthropic: stateOf(anthropic), openai: stateOf(openai), gemini: stateOf(gemini) },
    zernioLogin,
    model,
    canStore: canStoreWith(env),
  };
}

/** A typed key with no space, of the length and form of its provider: the self-hosted pages' rules. */
const KEY_FORMS: Record<CloudKeyName, RegExp> = {
  zernio: /^[\x21-\x7e]{16,500}$/,
  anthropic: ANTHROPIC_KEY_PATTERN,
  openai: KEY_PATTERNS.openai,
  gemini: KEY_PATTERNS.gemini,
};
const KEY_FORM_TEXT: Record<Exclude<CloudKeyName, 'anthropic'>, string> = {
  zernio: 'This is not a Zernio API key. Copy it again from zernio.com/dashboard/api-keys: it has no spaces.',
  openai: KEY_FORM_HELP.openai,
  gemini: KEY_FORM_HELP.gemini,
};

const keySchema = z.strictObject({ key: z.string().trim().max(610) });

/** The typed key, or a refusal that names the field and never repeats what was in it. */
function parseKey(name: CloudKeyName, input: unknown): string {
  const parsed = keySchema.safeParse(input);
  const key = parsed.success ? parsed.data.key : '';
  if (KEY_FORMS[name].test(key)) return key;
  if (name === 'anthropic') throw fieldError(anthropicKeyProblemText(anthropicKeyProblem(key) ?? 'not-a-key', { cloud: true }));
  throw fieldError(KEY_FORM_TEXT[name]);
}

/**
 * Asks the provider whether it takes the key. `true`: it does. `false`: no clear answer (no network, a limit); the key is kept, and
 * its first use shows whether it works. A key that the provider refuses is not saved. A Zernio key with no clear answer is not saved
 * either, as in the self-hosted page (change-zernio-key.ts).
 */
async function check(name: CloudKeyName, key: string, env: Env, fetchImpl: typeof fetch): Promise<boolean> {
  if (name === 'zernio') {
    await checkZernioKey(key, env);
    return true;
  }
  if (name === 'anthropic') {
    const answer = await checkAnthropicKey(key, { env, fetchImpl });
    if (answer === 'refused' || answer === 'unusable') throw fieldError(ANTHROPIC_CHECK_TEXT[answer]);
    return answer === 'works';
  }
  const refusal: { reason: string | null } = { reason: null };
  const answer = await checkProviderKey(name, key, { env, fetchImpl, refusal });
  if (answer === 'refused') throw fieldError(refusalText(name, refusal.reason));
  return answer === 'works';
}

/**
 * Stores the key when it is of the Zernio workspace that this Madison works with (zernio-login/keep-workspace.ts).
 */
async function storeOwnZernioKey(db: MadisonDb, key: string, env: Env, fetchImpl: typeof fetch): Promise<void> {
  const workspaceId = activeWorkspaceId();
  const deps = { fetch: fetchImpl };
  const owner = await readZernioTokenOwner(env.ZERNIO_URL || 'https://zernio.com', key, deps);
  const zernioWorkspaceId = owner?.workspace?.id ?? null;
  const read = <T>(run: (db: MadisonDb) => Promise<T>) => run(db);
  const given = await givenOf(read, workspaceId, { token: key, zernioWorkspaceId }, env, deps).catch((error: unknown) => {
    if (!(error instanceof NoClearAnswer)) throw error;
    throw refuse(502, 'Zernio gave no clear answer about this key, so it is not saved. Try again', ErrorCodes.TEMPORARILY_UNAVAILABLE);
  });
  await loginTransaction(db)(async (tx) => {
    // The locks of the login before the ones of the key's row, as in every write of a login.
    await takeLoginLock(tx, workspaceId);
    if (!(await mayTakeWorkspace(tx, workspaceId, given, env))) throw refuse(409, OTHER_WORKSPACE_KEY);
    await storeZernioKey(tx, key, env, zernioWorkspaceId);
  });
}

/** After this many keys that Madison checked, a workspace waits: Madison is no place to try out keys. */
const KEY_CHECKS_AN_HOUR = 20;

/** Counts one check, before the provider is asked and under a lock, so that requests at the same moment count each other. */
async function countKeyCheck(db: MadisonDb, name: CloudKeyName): Promise<void> {
  const workspaceId = activeWorkspaceId();
  const a = madisonAudit;
  await loginTransaction(db)(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('madison_key_checks'), hashtext(${workspaceId}))`);
    const since = new Date(Date.now() - 3_600_000);
    const [row] = await tx
      .select({ found: count() })
      .from(a)
      .where(and(eq(a.workspaceId, workspaceId), eq(a.action, 'key.checked'), gt(a.createdAt, since)));
    if ((row?.found ?? 0) >= KEY_CHECKS_AN_HOUR)
      throw refuse(
        429,
        `Madison checked ${KEY_CHECKS_AN_HOUR} keys in one hour, the most it can. Try again in an hour.`,
        ErrorCodes.USAGE_LIMIT_REACHED,
      );
    await recordAudit(tx, { workspaceId, action: 'key.checked', actorUserId: workspaceContext()?.userId ?? null, detail: { name } });
  });
}

/** Checks the key with its provider, then stores it sealed in the workspace of the request, in place of the one before. */
export async function changeCloudKey(
  db: () => MadisonDb,
  name: CloudKeyName,
  input: unknown,
  { env = process.env, fetchImpl = fetch }: { env?: Env; fetchImpl?: typeof fetch } = {},
): Promise<{ checked: boolean }> {
  requireCloud(env);
  if (!CLOUD_KEY_NAMES.includes(name)) throw refuse(404, 'No such key', ErrorCodes.RESOURCE_NOT_FOUND);
  if (!canStoreWith(env)) throw cannotStore('key');
  const key = parseKey(name, input);
  await countKeyCheck(db(), name);
  const checked = await check(name, key, env, fetchImpl);
  try {
    if (name === 'zernio') await storeOwnZernioKey(db(), key, env, fetchImpl);
    else if (name === 'anthropic') await storeAnthropicKey(db(), key, env);
    else await storeProviderKey(db(), name, key, env);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    // An error of the database names the values of its query, so it goes no further.
    throw NO_DATABASE();
  }
  return { checked };
}

/** Removes the key from the workspace of the request. Nothing happens when it has none. */
export async function deleteCloudKey(
  db: () => MadisonDb,
  name: CloudKeyName,
  { env = process.env, fetchImpl = fetch }: { env?: Env; fetchImpl?: typeof fetch } = {},
): Promise<void> {
  requireCloud(env);
  if (!CLOUD_KEY_NAMES.includes(name)) throw refuse(404, 'No such key', ErrorCodes.RESOURCE_NOT_FOUND);
  try {
    if (name === 'zernio') await removeZernioKey(db(), env, await askKeyThatGoes(db(), activeWorkspaceId(), env, { fetch: fetchImpl }));
    else if (name === 'anthropic') await removeAnthropicKey(db());
    else await removeProviderKey(db(), name);
  } catch {
    throw NO_DATABASE();
  }
}

const modelSchema = z.strictObject({
  provider: z.enum(CLOUD_PROVIDERS),
  // Empty: the provider's own default model.
  model: z
    .string()
    .trim()
    .max(100)
    .nullish()
    .transform((value) => value || null)
    .refine((value) => value === null || isCloudModelId(value)),
});

/**
 * Stores the model that the workspace's chats and jobs run on: a provider of the allow list (Claude, OpenAI, Gemini), each with its
 * API key, and a model id or none (the provider's default). The workspace's object reads it before each chat turn and job. No custom
 * endpoint and no sign-in: those are for a self-hosted Madison. Its change is audited (`settings.changed`) with the person.
 */
export async function changeCloudModel(db: () => MadisonDb, input: unknown, env: Env = process.env): Promise<void> {
  requireCloud(env);
  if (!canStoreWith(env)) throw cannotStore('choice');
  const parsed = modelSchema.safeParse(input);
  if (!parsed.success)
    throw new ApiError({
      code: ErrorCodes.INVALID_FIELD_VALUE,
      status: 400,
      message: 'Choose Claude, OpenAI or Gemini, and a model id of letters, digits and . _ - (or none). An API key goes in its own field.',
      param: 'provider',
    });
  const { provider, model } = parsed.data;
  try {
    // The choice and its audit row together, or neither.
    await db().transaction(async (tx) => {
      // The store's own transaction is this one.
      const inTx: MadisonDb = {
        select: tx.select.bind(tx),
        insert: tx.insert.bind(tx),
        update: tx.update.bind(tx),
        delete: tx.delete.bind(tx),
        transaction: (run) => run(tx),
      };
      await storeModelChoice(inTx, { provider, model, endpointUrl: null }, env);
      await recordAudit(tx, {
        workspaceId: activeWorkspaceId(),
        action: 'settings.changed',
        actorUserId: workspaceContext()?.userId ?? null,
        detail: { what: 'model', provider, model },
      });
    });
  } catch {
    throw NO_DATABASE();
  }
}
