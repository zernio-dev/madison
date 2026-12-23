import { getDb } from '@madison/core/db';
import { setFeedItemsDismissed } from '../repositories/feed-items.repository';
import { workspaceCustomerIds } from '../workspaces';

/** Returns the ids that are of an account Madison watches; the rest are ignored. */
export async function dismissStreamItems({
  workspaceId,
  ids,
  dismissed,
  actor,
  now = new Date(),
}: {
  /** The caller's workspace: only its items change. */
  workspaceId: string;
  ids: string[];
  dismissed: boolean;
  actor: string;
  now?: Date;
}): Promise<string[]> {
  return setFeedItemsDismissed(getDb(), { workspaceId, ids, customerId: workspaceCustomerIds(workspaceId), dismissed, actor, now });
}
