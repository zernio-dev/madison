import { describe, expect, it } from 'vitest';

import { cloudSignInErrorMessage, EMAIL_NOT_VERIFIED, NOT_STAFF, signInErrorMessage } from '../sign-in-errors';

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

  it('falls back to a generic line for an unknown code, without echoing it', () => {
    expect(signInErrorMessage('<script>')).toBe('The login with Zernio failed. Try again.');
  });

  it('gives the fallback, never an object or a function, for a code that is a name of Object', () => {
    for (const code of ['__proto__', 'constructor', 'toString', 'hasOwnProperty'])
      expect(signInErrorMessage(code)).toBe('The login with Zernio failed. Try again.');
  });
});

describe('cloudSignInErrorMessage', () => {
  it("names Google for account_not_linked only on a hosted Madison's page", () => {
    expect(cloudSignInErrorMessage('account_not_linked')).toBe(
      'This email belongs to another Google account in Madison. Log in with that account.',
    );
    expect(signInErrorMessage('account_not_linked')).toBe('The login with Zernio failed. Try again.');
  });

  it('tells a person whose login broke on the way back to open an invite link again, on a hosted Madison only', () => {
    // The others are better-auth's own codes when it cannot read the state of the login, or finds none.
    for (const code of ['sign_in_broke', 'internal_server_error', 'state_mismatch']) {
      expect(cloudSignInErrorMessage(code)).toContain('If you have an invite link, open it again first.');
      expect(signInErrorMessage(code)).toBe('Login failed. Try again in a minute.');
    }
  });

  it('gives its own generic line, not Zernio’s, for a code with none', () => {
    expect(cloudSignInErrorMessage('some_new_code')).toBe('Login failed. Try again.');
    expect(cloudSignInErrorMessage('constructor')).toBe('Login failed. Try again.');
    expect(cloudSignInErrorMessage(null)).toBeNull();
  });
});
