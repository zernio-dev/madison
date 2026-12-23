/**
 * "Open Monitoring" on a set-up page that cannot be read: it opens, with no redirect to the set-up page, until the browser closes. A cookie of the
 * session (no expiry), so the server page of Monitoring sees it. It opens the app
 * for this browser before the set-up is finished, its pages and its routes (setup-gate.ts). Each still checks who the person is and what they may do.
 */
export const SETUP_SKIP_COOKIE = 'madison-setup-skip';

/** Sets the cookie, on the client. */
export function skipSetupForNow(): void {
  document.cookie = `${SETUP_SKIP_COOKIE}=1; path=/; SameSite=Lax`;
}

/** Clears the cookie, on the client: at sign-out, and when the earlier data is deleted (the next sign-in is a new Madison). */
export function clearSetupSkip(): void {
  document.cookie = `${SETUP_SKIP_COOKIE}=; path=/; SameSite=Lax; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
}
