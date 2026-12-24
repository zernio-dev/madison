import type { LimitAnswer, WorkspaceLimitRpc } from '@madison/core/limits/workspace-rpc';

export type { LimitAnswer };

/**
 * What the cloud runs ask before they start: the caps of a workspace (packages/core/limits). Its meters live
 * in the workspace's Durable Object, so the cloud entry passes a limiter that asks that object, whose
 * RPCs have the same form (`WorkspaceLimitRpc`, which the object implements).
 */
export interface WorkspaceLimiter extends WorkspaceLimitRpc {
  /**
   * Whether the workspace may start one more agent job now (the limits' `canStartJob`). Only a question: it counts
   * nothing, because a Workflow step may ask it again after a retry. The job's run is what the limits meter.
   */
  check(input: { workspaceId: string; action: 'job'; now: Date }): Promise<LimitAnswer>;
  /**
   * Before the sweeps of one message: counts the workspace's sweep run of the UTC hour `hour`, once. The cap is one
   * hourly run per workspace, and the hour has one or two messages per ad account. The Durable Object that answers must:
   *
   * - count the run in the window of `hour`, not of the hour it gets the call in (`WorkspaceLimits` built with
   *   `now: () => hour`), so a message that runs late takes nothing from the next hour;
   * - on a call for an hour that is not marked yet (the first, or one after a refusal), run the limits' `startSweep`, and
   *   mark the hour only when it is allowed;
   *   a refusal on the count (`sweepsPerHour`) answers with no `retryAt`, because the count of `hour` never goes down
   *   and a retry could never be allowed; a refusal for the workspace's status, or a workspace row that is gone, has none
   *   either;
   * - on a later call for a marked hour (another account, a retry, a second delivery), call neither `canSweep` nor
   *   `startSweep` (they would refuse on the count, or count again with a cap above 1): refuse with no `retryAt` when
   *   `WorkspaceLimits.status` is not `active`, and allow otherwise, counting nothing;
   * - read the workspace's status and caps from Postgres first, then read and mark the hour with no network wait between
   *   them (or under `blockConcurrencyWhile`): the object takes a second call while one waits on the network. So the
   *   counter store and the usage sinks of `startSweep` must not wait on the network either;
   * - keep the marks as long as the counter's hours (more than a day): a message older than a day is dropped anyway.
   */
  startSweep(input: { workspaceId: string; hour: Date }): Promise<LimitAnswer>;
}
