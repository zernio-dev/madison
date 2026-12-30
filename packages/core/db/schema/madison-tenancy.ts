import { newDatabaseId } from '../../api/database-id';
import { sql } from 'drizzle-orm';
import {
  char,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { madisonAuthUsers } from './madison-auth';
import { requiredTimestamps, workspaceColumn, workspaceRowSecurity } from '../schema-helpers';
import { WORKSPACE_ID_PATTERN } from '../workspace-setting';

// The tables of a hosted Madison with many workspaces (MADISON_MODE=cloud). A self-hosted install has them too, empty:
// its one workspace stays the `workspace.id` of its madison.yaml.
//
// `madison_workspaces`, `madison_members` and `madison_invites` are the tables of better-auth's organization plugin
// (organization, member, invitation), so their keys are better-auth's field names (1.7.30). `madison_workspaces` has no
// row-level security: a held login reads all of its rows, so it holds no workspace's settings (those are in
// `madison_workspace_settings`, which is held). `madison_members` and `madison_invites` are held like every workspace table:
// the two reads before a workspace is chosen (the workspaces of a person, the invite of a link) go through the narrow
// functions `madison_memberships_of` and `madison_invite_by_token` (migration 0020), which give only that person's rows and
// that one invite; and the invites that wait for a person, for the offer at the sign-in, through `madison_invites_of_person`
// (migration 0022). Whether staff stopped the whole service is one yes or no of `madison_service_stopped` (migration 0024), from
// audit rows of no workspace. Which workspaces have something for the daily purge: `madison_workspaces_with_due_deletes` (migration
// 0025), which gives ids only. `madison_workspace_settings`, `madison_usage` and `madison_audit` are ordinary workspace tables. A person has one role in a
// workspace: the role checks refuse better-auth's lists of roles (`admin,member`) and roles of its own.

export const MADISON_WORKSPACE_STATUSES = ['active', 'suspended', 'deleting'] as const;
export type MadisonWorkspaceStatus = (typeof MADISON_WORKSPACE_STATUSES)[number];
/** The plans: one free tier, with the caps of packages/core/limits. No billing, no price, no paid tier. */
export const MADISON_WORKSPACE_PLANS = ['free'] as const;
export type MadisonWorkspacePlan = (typeof MADISON_WORKSPACE_PLANS)[number];

/** What each role may do: madison/members/levels.ts. `member` is Chat, `approver` Chat and approve, `viewer` View. */
export const MADISON_MEMBER_ROLES = ['owner', 'admin', 'member', 'approver', 'viewer'] as const;
export type MadisonMemberRole = (typeof MADISON_MEMBER_ROLES)[number];

export const MADISON_INVITE_STATUSES = ['pending', 'accepted', 'rejected', 'canceled'] as const;
export type MadisonInviteStatus = (typeof MADISON_INVITE_STATUSES)[number];

const inList = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(', '));

/** One row per workspace: its `id` is the `workspace_id` of every row the workspace owns. */
export const madisonWorkspaces = pgTable(
  'madison_workspaces',
  {
    /**
     * The rule of `workspace.id` in madison.yaml (company-schema.ts): lower case letters, digits, `-` and `_`. Never changes.
     * better-auth's own ids (32 mixed-case characters) do not pass it, so Madison sets the id when it creates a workspace.
     */
    id: text().primaryKey(),
    name: text().notNull(),
    /** better-auth's unique handle; Madison uses the id. */
    slug: text().notNull(),
    logo: text(),
    /** better-auth's free text field; Madison does not use it. */
    metadata: text(),
    /** The plan: `free`, the one free tier with the caps of packages/core/limits. There is no billing. */
    plan: text().$type<MadisonWorkspacePlan>().notNull().default('free'),
    status: text().$type<MadisonWorkspaceStatus>().notNull().default('active'),
    /**
     * Zernio's id of the workspace that the Zernio login of this one is of (madison/zernio-login); null without a login. An id and
     * no more: it tells a person whose own login proves the same Zernio workspace that their team already uses Madison.
     */
    zernioWorkspaceId: text(),
    ...requiredTimestamps(),
  },
  (table) => [
    uniqueIndex('madison_workspaces_slug_idx').on(table.slug),
    index('madison_workspaces_zernio_workspace_idx').on(table.zernioWorkspaceId),
    check('madison_workspaces_id_check', sql`${table.id} ~ ${sql.raw(`'${WORKSPACE_ID_PATTERN.source}'`)}`),
    check('madison_workspaces_status_check', sql`${table.status} in (${inList(MADISON_WORKSPACE_STATUSES)})`),
    check('madison_workspaces_plan_check', sql`${table.plan} in (${inList(MADISON_WORKSPACE_PLANS)})`),
  ],
);

/** Who belongs to a workspace, with which role. One row per person and workspace. */
export const madisonMembers = pgTable(
  'madison_members',
  {
    id: text().primaryKey(),
    organizationId: text('workspace_id')
      .notNull()
      .references(() => madisonWorkspaces.id, { onDelete: 'cascade' }),
    userId: text()
      .notNull()
      .references(() => madisonAuthUsers.id, { onDelete: 'cascade' }),
    role: text().$type<MadisonMemberRole>().notNull(),
    ...requiredTimestamps(),
  },
  (table) => [
    uniqueIndex('madison_members_workspace_user_idx').on(table.organizationId, table.userId),
    index('madison_members_user_idx').on(table.userId),
    check('madison_members_role_check', sql`${table.role} in (${inList(MADISON_MEMBER_ROLES)})`),
    workspaceRowSecurity(),
  ],
);

/** An invite to a workspace, for one email address. Its id is the SHA-256 of the token of the invite link, never the token. */
export const madisonInvites = pgTable(
  'madison_invites',
  {
    id: text().primaryKey(),
    organizationId: text('workspace_id')
      .notNull()
      .references(() => madisonWorkspaces.id, { onDelete: 'cascade' }),
    /** Lower case. */
    email: text().notNull(),
    role: text().$type<MadisonMemberRole>(),
    status: text().$type<MadisonInviteStatus>().notNull(),
    expiresAt: timestamp().notNull(),
    inviterId: text()
      .notNull()
      .references(() => madisonAuthUsers.id, { onDelete: 'cascade' }),
    ...requiredTimestamps(),
  },
  (table) => [
    index('madison_invites_workspace_email_idx').on(table.organizationId, table.email),
    index('madison_invites_email_idx').on(table.email),
    check('madison_invites_role_check', sql`${table.role} in (${inList(MADISON_MEMBER_ROLES)})`),
    check('madison_invites_status_check', sql`${table.status} in (${inList(MADISON_INVITE_STATUSES)})`),
    workspaceRowSecurity(),
  ],
);

/**
 * The company settings of a workspace, in the shape of madison.yaml (company-schema.ts). One row per workspace, none until
 * set-up writes them. Not in `madison_workspaces`, whose rows every held login reads: here row-level security keeps them to
 * the workspace. A self-hosted install keeps its settings in madison.yaml and has no row here.
 */
export const madisonWorkspaceSettings = pgTable(
  'madison_workspace_settings',
  {
    settings: jsonb().$type<Record<string, unknown>>().notNull(),
    ...requiredTimestamps(),
    ...workspaceColumn(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId] }), workspaceRowSecurity()],
);

/** What the agent cost a workspace on one day (UTC), from the turns and jobs it reported. The meter of a daily cap. */
export const madisonUsage = pgTable(
  'madison_usage',
  {
    day: date().notNull(),
    costUsd: doublePrecision().notNull().default(0),
    turns: integer().notNull().default(0),
    jobs: integer().notNull().default(0),
    ...requiredTimestamps(),
    ...workspaceColumn(),
  },
  // `day` alone: the kill switch sums one day across all workspaces (limits/pg.ts › PgSpendLedger.totalUsdOn).
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.day] }),
    index('madison_usage_day_index').on(table.day),
    workspaceRowSecurity(),
  ],
);

/** Who did what to a workspace's settings, members, keys or data. Holds no secret and no message text. */
export const madisonAudit = pgTable(
  'madison_audit',
  {
    id: char({ length: 24 })
      .primaryKey()
      .$defaultFn(() => newDatabaseId()),
    /** For example `member.invited`, `key.changed`, `workspace.exported`. */
    action: text().notNull(),
    /** The person; null for Madison herself (a job, the scheduler). */
    actorUserId: text(),
    detail: jsonb().$type<Record<string, unknown>>(),
    ...requiredTimestamps(),
    ...workspaceColumn(),
  },
  (table) => [index('madison_audit_workspace_created_idx').on(table.workspaceId, table.createdAt), workspaceRowSecurity()],
);
