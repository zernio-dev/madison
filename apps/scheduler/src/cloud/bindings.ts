import { consumeSweeps, type CloudSweepDeps, type MessageOutcome } from './consume';
import type { QueueMessage, SweepMessage, SweepQueue } from './queue';

// The platform's side of the cloud scheduler, kept thin: each type here is the part of a platform binding that the code
// uses, so the Worker passes its bindings as they are. The Worker (cron, queue consumer, Workflow class) and its
// deploy config are the deploy step.

/** The producer side of a Queue binding. */
export interface QueueBinding {
  sendBatch(messages: Iterable<{ body: unknown; contentType?: 'json' }>): Promise<unknown>;
}

/** A Queue binding as the dispatcher's queue. The messages go as JSON, which every consumer reads. */
export function bindingSweepQueue(binding: QueueBinding): SweepQueue {
  return {
    async sendBatch(messages: readonly SweepMessage[]) {
      await binding.sendBatch(messages.map((body) => ({ body, contentType: 'json' as const })));
    },
  };
}

/** The batch a Worker's `queue()` handler gets. */
export interface MessageBatch {
  readonly queue: string;
  readonly messages: readonly QueueMessage[];
}

/** The Worker's `queue()` handler: every message of the batch is acked or retried one by one. */
export function consumeMessageBatch(
  batch: MessageBatch,
  deps: CloudSweepDeps,
  options?: { concurrency?: number },
): Promise<MessageOutcome[]> {
  return consumeSweeps(batch.messages, deps, options);
}
