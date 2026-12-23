import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { getDb } from '@madison/core/db';
import { findFeedItem } from '../repositories/feed-items.repository';
import type { ReviewFeedback } from '../types';
import { workspaceCustomerIds } from '../workspaces';

export interface AlertFacts {
  title: string;
  cleared: boolean;
  feedback: ReviewFeedback | null;
}

/** One alert of the workspace by its id; 404 for any other item of the stream. */
export async function readAlertFacts({ workspaceId, alertId }: { workspaceId: string; alertId: string }): Promise<AlertFacts> {
  const item = await findFeedItem(getDb(), { workspaceId, itemId: alertId, customerId: workspaceCustomerIds(workspaceId) });
  if (!item || item.kind !== 'alert')
    throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'No such alert', param: 'id' });
  return { title: item.title, cleared: item.dismissedAt !== null, feedback: item.feedback };
}
