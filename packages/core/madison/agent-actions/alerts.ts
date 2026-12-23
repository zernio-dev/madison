import { z } from 'zod';
import { ApiError } from '../../api/errors';
import { ErrorCodes } from '../../api/error-codes';
import { getDb } from '@madison/core/db';
import { findFeedItem } from '../repositories/feed-items.repository';
import { madisonStreamFeedbackBodySchema } from '../schemas';
import { dismissStreamItems } from '../services/dismiss-stream-items';
import { requestReview } from '../services/request-review';
import { setStreamFeedback } from '../services/set-stream-feedback';
import { workspaceCustomerIds } from '../workspaces';
import { type AgentActionHandler, agentObjectId, parseAgentInput } from './contract';

/**
 * The actions staff have on an alert in the stream (`use-stream-actions.tsx`): agree or disagree with a note, clear it,
 * bring it back, or ask Madison to review it again. Each has the staff route's schema and service.
 */
const alertActionSchema = z.discriminatedUnion('action', [
  z.object({ alertId: agentObjectId('alertId'), action: z.literal('feedback'), ...madisonStreamFeedbackBodySchema.shape }).strict(),
  z.object({ alertId: agentObjectId('alertId'), action: z.enum(['clear', 'restore', 'review']) }).strict(),
]);

const alertNotFound = () => new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'No such alert', param: 'alertId' });

const iso = (date: Date | null) => date?.toISOString() ?? null;

export const editAlert: AgentActionHandler = async ({ caller, input }) => {
  const request = parseAgentInput(alertActionSchema, input);
  const { workspaceId, staffEmail } = caller;
  const itemId = request.alertId;
  const alert = await findFeedItem(getDb(), { workspaceId, itemId, customerId: workspaceCustomerIds(workspaceId) });
  // Briefs and weekly reviews are stream items too; this tool is for alerts only.
  if (!alert || alert.kind !== 'alert') throw alertNotFound();
  const target = `alert/${itemId}`;

  if (request.action === 'feedback') {
    const note = request.note || null;
    const item = await setStreamFeedback({ workspaceId, itemId, feedback: request.feedback, note, actor: staffEmail });
    if (!item) throw alertNotFound();
    return {
      result: { alertId: itemId, feedback: request.feedback, note },
      change: { target, before: { feedback: alert.feedback, note: alert.feedbackNote }, after: { feedback: request.feedback, note } },
    };
  }
  if (request.action === 'review') {
    const { jobId } = await requestReview({ workspaceId, itemId });
    return {
      result: {
        alertId: itemId,
        reviewJobId: jobId,
        note: 'Madison reviews the alert again in a background job; the alert is rewritten when it ends.',
      },
      change: { target, before: null, after: { reviewJobId: jobId } },
    };
  }
  const dismissed = request.action === 'clear';
  const changed = await dismissStreamItems({ workspaceId, ids: [itemId], dismissed, actor: staffEmail });
  if (!changed.includes(itemId)) throw alertNotFound();
  return {
    result: { alertId: itemId, cleared: dismissed },
    change: { target, before: { clearedAt: iso(alert.dismissedAt) }, after: { cleared: dismissed } },
  };
};

const deleteAlertSchema = z.object({ alertId: agentObjectId('alertId') }).strict();

/**
 * Deletes an alert as the staff UI does: the stream has no delete for good, only Clear, which takes the alert off the
 * stream (`dismissStreamItems`). edit_alert with action "restore" brings it back.
 */
export const deleteAlert: AgentActionHandler = async ({ caller, input }) => {
  const { alertId } = parseAgentInput(deleteAlertSchema, input);
  const { workspaceId, staffEmail } = caller;
  const alert = await findFeedItem(getDb(), { workspaceId, itemId: alertId, customerId: workspaceCustomerIds(workspaceId) });
  if (!alert || alert.kind !== 'alert') throw alertNotFound();
  const changed = await dismissStreamItems({ workspaceId, ids: [alertId], dismissed: true, actor: staffEmail });
  if (!changed.includes(alertId)) throw alertNotFound();
  return {
    result: { alertId, deleted: true, note: 'The alert is cleared from the stream; edit_alert with action "restore" brings it back.' },
    change: { target: `alert/${alertId}`, before: { clearedAt: iso(alert.dismissedAt) }, after: { cleared: true } },
  };
};
