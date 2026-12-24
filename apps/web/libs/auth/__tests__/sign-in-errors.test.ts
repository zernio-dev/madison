import { describe, expect, it } from 'vitest';

import {
  asksSupport,
  cloudSignInErrorMessage,
  codeOfRefusal,
  EMAIL_NOT_VERIFIED,
  LOGIN_KEPT,
  LOGIN_NO_ADS,
  LOGIN_REFUSED,
  NOT_STAFF,
  signInErrorMessage,
} from '../sign-in-errors';

describe('signInErrorMessage', () => {
  it('says nothing without an error', () => {
    expect(signInErrorMessage(undefined)).toBeNull();
    expect(signInErrorMessage('')).toBeNull();
  });

  it('names the staff refusal, the unverified email and the missing email', () => {
    expect(signInErrorMessage(NOT_STAFF)).toMatch(/not on this Madison’s list/);
    expect(signInErrorMessage(EMAIL_NOT_VERIFIED)).toMatch(/not verified in Zernio/);
    expect(signInErrorMessage('email_not_found')).toMatch(/email/);
    expect(signInErrorMessage('invalid_scope')).toMatch(/email scope/);
  });

  it('says what to choose at Zernio, after a login that brought too little', () => {
    expect(signInErrorMessage(LOGIN_KEPT)).toMatch(/on Zernio’s page set “Ads” and “Accounts and profiles” to “Read and write”\.$/);
    expect(signInErrorMessage(LOGIN_NO_ADS)).toMatch(/on Zernio’s page leave “Ads” and “Accounts and profiles” on\.$/);
  });

  it('falls back to a generic line for an unknown code, without echoing it', () => {
    expect(signInErrorMessage('<script>')).toBe('The login was not finished. Try again.');
  });

  it('gives the fallback, never an object or a function, for a code that is a name of Object', () => {
    for (const code of ['__proto__', 'constructor', 'toString', 'hasOwnProperty'])
      expect(signInErrorMessage(code)).toBe('The login was not finished. Try again.');
  });
});

describe('cloudSignInErrorMessage', () => {
  it("names Google for account_not_linked only on a hosted Madison's page", () => {
    expect(cloudSignInErrorMessage('account_not_linked')).toBe(
      'This email belongs to another Google account in Madison. Log in with that account.',
    );
    expect(signInErrorMessage('account_not_linked')).toBe('The login was not finished. Try again.');
  });

  it('tells a person whose login broke on the way back to open an invite link again, on a hosted Madison only', () => {
    // The others are better-auth's own codes when it cannot read the state of the login, or finds none.
    for (const code of ['sign_in_broke', 'internal_server_error', 'state_mismatch']) {
      expect(cloudSignInErrorMessage(code)).toContain('If you have an invite link, open it again first.');
      expect(signInErrorMessage(code)).toBe('Madison could not finish the login. Try again in a minute.');
    }
  });

  it('does not send a person to try again, or to an admin, when Zernio did not take the request of Madison', () => {
    for (const code of ['invalid_request', 'invalid_scope', 'unauthorized_client', 'some_new_code', null]) {
      expect(codeOfRefusal(code)).toBe(LOGIN_REFUSED);
    }
    for (const code of ['server_error', 'temporarily_unavailable']) expect(codeOfRefusal(code)).toBe('zernio_not_finished');
    expect(cloudSignInErrorMessage(LOGIN_REFUSED, { zernio: true })).toBe('Madison could not finish the login. Contact support.');
    expect(asksSupport(LOGIN_REFUSED)).toBe(true);
    expect(signInErrorMessage(LOGIN_REFUSED)).toBe(
      'Madison could not finish the login. docker compose logs web in Madison’s folder has the reason.',
    );
  });

  it('gives its own generic line, not Zernio’s, for a code with none', () => {
    expect(cloudSignInErrorMessage('some_new_code')).toBe('The login was not finished. Try again.');
    expect(cloudSignInErrorMessage('constructor')).toBe('The login was not finished. Try again.');
    expect(cloudSignInErrorMessage(null)).toBeNull();
  });
});
