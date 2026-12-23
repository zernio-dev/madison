import { pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { madisonAuthUsers } from './madison-auth';
import { requiredTimestamps } from '../schema-helpers';

/**
 * The users of an older Madison whose data a hosted Madison took over (madison/cloud/adopt.ts): each may link a Google
 * sign-in to their existing user row once, when Google gives the same verified address (libs/auth/cloud-auth.ts). Any
 * other existing user stays without linking. Like the tables of workspaces and members, it is read at sign-in, before a
 * workspace is chosen, so it holds no workspace's data. Empty everywhere else.
 */
export const madisonAdoptedUsers = pgTable('madison_adopted_users', {
  userId: text()
    .primaryKey()
    .references(() => madisonAuthUsers.id, { onDelete: 'cascade' }),
  /** The user's address at the adoption, trimmed and in lower case: a later change of the user row does not move the mark. */
  email: text().notNull(),
  /** When the Google sign-in was linked. Set: the mark is used up. */
  linkedAt: timestamp(),
  ...requiredTimestamps(),
});
