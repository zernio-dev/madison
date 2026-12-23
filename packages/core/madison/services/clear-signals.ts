import { getDb } from '@madison/core/db';
import { setFindingsCleared } from '../repositories/findings.repository';
import { workspaceCustomerIds } from '../workspaces';

/** Returns the ids that changed; the rest (of no account Madison watches, resolved, already in that state) are ignored. */
export async function clearSignals({
  workspaceId,
  ids,
  cleared,
  actor,
  now = new Date(),
}: {
  /** The caller's workspace: only its findings change. */
  workspaceId: string;
  ids: string[];
  cleared: boolean;
  actor: string;
  now?: Date;
}): Promise<string[]> {
  return setFindingsCleared(getDb(), { workspaceId, ids, customerId: workspaceCustomerIds(workspaceId), cleared, actor, now });
}
