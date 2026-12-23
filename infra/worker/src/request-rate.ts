// How many requests one run may send to its addresses (outbound.ts). Each request can read the workspace's key or its caps in Postgres,
// which all workspaces and the app share, so a loop in one sandbox must not fill it. Counted on the run, in the object's memory, before
// anything else of the request is done.

/** A run may send this many at once, */
export const RUN_BURST = 200;
/** and gets this many more each second. A turn makes a few model and tool calls a second at most. */
export const RUN_PER_SECOND = 5;

export type Allowance = { left: number; at: number };

export const fullAllowance = (now: number): Allowance => ({ left: RUN_BURST, at: now });

/** Takes one request of the allowance; false when none is left now. */
export function takeRequest(allowance: Allowance, now: number): boolean {
  const passed = Math.max(0, now - allowance.at);
  allowance.left = Math.min(RUN_BURST, allowance.left + (passed / 1000) * RUN_PER_SECOND);
  allowance.at = Math.max(allowance.at, now);
  if (allowance.left < 1) return false;
  allowance.left -= 1;
  return true;
}
