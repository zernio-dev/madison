/**
 * What a workspace costs us in infrastructure, from the platform's unit prices (read
 * 20 Dec 2026; prices change, so check them again now and then). Model tokens are not in it: the workspace pays them with
 * its own key. The cloud's outbound hook counts them (infra/worker/src/model-usage.ts), and staff can cap them (modelTokensPerDay).
 *
 * The free amounts of Workers Paid are left out on purpose: they are shared by all workspaces, so one workspace's share
 * of them is unknown. The figure is therefore a little high, which is the safe side for a cap.
 */

/** Dollars per unit. */
export const UNIT_PRICES = {
  /** Container memory, per GiB-second awake. */
  containerMemoryGibSecond: 0.0000025,
  /** Container CPU, per vCPU-second busy (only busy time is billed). */
  containerVcpuSecond: 0.00002,
  /** Container disk, per GB-second awake. */
  containerDiskGbSecond: 0.00000007,
  durableObjectRequest: 0.15 / 1_000_000,
  durableObjectGbSecond: 12.5 / 1_000_000,
  r2ClassA: 4.5 / 1_000_000,
  r2ClassB: 0.36 / 1_000_000,
  queueOperation: 0.4 / 1_000_000,
  workflowStep: 0.8 / 100_000,
  email: 0.35 / 1_000,
} as const;

/** The sandbox instance of the plan: the `basic` instance (1 GiB, ¼ vCPU, 4 GB disk). */
export const SANDBOX_INSTANCE = { memoryGib: 1, diskGb: 4, vcpu: 0.25 } as const;

/**
 * What a sandbox used in `sandboxSeconds`, with its CPU as if it was busy all the time. The container does not tell its CPU
 * time, and only busy CPU is billed: the figure is the most it can be, which is the safe side for a cap.
 */
export const sandboxUsage = (sandboxSeconds: number): ResourceUsage => ({
  sandboxSeconds,
  cpuSeconds: sandboxSeconds * SANDBOX_INSTANCE.vcpu,
});

/** The memory that a Durable Object is billed for while awake (128 MB). */
export const DURABLE_OBJECT_GB = 0.128;

/** What one workspace used. Every field is optional and counts as 0. */
export type ResourceUsage = {
  /** Seconds the sandbox was awake (memory and disk are billed for all of it). */
  sandboxSeconds?: number;
  /** vCPU-seconds of busy CPU in the sandbox (the container's `cpuTimeSec`). */
  cpuSeconds?: number;
  durableObjectRequests?: number;
  /** Seconds the Durable Object was awake. */
  durableObjectSeconds?: number;
  r2ClassA?: number;
  r2ClassB?: number;
  queueOperations?: number;
  workflowSteps?: number;
  emails?: number;
};

const positive = (value: number | undefined) => (value !== undefined && Number.isFinite(value) && value > 0 ? value : 0);

/** The dollars that `usage` costs. A negative or missing amount counts as 0. */
export function infraCostUsd(usage: ResourceUsage): number {
  const p = UNIT_PRICES;
  const sandboxSeconds = positive(usage.sandboxSeconds);
  return (
    sandboxSeconds * SANDBOX_INSTANCE.memoryGib * p.containerMemoryGibSecond +
    sandboxSeconds * SANDBOX_INSTANCE.diskGb * p.containerDiskGbSecond +
    positive(usage.cpuSeconds) * p.containerVcpuSecond +
    positive(usage.durableObjectRequests) * p.durableObjectRequest +
    positive(usage.durableObjectSeconds) * DURABLE_OBJECT_GB * p.durableObjectGbSecond +
    positive(usage.r2ClassA) * p.r2ClassA +
    positive(usage.r2ClassB) * p.r2ClassB +
    positive(usage.queueOperations) * p.queueOperation +
    positive(usage.workflowSteps) * p.workflowStep +
    positive(usage.emails) * p.email
  );
}
