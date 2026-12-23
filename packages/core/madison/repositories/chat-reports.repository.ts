import { and, eq, isNull, lt, sql } from 'drizzle-orm';
import { storable } from '@madison/chat-tools';
import { newDatabaseId } from '../../api/database-id';
import { madisonChatReports, type MadisonChatReportRow } from '../../db/schema/madison-chat-reports';
import { madisonChatSessions } from '../../db/schema/madison-chat-sessions';
import type { ReportEvent } from '../chart-spec';
import type { MadisonDb } from '../types';

type ReportBody = Pick<ReportEvent, 'title' | 'summary' | 'blocks'>;

/**
 * Keeps the highest revision: an older or replayed `session.report` changes nothing, and an id already held by another
 * conversation is never taken over.
 */
export async function upsertChatReport(
  db: MadisonDb,
  {
    workspaceId,
    sessionId,
    createdByEmail,
    report,
  }: { workspaceId: string; sessionId: string; createdByEmail: string; report: ReportEvent },
): Promise<void> {
  const content = { title: report.title, summary: report.summary ?? null, blocks: report.blocks, revision: report.revision };
  await db
    .insert(madisonChatReports)
    .values({ id: report.reportId, workspaceId, sessionId, createdByEmail, ...content })
    .onConflictDoUpdate({
      target: madisonChatReports.id,
      set: { ...content, updatedAt: sql`now()` },
      setWhere: and(
        eq(madisonChatReports.workspaceId, workspaceId),
        lt(madisonChatReports.revision, report.revision),
        eq(madisonChatReports.sessionId, sessionId),
      ),
    });
}

/**
 * Publishes a report of a cloud chat, whose events are not in this database: the row gives the revision. With `reportId`, the next
 * revision of a report of that same chat. Null when there is no such report in the chat, or no such chat (or a deleted one).
 */
export async function publishChatReport(
  db: MadisonDb,
  { workspaceId, sessionId, reportId, content }: { workspaceId: string; sessionId: string; reportId?: string; content: ReportBody },
): Promise<{ reportId: string; revision: number } | null> {
  const [chat] = await db
    .select({ userEmail: madisonChatSessions.userEmail })
    .from(madisonChatSessions)
    .where(
      and(eq(madisonChatSessions.workspaceId, workspaceId), eq(madisonChatSessions.id, sessionId), isNull(madisonChatSessions.deletedAt)),
    )
    .limit(1);
  if (!chat) return null;
  const values = storable({ title: content.title, summary: content.summary ?? null, blocks: content.blocks });
  const published = { reportId: madisonChatReports.id, revision: madisonChatReports.revision };
  const [row] = reportId
    ? await db
        .update(madisonChatReports)
        .set({ ...values, revision: sql`${madisonChatReports.revision} + 1`, updatedAt: sql`now()` })
        .where(
          and(
            eq(madisonChatReports.workspaceId, workspaceId),
            eq(madisonChatReports.sessionId, sessionId),
            eq(madisonChatReports.id, reportId),
          ),
        )
        .returning(published)
    : await db
        .insert(madisonChatReports)
        .values({ id: newDatabaseId(), workspaceId, sessionId, createdByEmail: chat.userEmail, ...values })
        .returning(published);
  return row ?? null;
}

/** Null when there is no such report or staff deleted the conversation it was written in. */
export async function findChatReport(
  db: MadisonDb,
  { workspaceId, reportId }: { workspaceId: string; reportId: string },
): Promise<MadisonChatReportRow | null> {
  const [row] = await db
    .select({ report: madisonChatReports })
    .from(madisonChatReports)
    .innerJoin(
      madisonChatSessions,
      and(eq(madisonChatSessions.workspaceId, madisonChatReports.workspaceId), eq(madisonChatSessions.id, madisonChatReports.sessionId)),
    )
    .where(and(eq(madisonChatReports.workspaceId, workspaceId), eq(madisonChatReports.id, reportId), isNull(madisonChatSessions.deletedAt)))
    .limit(1);
  return row?.report ?? null;
}
