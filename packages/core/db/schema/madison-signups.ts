import { pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { madisonAuthUsers } from './madison-auth';
import { madisonWorkspaces } from './madison-tenancy';
import { requiredTimestamps } from '../schema-helpers';

/**
 * Who signed up to a hosted Madison (MADISON_MODE=cloud), one row per Google account. The abuse filter of the cloud sign-in
 * (madison/cloud/sign-up.ts) reads it: one free workspace per Google account, and a cap of new workspaces per day, with a
 * waitlist after it. A self-hosted install has it too, empty.
 *
 * The row stays when its person or its workspace goes, so a deleted workspace gives a new one from the next day only. Like the
 * tables of workspaces and members, it is read before a workspace is chosen, so it holds no workspace's data.
 */
export const madisonSignups = pgTable('madison_signups', {
  /** Google's id of the account (the `sub` claim): it never changes, unlike the email. */
  googleSubject: text().primaryKey(),
  userId: text().references(() => madisonAuthUsers.id, { onDelete: 'set null' }),
  /** Lower case, as at the last sign-in. For the waitlist and for staff; never a key. */
  email: text().notNull(),
  /** The free workspace this account made; null while it waits. A deleted workspace stays as a tombstone (status `deleting`). */
  freeWorkspaceId: text().references(() => madisonWorkspaces.id, { onDelete: 'set null' }),
  /** When the free workspace was made. Null: on the waitlist. Set: this account had its free workspace, and gets another only when that one is gone, from the next day. */
  workspaceAt: timestamp(),
  ...requiredTimestamps(),
});
