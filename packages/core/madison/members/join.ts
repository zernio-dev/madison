import { getDb, withWorkspace } from '../../db/client';
import { isWorkspaceDeleted } from '../../db/workspace-deleted';
import { acceptInviteById, checkInvite, type MembersDb, MembersError, type Person, type Replaced } from './members';

/** For the sign-in of a hosted Madison with an invite link: throws `MembersError` with the reason when it does not let this person in. */
export const checkInviteOfLink = (inviteId: string, person: Person): Promise<void> => checkInvite(getDb(), { inviteId, person });

/**
 * For the page /join of a hosted Madison: the person who said yes joins the workspace of the invite (`acceptInviteById`, by the invite's
 * id, the hash of the link's token). Throws `MembersError` with the reason when the invite does not let this person in: a person who
 * belongs to a workspace cannot join another. `link`: they showed the link. `replace` is their own, empty workspace, which goes.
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
