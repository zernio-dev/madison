/**
 * The limiter RPCs of the Workspace Durable Object (infra/worker/src/index.ts, `WorkspaceObject`), which the scheduler's
 * Worker calls before a sweep and before an agent job (apps/scheduler/src/cloud/limits.ts holds the full contract). Both
 * sides use this one type, so a change of a call's form on either side fails the type check. The calls are properties,
 * not methods: TypeScript checks a method's input both ways, so an object that asked for more input would still pass.
 */
export interface WorkspaceLimitRpc {
  /** Counts the workspace's sweep run of the UTC hour `hour`, once per hour. */
  startSweep: (input: { workspaceId: string; hour: Date }) => Promise<LimitAnswer>;
  /** Whether the workspace may start one more agent job now: only a question, it counts nothing. */
  check: (input: { workspaceId: string; action: 'job'; now: Date }) => Promise<LimitAnswer>;
}

/**
 * Allowed, or refused with the reason. A refusal with `retryAt` waits in its queue until then; one without it (a
 * suspended workspace, say) drops the work. The limits' refusal with `queue: true` but no time (the kill switch) must come
 * here with a time the adapter picks, such as an hour later, or the work is dropped.
 */
export type LimitAnswer = { allowed: true } | { allowed: false; reason: string; retryAt?: Date };
