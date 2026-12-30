import type { StaffCaller } from '@/libs/auth';
import { mayDo } from '@/libs/auth/member-level';
import { ownsWorkspace } from '@/libs/auth/workspace-owner';

/**
 * The person of a request that writes a rule, for the services of `@madison/core/madison/user-rules`: they read the role only for a
 * write that can change ads, so a pause never waits for it. A role that cannot be read throws, and nothing is written.
 */
export const rulesCaller = (staff: StaffCaller) => ({
  ...staff,
  isOwner: () => ownsWorkspace(staff),
  mayApprove: () => mayDo(staff, 'approve'),
});
