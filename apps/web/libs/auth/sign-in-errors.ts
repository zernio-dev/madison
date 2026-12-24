import { ZERNIO_BOTH_WRITE, ZERNIO_KEEPS_ALL } from '@madison/core/madison/setup/cloud-keys-contract';

// Codes the sign-in can end with (`/?error=<code>`), and what the login page says for each.
export const NOT_STAFF = 'not_staff';
export const EMAIL_NOT_VERIFIED = 'email_not_verified';
/** No session, or one that has ended: not a failed sign-in, so the page says it plainly. */
export const SIGNED_OUT = 'signed_out';
// Local sign-in (`local-auth.ts`).
export const NOT_LOCAL = 'not_local';
export const OPEN_TO_NETWORK = 'open_to_network';
export const TOO_MANY_TRIES = 'too_many_tries';
export const WRONG_KEY = 'wrong_key';
/** Madison has a key already, and only that one logs in: a new key of the same account does not. One code for a key in the settings, one for a stored key. */
export const NOT_THE_KEY_IN_ENV = 'not_the_key_in_env';
export const NOT_THE_KEY_ON_FILE = 'not_the_key_on_file';
export const NO_KEY_ON_FILE = 'no_key_on_file';
/** The database is of an earlier Madison with another company folder (another workspace.id in madison.yaml). */
export const OTHER_COMPANY_FOLDER = 'other_company_folder';
export const KEY_NOT_CHECKED = 'key_not_checked';
/** The key on file, which Zernio does not take any more: a new key does not log in either, the owner's Zernio login does. */
export const KEY_ENDED = 'key_ended';
export const NOT_OWNER = 'not_owner';
export const LOCAL_SIGN_IN_FAILED = 'local_sign_in_failed';
// "Log in with Zernio" of a self-hosted Madison (`local-zernio-login.ts`).
export const NOT_OWNER_ACCOUNT = 'not_owner_account';
export const OTHER_LOCAL_ADDRESS = 'other_local_address';
export const NOT_A_FULL_KEY = 'not_a_full_key';
export const SETTINGS_KEY_NOT_OWNER = 'settings_key_not_owner';
export const OTHER_ZERNIO_WORKSPACE = 'other_zernio_workspace';
export const OWNER_NOT_KNOWN = 'owner_not_known';
export const STORED_KEY_REFUSED = 'stored_key_refused';
export const LOGIN_TIMED_OUT = 'login_timed_out';
export const LOGIN_KEPT = 'login_kept';
export const LOGIN_NO_ADS = 'login_no_ads';
export const LOGIN_NOT_STORED = 'login_not_stored';
export const ZERNIO_KEY_IN_SETTINGS = 'zernio_key_in_settings';
/** Zernio's own code when the person says no on its page. */
export const ZERNIO_CANCELLED = 'access_denied';
// Log in with Google of a hosted Madison (`cloud-auth.ts`).
export const SIGN_IN_FAILED = 'sign_in_failed';
/** Madison itself failed after Google or Zernio sent the person back (app/api/auth): an invite is not in the address any more. */
export const SIGN_IN_BROKE = 'sign_in_broke';
/** better-auth's own code: this browser has no open login for the address that Google or Zernio sent it to. */
export const STATE_MISMATCH = 'state_mismatch';
/** An address that is already another Google account's user (cloud-auth.ts), better-auth's own code for it. */
export const ACCOUNT_NOT_LINKED = 'account_not_linked';
export const GOOGLE_EMAIL_NOT_VERIFIED = 'google_email_not_verified';
/** The same of Zernio (`cloud-zernio.ts`), and a Zernio account whose address Madison did not get. */
export const ZERNIO_EMAIL_NOT_VERIFIED = 'zernio_email_not_verified';
export const ZERNIO_EMAIL_NOT_SHARED = 'zernio_email_not_shared';
/** The address is a user's already, who signs in with another Zernio account (`mayAddAccount`). */
export const OTHER_ZERNIO_ACCOUNT = 'other_zernio_account';
/** A Zernio login met the address of a user who is there already: one sign-in with Google joins them (`joinHeld`). */
export const ADDRESS_IN_USE = 'address_in_use';
/** The same page, opened again with Back while that sign-in was open: a person who finished it goes on to the app. */
export const JOIN_AGAIN = 'join_again';
/** For that sign-in: another Google account than the user's, and a join that is over. */
export const JOIN_OTHER_GOOGLE = 'join_other_google';
export const JOIN_ENDED = 'join_ended';
/** Where people sign in with Zernio alone: a Google account that has no user here, and one whose user has a Zernio login. */
export const GOOGLE_NOT_KNOWN = 'google_not_known';
export const GOOGLE_MOVED = 'google_moved';
export const DISPOSABLE_EMAIL = 'disposable_email';
/** No new workspace is free now (today's are taken, or sign-ups are closed): the login page opens `/waitlist`. */
export const WAITLISTED = 'waitlisted';
const WORKSPACE_USED = 'workspace_used';
/** The account's last workspace used up its limit of this month, or staff suspended it (madison/cloud/new-workspace.ts). */
const WORKSPACE_USED_MONTH = 'workspace_used_month';
const WORKSPACE_SUSPENDED = 'workspace_suspended';
/** A session whose workspace is gone, or that no longer counts the person as a member. */
export const NO_WORKSPACE = 'no_workspace';
export const TURNSTILE_FAILED = 'turnstile_failed';
/** Turnstile's script did not load, or gave no answer in time: an ad blocker, or a network that stops it. */
export const TURNSTILE_BLOCKED = 'turnstile_blocked';
/** An invite link (`/?invite=<token>`) that does not let this person in (members/join.ts). */
export const INVITE_NOT_VALID = 'invite_not_valid';
export const INVITE_OTHER_EMAIL = 'invite_other_email';

/** Google or Zernio had let the person in, and Madison's own part failed. */
export const SIGN_IN_OURS = 'sign_in_ours';
/** Google or Zernio had let the person in, and what failed after it is not known. The way back has lost the invite that the person can have. */
export const SIGN_IN_CUT = 'sign_in_cut';
/**
 * What the page says for a code that Zernio's login page sent back: only these two are a fault at Zernio that can be over in a minute. Each
 * other one, but a "no" of the person, means that Madison's own request was wrong.
 */
export const codeOfRefusal = (error: string | null | undefined): string =>
  error === 'server_error' || error === 'temporarily_unavailable' ? ZERNIO_NOT_FINISHED : LOGIN_REFUSED;
/** Zernio did not take Madison's own request: no second try and no other account changes that. */
export const LOGIN_REFUSED = 'login_refused';
/** The start of a login got a refusal, or no answer. */
export const SIGN_IN_NOT_STARTED = 'sign_in_not_started';
/** Zernio sent the person back with an error, or did not answer Madison's questions about them. */
export const ZERNIO_NOT_FINISHED = 'zernio_not_finished';

/** Also for better-auth's own codes when it cannot read the state of a sign-in on the way back, or finds none. */
const BROKE = 'Madison could not finish the login. Try again in a minute.';
const OPEN_INVITE = 'If you have an invite link, open it again first.';
const OURS = 'The login worked, but Madison could not finish it. This is on our side. Try again in a minute.';
const NOT_FINISHED = 'The login was not finished. Try again.';

/** A restart in Docker keeps the old settings, so the texts about .env name the command that reads them again. */
const READ_ENV = 'restart Madison (docker compose up -d in its folder)';

const MESSAGES: Record<string, string> = {
  [OTHER_ZERNIO_ACCOUNT]: 'This email is in use in Madison with another Zernio account. Log in with that account.',
  [SIGNED_OUT]: 'You are logged out. Log in to continue.',
  [NOT_STAFF]: 'This account is not on this Madison’s list. Log in with another account, or ask its admin.',
  [EMAIL_NOT_VERIFIED]: 'Your email is not verified in Zernio yet. Verify it in Zernio, then log in again.',
  // better-auth's code when Zernio's userinfo has no email: the token was granted without the `email` scope.
  email_not_found:
    'Zernio did not share this account’s email, so Madison cannot check if you may log in. Ask an admin to check Madison’s Zernio client.',
  // Zernio's authorize page: Madison's OAuth client is not registered for `accounts:read email`.
  invalid_scope: 'Madison’s Zernio client is not set up for email login yet. Ask an admin to add the email scope.',
  [NOT_LOCAL]: 'Local login works only on this computer. Open Madison at 127.0.0.1 or localhost.',
  [OPEN_TO_NETWORK]:
    'Other machines may reach Madison’s port, so local login is off. Start Madison with -H 127.0.0.1. The terminal it runs in names the address.',
  [TOO_MANY_TRIES]: 'Too many tries. Wait a minute and try again.',
  [WRONG_KEY]: 'This key was not accepted. Check it, or make a new one.',
  [KEY_ENDED]: 'Zernio no longer accepts this key. Go back and log in with Zernio. Then change the key in Settings.',
  [NOT_THE_KEY_IN_ENV]: `This key was not accepted: Madison uses the one in .env. If you do not have that key any more, put a new one in .env in its place, and ${READ_ENV}.`,
  [NOT_THE_KEY_ON_FILE]: 'This key was not accepted: Madison uses another one. Go back and log in with Zernio.',
  [NO_KEY_ON_FILE]: `Madison has no key on file to compare this with. Set ZERNIO_API_KEY in .env, and ${READ_ENV}.`,
  [OTHER_COMPANY_FOLDER]: `Madison’s data is of another company folder. Copy the company folder of the Madison that made it here, or set MADISON_COMPANY_DIR in .env to it. Then ${READ_ENV}.`,
  [KEY_NOT_CHECKED]: 'Madison cannot reach Zernio. Try again in a moment.',
  [NOT_OWNER]: 'Not the owner. Log in with the owner’s key.',
  [LOCAL_SIGN_IN_FAILED]:
    'Madison could not finish the login. Try again. If it fails again, docker compose logs web in Madison’s folder has the reason.',
  [NOT_OWNER_ACCOUNT]:
    'This Madison belongs to another Zernio account. Log in with that account. To change the owner, run scripts/new-owner in Madison’s folder.',
  [OTHER_LOCAL_ADDRESS]:
    'Zernio sends you back to the port that Madison runs on. Open Madison at http://127.0.0.1 with that port, and try again.',
  [NOT_A_FULL_KEY]: 'This key may not do everything. Use a key with read and write access to all of Zernio.',
  [SETTINGS_KEY_NOT_OWNER]: `The Zernio key in Madison’s settings is of another Zernio account than its owner. Put a key of the owner in .env, and ${READ_ENV}.`,
  [OTHER_ZERNIO_WORKSPACE]: 'This Madison works with another Zernio workspace. Choose that workspace in Zernio, and try again.',
  [OWNER_NOT_KNOWN]: `Madison has data, and cannot tell who owns it. Set ZERNIO_API_KEY in .env, and ${READ_ENV}.`,
  [STORED_KEY_REFUSED]: `Zernio no longer accepts this Madison’s API key. Log in with that key once more, then connect Zernio in Settings. If you do not have it any more, put a new one in .env as ZERNIO_API_KEY, and ${READ_ENV}.`,
  [LOGIN_TIMED_OUT]: 'This login was not finished in time. Try again.',
  [LOGIN_KEPT]: `Zernio gave read only access, so nothing changed. Try again, and on Zernio’s page ${ZERNIO_BOTH_WRITE}.`,
  [LOGIN_NO_ADS]: `Zernio gave no access to your ads, so nothing changed. Try again, and on Zernio’s page ${ZERNIO_KEEPS_ALL}.`,
  [LOGIN_NOT_STORED]: `Madison cannot store a login: set MADISON_SECRET_KEY in .env (64 characters, 0-9 and a-f), and ${READ_ENV}.`,
  [ZERNIO_KEY_IN_SETTINGS]: 'Madison uses the Zernio key in .env. Log in with that key.',
  [ZERNIO_CANCELLED]: 'You did not finish at Zernio. Nothing changed. Try again when you are ready.',
  [SIGN_IN_FAILED]: NOT_FINISHED,
  [SIGN_IN_NOT_STARTED]: 'Madison could not start the login. Reload this page, then log in again.',
  [ZERNIO_NOT_FINISHED]: 'Zernio did not finish the login. Try again in a minute.',
  [LOGIN_REFUSED]: 'Madison could not finish the login. docker compose logs web in Madison’s folder has the reason.',
  [SIGN_IN_BROKE]: BROKE,
  [SIGN_IN_OURS]: BROKE,
  [SIGN_IN_CUT]: BROKE,
  internal_server_error: BROKE,
  [STATE_MISMATCH]: BROKE,
  [GOOGLE_EMAIL_NOT_VERIFIED]: 'Google has not verified the email of this account. Verify it in Google, then log in again.',
  [DISPOSABLE_EMAIL]: 'Madison does not take disposable email addresses. Log in with your work or personal Google account.',
  [WAITLISTED]: 'Madison has no free workspace now. You are on the waitlist.',
  [WORKSPACE_USED]: 'This account has no new workspace today. Try again tomorrow, or ask the owner of a workspace to invite you.',
  [WORKSPACE_USED_MONTH]:
    'This account used up its free limit of this month. Log in again next month, or ask the owner of a workspace to invite you.',
  [WORKSPACE_SUSPENDED]:
    'The workspace of this account was suspended, so it gets no new one. The owner of a workspace can still invite you.',
  [NO_WORKSPACE]: 'You are not a member of this workspace any more. Log in again.',
  [TURNSTILE_FAILED]: 'The check that you are a person did not pass. Try again.',
  [TURNSTILE_BLOCKED]:
    'The check that you are a person does not load. An ad blocker or your network may stop it: allow challenges.cloudflare.com, then try again.',
  [INVITE_NOT_VALID]:
    'This invite link does not work: it was used or canceled, or it expired. If you joined with it already, log in again. If not, ask the owner of the workspace for a new one.',
  [INVITE_OTHER_EMAIL]: 'This invite is for another email address. Log in with the Google account of the address it was sent to.',
};

/** What a hosted Madison (Log in with Google) says differently, for codes that the other sign-ins can give too. */
const CLOUD_MESSAGES: Record<string, string> = {
  [LOGIN_REFUSED]: 'Madison could not finish the login. Contact support.',
  [SIGN_IN_BROKE]: `${BROKE} ${OPEN_INVITE}`,
  internal_server_error: `${BROKE} ${OPEN_INVITE}`,
  [SIGN_IN_OURS]: OURS,
  [SIGN_IN_CUT]: `Madison could not finish the login. Try again in a minute. ${OPEN_INVITE}`,
  // This browser has no start for the login: it took too long, a later press on the button replaced it, or it began in another browser.
  [STATE_MISMATCH]: `This login cannot be used any more, or it began in another browser. Log in again here. ${OPEN_INVITE}`,
  // better-auth: the address is a user's already, through another Google account. Account linking is off.
  account_not_linked: 'This email belongs to another Google account in Madison. Log in with that account.',
};

const OTHER_ACCOUNT =
  'This email is in use in Madison with another account. Log in with the account that you used before. If you cannot, contact support.';

const JOIN_WITH_GOOGLE =
  'This address already uses Madison. Log in with Google once to connect your Zernio login. If you did not use Google here before, log in with the Zernio account that you used then, or contact support.';

/** The words of a hosted Madison where people sign in with Zernio, alone or beside Google (`MADISON_SIGN_IN`). */
const CLOUD_ZERNIO_MESSAGES: Record<string, string> = {
  access_denied: 'You did not finish the login. Nothing changed. Log in to try again.',
  [ZERNIO_EMAIL_NOT_VERIFIED]: 'Your email is not verified at Zernio yet. Verify it at zernio.com, then log in with Zernio again.',
  [ZERNIO_EMAIL_NOT_SHARED]:
    'Zernio did not share your email, so Madison cannot tell who you are. Log in with Zernio again, and leave the email on.',
  [OTHER_ZERNIO_ACCOUNT]: OTHER_ACCOUNT,
  [ADDRESS_IN_USE]: JOIN_WITH_GOOGLE,
  [JOIN_AGAIN]: JOIN_WITH_GOOGLE,
  [JOIN_OTHER_GOOGLE]:
    'That is another Google account than the one that uses Madison with this address. Nothing changed. Log in with the right one, or contact support.',
  [JOIN_ENDED]: 'That took more than 10 minutes, so nothing changed. Log in with Zernio again.',
  [GOOGLE_NOT_KNOWN]: 'This Google account does not use Madison yet. Nothing changed. Log in with Zernio.',
  [GOOGLE_MOVED]: 'This account uses Zernio now. Log in with Zernio.',
  [ACCOUNT_NOT_LINKED]: OTHER_ACCOUNT,
  [DISPOSABLE_EMAIL]: 'Madison does not take disposable email addresses. Log in with your work or personal address.',
  [INVITE_OTHER_EMAIL]: 'This invite is for another email address. Log in with the account of the address it was sent to.',
};

/** The codes after which one sign-in with Google joins the Zernio login of this browser: the page shows that button alone. */
export const asksGoogleOnce = (code: string | null | undefined): boolean =>
  code === ADDRESS_IN_USE || code === JOIN_AGAIN || code === JOIN_OTHER_GOOGLE;

/** The codes whose text sends the person to support: the page shows the way there beside it. */
const SUPPORT_CODES = new Set([
  LOGIN_REFUSED,
  OTHER_ZERNIO_ACCOUNT,
  ACCOUNT_NOT_LINKED,
  ADDRESS_IN_USE,
  JOIN_AGAIN,
  JOIN_OTHER_GOOGLE,
  GOOGLE_NOT_KNOWN,
]);
export const asksSupport = (code: string | null | undefined): boolean => Boolean(code && SUPPORT_CODES.has(code));

/** The code of an account that may not have its next free workspace now. */
export const noNewWorkspaceCode = (why: 'tomorrow' | 'next-month' | 'suspended' | 'still-there'): string =>
  why === 'next-month' ? WORKSPACE_USED_MONTH : why === 'suspended' ? WORKSPACE_SUSPENDED : WORKSPACE_USED;

/** Fixed codes of better-auth that have no text of their own here: the page says that the login failed, and the log says which one it was. */
const LIBRARY_CODES: ReadonlySet<string> = new Set([
  'state_not_found',
  'state_mismatch',
  'state_security_mismatch',
  'state_invalid',
  'no_code',
  'invalid_code',
  'issuer_missing',
  'issuer_mismatch',
  'oauth_provider_not_found',
  'unable_to_get_user_info',
  'unable_to_link_account',
]);
/** A code for the log: one that Madison or its login library knows, and `other` for any other text of the address. */
export const loggedCode = (code: string): string =>
  LIBRARY_CODES.has(code) || [MESSAGES, CLOUD_MESSAGES, CLOUD_ZERNIO_MESSAGES].some((texts) => Object.hasOwn(texts, code)) ? code : 'other';

/**
 * The text of a code on a hosted Madison's sign-in page: its own words first, and its own text for a code with none. `zernio`:
 * people sign in with Zernio there. `invited`: the page still has the invite, so nobody has to open its link again.
 */
export function cloudSignInErrorMessage(
  code: string | null | undefined,
  { zernio = false, invited = false }: { zernio?: boolean; invited?: boolean } = {},
): string | null {
  if (zernio && code && Object.hasOwn(CLOUD_ZERNIO_MESSAGES, code)) return CLOUD_ZERNIO_MESSAGES[code]!;
  if (code && Object.hasOwn(CLOUD_MESSAGES, code))
    return invited ? CLOUD_MESSAGES[code]!.replace(` ${OPEN_INVITE}`, '') : CLOUD_MESSAGES[code]!;
  return signInErrorMessage(code);
}

/** The text of a code, or `fallback` for a code with none . */
export function signInErrorMessage(code: string | null | undefined, fallback: string = NOT_FINISHED): string | null {
  if (!code) return null;
  // Own keys only: `/?error=__proto__` must not give an object to the page.
  return Object.hasOwn(MESSAGES, code) ? MESSAGES[code]! : fallback;
}
