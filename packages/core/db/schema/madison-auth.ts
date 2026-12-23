import { sql } from 'drizzle-orm';
import { boolean, index, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { requiredTimestamps } from '../schema-helpers';

/**
 * better-auth's tables for Log in with Zernio in the web app (`apps/web/libs/auth/madison-auth.ts`). better-auth owns the
 * rows and looks a column up by its key here, so the keys are better-auth's field names (1.7.30). They have no
 * `workspace_id`, unlike every other Madison table: a person signs in before any workspace is known, and one person is
 * one row whatever workspaces they use.
 */
export const madisonAuthUsers = pgTable(
  'madison_auth_users',
  {
    id: text().primaryKey(),
    name: text().notNull(),
    /** Lower case. */
    email: text().notNull(),
    /**
     * better-auth's mark. Self-hosted: Zernio's `email_verified` claim at the person's last sign-in, which the staff check reads on every
     * request. In the cloud: set by a sign-in with Google, and kept by one with Zernio for the same address.
     */
    emailVerified: boolean().notNull().default(false),
    image: text(),
    ...requiredTimestamps(),
  },
  (table) => [uniqueIndex('madison_auth_users_email_idx').on(table.email)],
);

/** One row per signed-in browser. Deleting the row signs that browser out at its next request. */
export const madisonAuthSessions = pgTable(
  'madison_auth_sessions',
  {
    id: text().primaryKey(),
    /** The session cookie holds this value with a signature made with BETTER_AUTH_SECRET, so the value alone is no login. */
    token: text().notNull(),
    userId: text()
      .notNull()
      .references(() => madisonAuthUsers.id, { onDelete: 'cascade' }),
    /** 15 days after the sign-in, never moved. */
    expiresAt: timestamp().notNull(),
    ipAddress: text(),
    userAgent: text(),
    /** better-auth's organization plugin: the workspace this browser works in (madison_workspaces.id); null on a self-hosted install. */
    activeOrganizationId: text(),
    ...requiredTimestamps(),
  },
  (table) => [uniqueIndex('madison_auth_sessions_token_idx').on(table.token), index('madison_auth_sessions_user_idx').on(table.userId)],
);

/** The Zernio account behind a user. The OAuth tokens are encrypted with BETTER_AUTH_SECRET. */
export const madisonAuthAccounts = pgTable(
  'madison_auth_accounts',
  {
    id: text().primaryKey(),
    /** Zernio's user id (the `sub` claim). */
    accountId: text().notNull(),
    providerId: text().notNull(),
    userId: text()
      .notNull()
      .references(() => madisonAuthUsers.id, { onDelete: 'cascade' }),
    accessToken: text(),
    refreshToken: text(),
    idToken: text(),
    accessTokenExpiresAt: timestamp(),
    refreshTokenExpiresAt: timestamp(),
    scope: text(),
    /** better-auth's field for password sign-in, which Madison does not have: always null. */
    password: text(),
    ...requiredTimestamps(),
  },
  (table) => [
    index('madison_auth_accounts_user_idx').on(table.userId),
    // A hosted Madison's sign-in (cloud-auth.ts): one Google account per user, and a Google account on one user only, so two
    // sign-ins at once with two Google accounts at one address cannot both join one user. better-auth writes the account
    // after its hook, in no transaction: only the database can refuse the second. Google only: a self-hosted install has none.
    uniqueIndex('madison_auth_accounts_google_user_idx')
      .on(table.userId)
      .where(sql`${table.providerId} = 'google'`),
    uniqueIndex('madison_auth_accounts_google_account_idx')
      .on(table.accountId)
      .where(sql`${table.providerId} = 'google'`),
    // The same for "Log in with Zernio": one Zernio account per user, and a Zernio account on one user only.
    uniqueIndex('madison_auth_accounts_zernio_user_idx')
      .on(table.userId)
      .where(sql`${table.providerId} = 'zernio'`),
    uniqueIndex('madison_auth_accounts_zernio_account_idx')
      .on(table.accountId)
      .where(sql`${table.providerId} = 'zernio'`),
  ],
);

/** The state of a sign-in that is under way: one row from the button to the callback. */
export const madisonAuthVerifications = pgTable(
  'madison_auth_verifications',
  {
    id: text().primaryKey(),
    identifier: text().notNull(),
    value: text().notNull(),
    expiresAt: timestamp().notNull(),
    ...requiredTimestamps(),
  },
  (table) => [index('madison_auth_verifications_identifier_idx').on(table.identifier)],
);
