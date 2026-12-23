import { integer, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';
import { requiredTimestamps, workspaceColumn, workspaceRowSecurity } from '../schema-helpers';

/** `making`: a run makes the rules now. `ready`: the ad account has Madison's rules. `failed`: the last try failed, and `nextTryAt` says when the scheduler tries again. */
export type RulesSetupState = 'making' | 'ready' | 'failed';

/**
 * Madison's own rules on an ad account that a person chose, on a self-hosted install (madison/setup/setup-rules.ts): whether they
 * are made, and the lock of the run that makes them. One row per ad account of a workspace. The web app writes it when a person
 * chooses the ad account, and the scheduler when it tries again. Both take the row with `lockedUntil` first, so only one run at a
 * time makes the rules of an ad account.
 */
export const madisonRulesSetup = pgTable(
  'madison_rules_setup',
  {
    customerId: text().notNull(),
    platform: text().notNull(),
    state: text().$type<RulesSetupState>().notNull(),
    /** The failed tries since the last one that worked: the next wait grows with them. On a `ready` row: of the rules that were left out (madison/setup/left-out-rules.ts). */
    failures: integer().notNull().default(0),
    /** When the scheduler may try again, on a `failed` row, or on a `ready` one with rules that were left out; else null. */
    nextTryAt: timestamp({ withTimezone: true }),
    /** A run holds the row until then. A run that stopped with its process lets it go at this time. */
    lockedUntil: timestamp({ withTimezone: true }),
    /**
     * The rules that the last run made: 0 when the ad account had Madison's rules already. -1 (`MAKING_RULES`): a try began to make
     * rules, so a set may be part made. Only the cloud reads it, on a `making` or `failed` row. Null there:
     * a row of a version before the mark, whose try may have made some.
     */
    made: integer(),
    /** Why the last try failed, for a person. */
    problem: text(),
    ...requiredTimestamps(),
    ...workspaceColumn(),
  },
  (table) => [workspaceRowSecurity(), primaryKey({ columns: [table.workspaceId, table.customerId] })],
);

export type MadisonRulesSetupRow = typeof madisonRulesSetup.$inferSelect;
