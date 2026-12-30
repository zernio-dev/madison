import { getTableColumns, getTableName, type Column } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import {
  madisonAgentApprovals,
  madisonAgentJobs,
  madisonAppKeys,
  madisonAudit,
  madisonCampaignNotes,
  madisonCampaignScorecards,
  madisonChatEvents,
  madisonChatReports,
  madisonChatRoutines,
  madisonChatSessions,
  madisonEvents,
  madisonFeedItems,
  madisonFindingReviews,
  madisonFindings,
  madisonInvites,
  madisonKeywordAuditItems,
  madisonKeywordAudits,
  madisonMcpServers,
  madisonMembers,
  madisonOwnRules,
  madisonProposalInputs,
  madisonProposals,
  madisonRuleFollows,
  madisonRuleSuggestionDenials,
  madisonRulesSetup,
  madisonSearchIntents,
  madisonSecrets,
  madisonState,
  madisonSweeps,
  madisonUsage,
  madisonWorkspaceLimits,
  madisonWorkspaceSettings,
} from '../../db';

/**
 * Every table that holds rows of one workspace, in the order a delete removes them: a table that points at another comes
 * before it (chat reports before chat sessions, keyword audit items before keyword audits). `madison_workspaces` itself is
 * not here: it is the workspace, and a delete empties it last and keeps it as a tombstone (delete.ts).
 *
 * Written out by hand, not read from the schema, so that a new table is a decision: `madison/__tests__/workspace-exit.test.ts`
 * fails when a table with a `workspace_id` column is missing here.
 */
export const WORKSPACE_TABLES: readonly PgTable[] = [
  madisonChatReports,
  madisonChatEvents,
  madisonChatSessions,
  madisonChatRoutines,
  madisonKeywordAuditItems,
  madisonKeywordAudits,
  madisonFindingReviews,
  madisonAgentApprovals,
  madisonAgentJobs,
  madisonFindings,
  madisonEvents,
  madisonFeedItems,
  madisonCampaignNotes,
  madisonCampaignScorecards,
  madisonProposalInputs,
  madisonProposals,
  madisonSearchIntents,
  madisonOwnRules,
  madisonRuleFollows,
  madisonRuleSuggestionDenials,
  madisonRulesSetup,
  madisonSweeps,
  madisonState,
  madisonAppKeys,
  madisonMcpServers,
  madisonSecrets,
  madisonUsage,
  madisonWorkspaceLimits,
  madisonWorkspaceSettings,
  madisonAudit,
  madisonInvites,
  madisonMembers,
];

/**
 * The column of `table` that names its workspace: `workspace_id` in SQL. Most tables call it `workspaceId`
 * (schema-helpers.ts › workspaceColumn); better-auth's members and invites call it `organizationId`. Null when the table has none.
 */
export function workspaceColumnOf(table: PgTable): Column | null {
  const found = Object.entries(getTableColumns(table)).find(([key, column]) => key === 'workspaceId' || column.name === 'workspace_id');
  return found?.[1] ?? null;
}

/** The same for a table of the list, which always has one. */
export function workspaceColumn(table: PgTable): Column {
  const column = workspaceColumnOf(table);
  if (!column) throw new Error(`${getTableName(table)} has no workspace_id`);
  return column;
}

/**
 * What an export leaves out, by table: values that are secrets. A sealed key opens nothing without the master key, but it is
 * still a key, and a zip on someone's laptop is no place for it; the last 4 characters stay. An invite's id is the SHA-256
 * of its link's token (members/members.ts): it opens no invite, but an id of before that rule was the token itself. And what is
 * staff's own: why and when they flagged the workspace; their audit rows are left out whole (STAFF_AUDIT).
 */
export const EXPORT_REDACTED: Readonly<Record<string, readonly string[]>> = {
  madison_secrets: ['sealed'],
  madison_app_keys: ['keyHash'],
  madison_invites: ['id'],
  madison_workspace_limits: ['flaggedAt', 'flagReason'],
};

/**
 * The audit rows of what staff, the CPU guard and the kill switch did to the workspace, with staff's reason and id: an SQL `like`.
 * They are staff's record of abuse. An export leaves them out, and a delete keeps them.
 */
export const STAFF_AUDIT = 'limits.%';
