import { type EmailRule, onAllowList } from '@madison/core/madison/allowed-emails';
import { companyConfig } from '@madison/core/madison/company-config';

import { isLocalAuth } from './config';
import { LOCAL_OWNER_ID } from './local-owner';

export type { EmailRule } from '@madison/core/madison/allowed-emails';
export { LOCAL_OWNER_ID } from './local-owner';

/** Local sign-in's allow list: the one owner. */
export const ownerOnly: EmailRule = (email) => email?.trim().toLowerCase() === LOCAL_OWNER_ID;

/** Who may use Log in with Zernio: the company's `allowedEmails`. A company without the list lets nobody in. */
export function zernioSignInRule(): EmailRule {
  return onAllowList(companyConfig().allowedEmails ?? []);
}

/** The allow list of this install, for code that has an email and no session. */
export function isAllowedEmail(email: string | null | undefined, env: Record<string, string | undefined> = process.env): boolean {
  return isLocalAuth(env) ? ownerOnly(email) : zernioSignInRule()(email);
}

/** The part of a better-auth user the staff rule reads. `emailVerified` is Zernio's `email_verified` userinfo claim. */
export type StaffCandidate = { email?: string | null; emailVerified?: boolean | null };

export type StaffVerdict = 'staff' | 'email_not_verified' | 'not_staff';

/**
 * The staff rule: an email with Zernio's `email_verified` claim, on the allow list. Unless the claim is `true` it is refused,
 * also on an allowed domain. A missing email is not staff. `allowed` is the allow list of the install.
 */
export function staffVerdict(user: StaffCandidate | null | undefined, allowed: EmailRule): StaffVerdict {
  if (!allowed(user?.email)) return 'not_staff';
  if (user?.emailVerified !== true) return 'email_not_verified';
  return 'staff';
}
