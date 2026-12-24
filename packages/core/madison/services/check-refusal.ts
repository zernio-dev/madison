/**
 * `details.reason` of an answer to a check by hand that started none, for the page to show what a person can do. No import: the browser
 * loads this file.
 * - `ran-enough`: nothing failed, it ran often enough for now. `runs`: one of that kind runs already.
 * - `no-account`: there is no ad account to check. `off`: each one is switched off in the settings. `no-key`: the review needs the key of a model. `again`: another try can help.
 */
const CHECK_REFUSALS = ['ran-enough', 'runs', 'no-account', 'off', 'no-key', 'again'] as const;
export type CheckRefusal = (typeof CHECK_REFUSALS)[number];

/** Undefined: another refusal, or no refusal. */
export function checkRefusalOf(details: unknown): CheckRefusal | undefined {
  const { reason } = (details ?? {}) as { reason?: unknown };
  return CHECK_REFUSALS.find((known) => known === reason);
}
