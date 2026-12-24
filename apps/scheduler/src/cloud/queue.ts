import { z } from 'zod';
import { SWEEP_KINDS_IN_ORDER, type SweepKind } from './sweep-kinds';

// The queue between the hourly cron and the sweeps of a hosted Madison with many workspaces (MADISON_MODE=cloud).
// The cloud entry gives these interfaces the platform's queue (bindings.ts); the tests give them fakes.

/**
 * One message: sweeps of one ad account of one workspace that are due in one hour. The hourly one has a message of its own. `hour` is the start of the UTC hour the cron
 * fired in, and `kinds` the sweeps due in it, in the workspace's own time zone, in the order they run.
 */
export interface SweepMessage {
  v: 1;
  workspaceId: string;
  customerId: string;
  hour: string;
  kinds: SweepKind[];
  /** Only a sweep that started from then on counts as the one of this message. Absent: one of the hour does. */
  after?: string;
}

const workspaceId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
const customerId = z.string().min(1).max(64);

/** The check of a message's body on receipt: a body that does not pass is dropped, never retried. */
export const sweepMessageSchema = z.strictObject({
  v: z.literal(1),
  workspaceId,
  customerId,
  hour: z.iso.datetime().refine((hour) => new Date(hour).getTime() % 3_600_000 === 0, { error: 'must be the start of an hour' }),
  kinds: z
    .array(z.enum(SWEEP_KINDS_IN_ORDER))
    .min(1)
    .refine((kinds) => new Set(kinds).size === kinds.length, { error: 'names a kind twice' }),
  after: z.iso.datetime().optional(),
});

/**
 * The order to make Madison's alerts on one ad account now, after a person's press in the web app (core's setup/rules-queue.ts ›
 * RulesOrder). It counts as no check.
 */
export const rulesMessageSchema = z.strictObject({
  v: z.literal(1),
  make: z.literal('rules'),
  workspaceId,
  customerId,
  at: z.iso.datetime(),
  picked: z.boolean(),
  usualOn: z.string().min(1).max(64).nullable(),
  isNew: z.boolean(),
  check: z.boolean(),
});
export type RulesMessage = z.output<typeof rulesMessageSchema>;

/** A message, and how long the queue keeps it back before a consumer gets it. */
export interface PlannedMessage {
  message: SweepMessage;
  delaySeconds: number;
}

/** What sends messages: a queue's producer. */
export interface SweepQueue {
  /** At most `MAX_BATCH` messages per call. */
  sendBatch(messages: readonly PlannedMessage[]): Promise<void>;
}

/** The most messages one `sendBatch` takes (the platform's queues: 100 messages or 256 KB). A message here is under 300 bytes. */
export const MAX_BATCH = 100;

/** One delivery of a message to the consumer. */
export interface QueueMessage<Body = unknown> {
  readonly id: string;
  readonly body: Body;
  /** How many times the consumer has had it, this time included: 1 on the first delivery. */
  readonly attempts: number;
  /** When it was sent. */
  readonly timestamp?: Date;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}
