import type { ReportBlock } from '../chart-spec';
import type { MadisonChatReportRow } from '../../db/schema/madison-chat-reports';
import type { MadisonChatEventRow } from '../../db/schema/madison-chat-events';
import type { MadisonChatRoutineRow } from '../../db/schema/madison-chat-routines';
import type { MadisonChatSessionRow } from '../../db/schema/madison-chat-sessions';
import type { ChatEvent, ChatReport, ChatRoutine, ChatSession } from './contract';
import { withCleanEvent } from './event-errors';
import { routineErrorText } from '../stored-errors';

/** `routineName` is the name of the routine `row.routineId` names, null when there is none. */
export function toChatSession({ row, routineName }: { row: MadisonChatSessionRow; routineName: string | null }): ChatSession {
  return {
    id: row.id,
    userEmail: row.userEmail,
    title: row.title,
    status: row.status,
    permissionMode: row.permissionMode,
    model: row.model,
    lastSeq: row.lastSeq,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    routineId: row.routineId,
    routineName,
  };
}

/** The browser gets no raw error of an older event. */
export function toChatEvent(row: MadisonChatEventRow): ChatEvent {
  const { seq, sessionId, ts, type } = row;
  return { seq, sessionId, ts: ts.toISOString(), type, payload: withCleanEvent(type, row.payload) };
}

const isoOrNull = (date: Date | null) => date?.toISOString() ?? null;

export function toChatRoutine(row: MadisonChatRoutineRow): ChatRoutine {
  return {
    id: row.id,
    name: row.name,
    prompt: row.prompt,
    userEmail: row.userEmail,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    kind: row.kind,
    scope: row.scope,
    schedule: row.schedule,
    thread: row.thread,
    threadSessionId: row.threadSessionId,
    enabled: row.enabled,
    nextRunAt: isoOrNull(row.nextRunAt),
    lastRunAt: isoOrNull(row.lastRunAt),
    lastSessionId: row.lastSessionId,
    lastError: row.lastError === null ? null : routineErrorText(row.lastError),
  };
}

/** The blocks were checked against `reportSchema` before they were written. */
export function toChatReport(row: MadisonChatReportRow): ChatReport {
  return {
    id: row.id,
    sessionId: row.sessionId,
    title: row.title,
    summary: row.summary,
    blocks: row.blocks as ReportBlock[],
    revision: row.revision,
    createdByEmail: row.createdByEmail,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
