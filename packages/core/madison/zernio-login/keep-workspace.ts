import { eq } from 'drizzle-orm';
import { z } from 'zod';

import { madisonWorkspaceSettings } from '../../db/schema/madison-tenancy';
import { zernioV2Url } from '../../zernio-api/client';
import { activeCompanyConfig } from '../active-workspace';
import { cloudMode } from '../install-mode';
import { findAllOwnRuleIds } from '../repositories/own-rules.repository';
import type { MadisonDb } from '../types';
import { accountsOf } from '../workspace-settings-write';
import { type OAuthDeps, send } from './client';
import { readKnownWorkspace } from './known-workspace';

/**
 * A Madison in use keeps its Zernio workspace. Its ad accounts, its rules and its staged ad changes are of that one: with a login of
 * another one they would stay on there, and Madison would not see them. So a new login or key must be of the same Zernio workspace. A
 * Madison that has no ad account and no rule yet takes any. Every way in asks here: "Connect again", a connect after a disconnect, a
 * sign-in, a typed key, a new owner.
 */

type Settings = Record<string, string | undefined>;

/** What ties a Madison to its Zernio workspace. */
export interface ZernioUse {
  /** Zernio's connections of the chosen ad accounts. */
  connections: string[];
  /** The ids in Zernio of the rules that Madison made. */
  rules: string[];
}

export const inUse = ({ connections, rules }: ZernioUse): boolean => connections.length > 0 || rules.length > 0;

export async function readZernioUse(db: MadisonDb, workspaceId: string, settings: Settings): Promise<ZernioUse> {
  const accounts = cloudMode(settings) ? await storedAccounts(db, workspaceId) : (activeCompanyConfig().accounts ?? []);
  return {
    connections: [...new Set(accounts.map(({ socialAccountId }) => String(socialAccountId)))],
    rules: await findAllOwnRuleIds(db, workspaceId),
  };
}

/** From the row, and not from the request's copy: another tab can have chosen an ad account since. */
async function storedAccounts(db: MadisonDb, workspaceId: string) {
  const t = madisonWorkspaceSettings;
  const [row] = await db.select({ settings: t.settings }).from(t).where(eq(t.workspaceId, workspaceId)).limit(1);
  return accountsOf(row?.settings ?? {});
}

/** Zernio did not say whether a login or key sees something: nothing is switched on a guess. */
export class NoClearAnswer extends Error {}

/** What a person gives now. `reached`: the connections and the rules of `ZernioUse` that it sees; not read for the same workspace. */
export interface GivenWorkspace {
  zernioWorkspaceId: string | null;
  reached: readonly string[];
  /** Whose the key on file is, as Zernio says, when Madison's own rows do not say which workspace it works with. */
  ofKeyOnFile?: string | null;
}

/**
 * The rule: the same workspace. With an id that is not known, a login or key that sees every chosen ad account's connection, or without an
 * ad account one of Madison's rules: a person can have deleted the others.
 *
 * One of another workspace is taken only when it sees every chosen ad account and every rule of Madison. A connection is of one workspace,
 * so this lets a Madison back that was moved away from its ad accounts before this rule was there, and leaves no rule behind.
 */
export function keepsWorkspace(use: ZernioUse, known: string | null, given: GivenWorkspace): boolean {
  if (!inUse(use)) return true;
  const sees = (id: string) => given.reached.includes(id);
  const hasAccounts = use.connections.length > 0;
  if (known && given.zernioWorkspaceId)
    return known === given.zernioWorkspaceId || (hasAccounts && use.connections.every(sees) && use.rules.every(sees));
  return hasAccounts ? use.connections.every(sees) : use.rules.some(sees);
}

/**
 * Whether this token sees it. Zernio answers 404 for something of another workspace, and 403 with a code of `KNOWN_REFUSALS` for
 * something that this token may not see. No clear answer throws: the person tries again.
 */
async function sees(path: string, token: string, settings: Settings, deps: OAuthDeps): Promise<boolean> {
  const answer = await send(
    new URL(`${zernioV2Url(settings)}/${path}`),
    { method: 'GET', headers: { Accept: 'application/json', Authorization: `Bearer ${token}` } },
    deps,
  );
  if (answer?.status === 200) return true;
  if (answer?.status === 404 || (answer?.status === 403 && KNOWN_REFUSALS.has(refusalCode(answer.body)))) return false;
  throw new NoClearAnswer('Zernio did not say what this login sees');
}

/**
 * The 403 codes that Zernio gives to a key or a login that it knows, and that may not do this (Zernio docs: "insufficient_permissions",
 * "workspace_forbidden"). A 401 is one that it does not know. Any other 403, such as one of a firewall, proves nothing.
 */
export const KNOWN_REFUSALS: ReadonlySet<string> = new Set(['insufficient_permissions', 'workspace_forbidden']);
const refusal = z.object({ error: z.object({ code: z.string() }) });
const refusalCode = (body: unknown): string => refusal.safeParse(body).data?.error.code ?? '';

/** What of these it sees, one after the other. `until`: it stops at the first one that it sees, or that it does not see. */
async function reachedOf(ids: readonly string[], look: (id: string) => Promise<boolean>, until: boolean): Promise<string[]> {
  const reached: string[] = [];
  for (const id of ids.slice(0, MAX_LOOKS)) {
    const seen = await look(id);
    if (seen) reached.push(id);
    if (seen === until) break;
  }
  return reached;
}
/** Far more than Madison makes, so that a person does not wait for ever. What is not asked for counts as not seen. */
const MAX_LOOKS = 100;

/** For the check under the lock, which calls nobody: asks Zernio before it, and not for the same workspace. */
export async function givenWorkspace(
  { use, known }: { use: ZernioUse; known: string | null },
  { token, zernioWorkspaceId }: { token: string; zernioWorkspaceId: string | null },
  settings: Settings,
  deps: OAuthDeps = {},
): Promise<GivenWorkspace> {
  const seesAccount = (id: string) => sees(`accounts/${encodeURIComponent(id)}/health`, token, settings, deps);
  const seesRule = (id: string) => sees(`automations/${encodeURIComponent(id)}`, token, settings, deps);
  const { connections, rules } = use;
  if (!inUse(use) || (known && known === zernioWorkspaceId)) return { zernioWorkspaceId, reached: [] };
  // Zernio cannot say it now. Stored without a name, it would hide the workspace that Madison knows from the next login.
  if (known && !zernioWorkspaceId) throw new NoClearAnswer('Zernio did not say which workspace this login is of');
  if (!known) {
    const reached = connections.length ? await reachedOf(connections, seesAccount, false) : await reachedOf(rules, seesRule, true);
    return { zernioWorkspaceId, reached };
  }
  // Of another workspace: only a clear yes for each of them counts, and an answer that does not come is a no.
  try {
    const accounts = await reachedOf(connections, seesAccount, false);
    const all = accounts.length > 0 && accounts.length === connections.length;
    return { zernioWorkspaceId, reached: all ? [...accounts, ...(await reachedOf(rules, seesRule, false))] : [] };
  } catch (error) {
    if (error instanceof NoClearAnswer) return { zernioWorkspaceId, reached: [] };
    throw error;
  }
}

/** `keepsWorkspace` with the rows of now: under the lock of the login, which the choice of an ad account takes too. */
export async function mayTakeWorkspace(db: MadisonDb, workspaceId: string, given: GivenWorkspace, settings: Settings): Promise<boolean> {
  const known = (await readKnownWorkspace(db, workspaceId, settings)) ?? given.ofKeyOnFile ?? null;
  return keepsWorkspace(await readZernioUse(db, workspaceId, settings), known, given);
}
