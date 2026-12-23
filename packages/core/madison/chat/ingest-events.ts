import { getDb } from '@madison/core/db';
import { logger } from '@madison/core/logger';
import { reportEventSchema } from '../chart-spec';
import { upsertChatReport } from '../repositories/chat-reports.repository';
import { findChatSessionForCallback, storeChatEvents } from '../repositories/chat.repository';
import type { MadisonChatSessionRow } from '../../db/schema/madison-chat-sessions';
import type { MadisonDb } from '../types';
import type { AgentEvent } from './contract';
import { projectSessionState } from './project-session-state';

/** Null when the app has no such session, which tells madison-agentd to drop that session's backlog. */
export async function ingestAgentEvents({
  sessionId,
  events,
}: {
  sessionId: string;
  events: AgentEvent[];
}): Promise<{ ackSeq: number } | null> {
  const db = getDb();
  const session = await findChatSessionForCallback(db, { sessionId });
  if (!session) return null;
  // Before the events are acked, so a report that fails to store is resent with its batch.
  await storeReports(db, { session, events });
  const unseen = events.filter((event) => event.seq > session.lastSeq);
  const ackSeq = await storeChatEvents(db, { session, events, state: projectSessionState(unseen) });
  return ackSeq === null ? null : { ackSeq };
}

/** Every `session.report` of the batch, resends included: the upsert keeps the highest revision, so a replay is harmless. */
async function storeReports(db: MadisonDb, { session, events }: { session: MadisonChatSessionRow; events: AgentEvent[] }): Promise<void> {
  for (const event of events) {
    if (event.type !== 'session.report') continue;
    const parsed = reportEventSchema.safeParse(event.payload);
    if (!parsed.success) {
      logger.warn('[madison/chat] session.report not stored, payload does not match reportSchema', {
        sessionId: session.id,
        seq: event.seq,
        issues: parsed.error.issues.slice(0, 5).map((issue) => issue.message),
      });
      continue;
    }
    await upsertChatReport(db, {
      workspaceId: session.workspaceId,
      sessionId: session.id,
      createdByEmail: session.userEmail,
      report: parsed.data,
    });
  }
}
