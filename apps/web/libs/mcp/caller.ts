import { getDb } from '@madison/core/db';
import { activeWorkspaceId } from '@madison/core/madison/active-workspace';
import { appKeyHash, findAppKey, noteAppKeyUse } from '@madison/core/madison/app-keys/app-keys';
import { waitsForNewOwner } from '@madison/core/madison/zernio-login/install-owner';

import { localRefusal } from '@/libs/auth/local-request';
import { signInErrorMessage } from '@/libs/auth/sign-in-errors';
import { ownerOnly, staffVerdict } from '@/libs/auth/staff';

import type { McpLimits } from './limits';

/** The person that a key acts as, and the app that has it. */
export interface McpCaller {
  workspaceId: string;
  email: string;
  keyId: string;
  /** The name of the key, which the person gave. */
  app: string;
  /** Where this caller reaches Madison: the links in the answers open there, also through a tunnel with another port. */
  site: string;
  /** When the request came in: the time of a call counts from there. */
  since: number;
}

export type McpRefusal = { status: 401 | 403 | 429; message: string };

const WRONG = 'This key does not open Madison. Make a new one in Settings, under Connect an app.';

/**
 * Who sends this request, by its key alone. A cookie never counts: a page of another site can make a browser send it. The address counts as at the login
 * (local-request.ts): only from this computer, and with the Origin of Madison or none. A key does what its person may do now: it ends with
 * their account, their right to use this Madison, and an install that waits for another owner.
 */
export async function mcpCaller(headers: Headers, limits: McpLimits): Promise<McpCaller | McpRefusal> {
  const since = Date.now();
  const refusal = await localRefusal(headers);
  if (refusal) return { status: 403, message: signInErrorMessage(refusal) ?? 'Madison answers only on its own computer' };
  const [, key = null] = /^Bearer ([^\s]+)$/i.exec(headers.get('authorization') ?? '') ?? [];
  if (key === null) return { status: 401, message: 'Send a key of Madison as a bearer token. Settings, Connect an app, makes one.' };
  const hash = appKeyHash(key);
  if (!limits.mayLookUp(hash)) return { status: 429, message: 'Too many wrong keys. Wait a minute.' };
  const db = getDb();
  const workspaceId = activeWorkspaceId();
  const found = hash === null ? null : await findAppKey(db, { workspaceId, keyHash: hash });
  if (!hash || !found || staffVerdict(found.user, ownerOnly) !== 'staff' || (await waitsForNewOwner(db))) {
    limits.wrongKey(hash);
    return { status: 401, message: WRONG };
  }
  limits.rightKey(hash);
  if (!limits.takeCall(found.id)) return { status: 429, message: 'This key asked too often. Wait a minute.' };
  await noteAppKeyUse(db, { workspaceId, id: found.id });
  return { workspaceId, email: found.user.email, keyId: found.id, app: found.name, site: `http://${headers.get('host')}`, since };
}
