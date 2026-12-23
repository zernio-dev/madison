import { ApiError } from '../../api/errors';
import { getDb } from '@madison/core/db';
import { errorForLog } from '@madison/errors';
import { logger } from '@madison/core/logger';
import { isUnattendedRun } from '../chat/routine-message';
import { findChatSessionForCallback, findLastChatEvent } from '../repositories/chat.repository';
import { deleteAlert, editAlert } from './alerts';
import { deleteChat, launchChat } from './chats';
import type { AgentActionCaller, AgentActionHandler, AgentActionOutcome, AgentActionRequest, AgentActionTool } from './contract';
import { readRecords } from './records';
import { createRoutine, deleteRoutine, editRoutine, listRoutines } from './routines';

const HANDLERS: Record<AgentActionTool, AgentActionHandler> = {
  list_routines: listRoutines,
  read_records: readRecords,
  create_routine: createRoutine,
  edit_routine: editRoutine,
  edit_alert: editAlert,
  launch_chat: launchChat,
  delete_routine: deleteRoutine,
  delete_chat: deleteChat,
  delete_alert: deleteAlert,
};

export interface AgentActionChat {
  workspaceId: string;
  /** The chat's owner. */
  userEmail: string;
  /** Whose words the turn follows, as the web app recorded it: who sent the message, or answered a card in words after it. Null before a message is stored. */
  senderEmail: string | null;
  /** That message is a scheduled run's, with nobody watching. */
  unattended: boolean;
  /** False while the message the turn answers (`messageSeq`), or the answer after it (`wordsSeq`), has not reached the web app yet. */
  synced: boolean;
}

/**
 * The chat an agent action names, read from Madison's own database, never from the caller: its workspace, its owner,
 * and the message the turn answers (the one at `messageSeq`, else the latest stored). The agent acts for its sender or, when
 * the turn went on from a card that was answered in words (`wordsSeq`), for who answered it: any staff member may write in any
 * chat. An answer that names nobody gives an empty sender, for whom nothing is done. Null for a chat the database does not have, or one staff
 * deleted. The route then checks that person against the staff rule.
 */
export async function findAgentActionChat({
  sessionId,
  messageSeq,
  wordsSeq,
}: {
  sessionId: string;
  messageSeq?: number | null;
  wordsSeq?: number | null;
}): Promise<AgentActionChat | null> {
  const db = getDb();
  const chat = await findChatSessionForCallback(db, { sessionId });
  if (!chat || chat.deletedAt) return null;
  const seq = messageSeq ?? undefined;
  const message = (await findLastChatEvent(db, { workspaceId: chat.workspaceId, sessionId, type: 'user.message', seq }))?.payload;
  // Not the message itself: the answer on a card, which came after it.
  const answerSeq = wordsSeq && wordsSeq !== messageSeq ? wordsSeq : null;
  const answer = answerSeq
    ? (await findLastChatEvent(db, { workspaceId: chat.workspaceId, sessionId, type: 'request.resolved', seq: answerSeq }))?.payload
    : undefined;
  const sender = answer ? (answer.resolvedBy ?? '') : message?.userEmail;
  return {
    workspaceId: chat.workspaceId,
    userEmail: chat.userEmail,
    senderEmail: typeof sender === 'string' && (answer || sender.length > 0) ? sender : null,
    unattended: typeof message?.text === 'string' && isUnattendedRun(message.text),
    synced: (seq === undefined || message !== undefined) && (answerSeq === null || answer !== undefined),
  };
}

/** The audit line of a call refused before or by its handler: what was asked, by whom, in which chat, and why not. */
export function logAgentActionRefused(fields: {
  tool: string | null;
  sessionId: string | null;
  staffEmail?: string | null;
  ownerEmail?: string | null;
  status: number;
  reason: string;
}): void {
  logger.warn('[madison/agent-actions] refused', fields);
}

/** Why a call failed, with no value of it: a check of the app quotes what the person typed. */
const hiddenReason = (error: unknown): string => (error instanceof ApiError && error.status < 500 ? error.code : errorForLog(error));

/**
 * Runs one tool call for the staff member and writes its audit line: which tool, which chat, which staff member (and
 * the chat's owner), and for a write the target with its fields before and after. A refused or failed call is logged
 * too, with why. With `hideValues` (the cloud, whose logs hold the work of many companies) the line has ids and the names of
 * the changed fields only: no text, no name and no email.
 */
export async function runAgentAction({
  caller,
  request,
  hideValues = false,
}: {
  caller: AgentActionCaller;
  request: Pick<AgentActionRequest, 'tool' | 'input'>;
  hideValues?: boolean;
}): Promise<unknown> {
  const audit = {
    tool: request.tool,
    sessionId: caller.sessionId,
    workspaceId: caller.workspaceId,
    ...(hideValues
      ? {}
      : {
          staffEmail: caller.staffEmail,
          ownerEmail: caller.ownerEmail,
          ...(caller.approvedBy ? { approvedBy: caller.approvedBy } : {}),
        }),
  };
  let outcome: AgentActionOutcome;
  try {
    outcome = await HANDLERS[request.tool]({ caller, input: request.input });
  } catch (error) {
    const status = error instanceof ApiError ? error.status : 500;
    logAgentActionRefused({
      ...audit,
      status,
      reason: hideValues ? hiddenReason(error) : error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
  logger.info('[madison/agent-actions] done', {
    ...audit,
    ...(outcome.change && hideValues ? { target: outcome.change.target, fields: Object.keys(Object(outcome.change.after)) } : {}),
    ...(outcome.change && !hideValues ? { target: outcome.change.target, before: outcome.change.before, after: outcome.change.after } : {}),
  });
  return outcome.result;
}
