import { getDb, withWorkspace } from '../../db/client';
import { isWorkspaceDeleted } from '../../db/workspace-deleted';
import { acceptInviteById, type MembersDb, MembersError, type Person, type Replaced } from './members';

/**
 * For the sign-in of a hosted Madison: the person who arrived with an invite link joins its workspace (`acceptInviteById`,
 * by the invite's id, the hash of the link's token). Call it before the sign-in makes a new workspace for a person with
 * none: a person who belongs to a workspace cannot join another. Throws `MembersError` with the reason when the link does
 * not let this person in. `link`: they showed the link. `replace` is their own workspace, when they agreed that it goes (never at the
 * sign-in itself).
 */
export function joinWithInvite(
  inviteId: string,
  person: Person,
  { link, replace = null }: { link: boolean; replace?: Replaced | null },
): Promise<{ workspaceId: string }> {
  // Its transaction holds the lock that a delete of the invite's workspace waits for (`waitForOpenWork`).
  return acceptInviteById(getDb(), { inviteId, person, replace, link }, (workspaceId, run) =>
    withWorkspace(workspaceId, (db) => run(db as unknown as MembersDb)),
  ).catch((error: unknown) => {
    // To an invited person, the link of a workspace that is being deleted is one that is no good.
    throw isWorkspaceDeleted(error) ? new MembersError('not-found') : error;
  });
}
