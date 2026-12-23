import { errorForLog } from '@madison/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { getDb, withWorkspace } from '@madison/core/db/client';
import { unfinishedDeleteOf, workspacesOfPerson } from '@madison/core/madison/cloud/sign-up';
import { cloudMode } from '@madison/core/madison/install-mode';
import { joinWithInvite } from '@madison/core/madison/members/join';
import type { Replaced } from '@madison/core/madison/members/members';
import { isOwnFreeWorkspace, removeUnusedWorkspace, usesOf, type WorkspaceUse } from '@madison/core/madison/members/unused-workspace';
import { inviteOfLink, type WaitingInvite, waitingInvites } from '@madison/core/madison/members/waiting-invites';
import type { MadisonDb, MadisonQueries } from '@madison/core/madison/types';
import { workspaceBrainStore } from '@madison/core/madison/workspace-exit/stores';
import { readLoginToEnd } from '@madison/core/madison/zernio-login/hosted-login';

import { moveSessionsTo, personOfRequest, type SignedInPerson } from '@/libs/auth';
import { asMembersAnswer, originOfChange } from '@/libs/members';

/**
 * The workspace that a person has already, as the offer of an invite sees it:
 * - `empty`: the free workspace that their sign-up made, and nobody used it. Joining another replaces it.
 * - `used`: theirs, with `uses` in it. Nothing of it changes. `free`: their sign-up made it, so they may delete it in Settings.
 * - `suspended`: theirs, and staff stopped it. Nothing of it changes.
 * - `unknown`: theirs, and Madison could not read whether it is empty. Treated as used.
 * - `member`: another owner's.
 */
export type OwnWorkspace =
  | { id: string; state: 'empty' | 'suspended' | 'unknown' | 'member' }
  | { id: string; state: 'used'; uses: WorkspaceUse[]; free: boolean };

export type JoinOffer = { person: SignedInPerson; invites: WaitingInvite[]; own: OwnWorkspace | null };

/** A store that does not answer in this time counts as not read: the last look runs in the join's transaction, which holds locks. */
const BRAIN_READ_MS = 5000;

/** Whether the workspace never had a file in the brain store. Only a read that worked, and found none, says so. */
async function brainOf(workspaceId: string): Promise<'none' | 'some' | 'unknown'> {
  const store = workspaceBrainStore();
  if (!store) return 'unknown';
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer in ${BRAIN_READ_MS} ms`)), BRAIN_READ_MS);
    });
    return (await Promise.race([store.hasFiles(workspaceId), late])) ? 'some' : 'none';
  } catch (error) {
    console.error('[join] the brain store was not read:', errorForLog(error));
    return 'unknown';
  } finally {
    clearTimeout(timer);
  }
}

type PersonsWorkspace = Awaited<ReturnType<typeof workspacesOfPerson>>[number];

async function lookInto({ workspaceId: id, role, suspended }: PersonsWorkspace, others: number, personId: string): Promise<OwnWorkspace> {
  // More than one is no state that Madison makes: nothing is replaced then.
  if (role !== 'owner' || others > 0) return { id, state: 'member' };
  if (suspended) return { id, state: 'suspended' };
  const brain = await brainOf(id);
  const { uses, free } = await withWorkspace(id, async (db) => {
    const queries = db as unknown as MadisonQueries;
    return { uses: await usesOf(queries, id), free: await isOwnFreeWorkspace(queries, id, personId) };
  });
  if (brain === 'some') uses.add('brain');
  if (uses.size > 0) return { id, state: 'used', uses: [...uses], free };
  if (!free) return { id, state: 'used', uses: ['data'], free };
  return { id, state: brain === 'none' ? 'empty' : 'unknown' };
}

/**
 * What waits for the signed-in person of this request, and what they have already. Null when nobody is signed in. `only`: the
 * invite of the link they opened, which is always offered. `oldLogin`: something waits, and they must log in again to see it. With nothing waiting, their own workspace is not looked into: every sign-in comes by here.
 *
 * A session that names no workspace, of a person who has one by now (they joined in another browser), gets that one here: the
 * app sends such a session to /join, and /join would send it back for ever.
 */
export async function joinOffer(only: string | null = null): Promise<(JoinOffer & { hasWorkspace: boolean; oldLogin: boolean }) | null> {
  const person = await personOfRequest();
  if (!person) return null;
  const [waiting, [own, ...more]] = await Promise.all([waitingInvites(getDb(), person.id), workspacesOfPerson(getDb(), person.id)]);
  if (own && !person.sessionWorkspace) await moveSessionsTo(person.id, own.workspaceId);
  const opened =
    only && !waiting.some(({ id }) => id === only)
      ? await inviteOfLink(getDb(), { inviteId: only, person }, (workspaceId, run) =>
          // Also one that is being deleted: `inviteOfLink` reads that, and gives no invite.
          withWorkspace(workspaceId, (db) => run(db), undefined, { deleting: true }),
        )
      : null;
  const all = opened ? [opened, ...waiting] : waiting;
  const invites = own && only ? all.filter(({ id }) => id === only) : all;
  // An invite asks for a sign-in of the last 24 hours (`recent`).
  const oldLogin = invites.length > 0 && !person.recent;
  if (!own || invites.length === 0 || !person.recent)
    return { person, invites: person.recent ? invites : [], own: null, hasWorkspace: Boolean(own), oldLogin };
  return { person, invites, own: await lookInto(own, more.length, person.id), hasWorkspace: true, oldLogin };
}

/** The signed-in person of a change on the page /join: only in a hosted Madison, and only from that page. */
export async function joiningPerson(request: Request): Promise<SignedInPerson> {
  if (!cloudMode()) throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'Not found' });
  const person = await personOfRequest();
  if (!person) throw new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in first' });
  originOfChange(request, 'invite');
  if (!person.recent)
    throw new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'You logged in more than a day ago. Log in again.' });
  return person;
}

/**
 * The person joins the workspace of an invite that waits for them, or of the `link` that they opened. `replaceOwn`: their own,
 * empty workspace goes with it. The server finds that workspace itself, and the step that removes it looks again whether it is
 * empty, its brain too (members/unused-workspace.ts): what the page showed decides nothing.
 */
export async function joinInvite(
  person: SignedInPerson,
  { inviteId, link, replaceOwn }: { inviteId: string; link: boolean; replaceOwn: boolean },
): Promise<void> {
  // Joined elsewhere, nothing would lead them back to the delete that stopped halfway.
  if (await unfinishedDeleteOf(getDb(), person.id))
    throw new ApiError({
      code: ErrorCodes.INVALID_RESOURCE_STATE,
      status: 409,
      message: 'The delete of your workspace did not end. Reload this page to finish it first.',
    });
  const [own] = replaceOwn ? await workspacesOfPerson(getDb(), person.id) : [];
  const brainIsEmpty = async () => (await brainOf(own!.workspaceId)) === 'none';
  // The Zernio login of the workspace that goes: ended at Zernio once the join is stored.
  let endLogin = async () => true;
  const takeLogin = async (db: MadisonQueries) => {
    endLogin = await readLoginToEnd(db as unknown as MadisonDb, own!.workspaceId, process.env);
  };
  const replace: Replaced | null = own
    ? {
        workspaceId: own.workspaceId,
        remove: (tx, now) => removeUnusedWorkspace(tx, { workspaceId: own.workspaceId, userId: person.id, brainIsEmpty, takeLogin }, now),
      }
    : null;
  try {
    const { workspaceId } = await joinWithInvite(inviteId, person, { link, replace });
    await moveSessionsTo(person.id, workspaceId);
  } catch (error) {
    throw asMembersAnswer(error);
  }
  if (!(await endLogin().catch(() => false))) console.error('[join] Zernio did not confirm that the login of the replaced workspace ended');
}
