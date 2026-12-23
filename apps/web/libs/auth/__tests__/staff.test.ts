import { describe, expect, it } from 'vitest';

import { onAllowList } from '@madison/core/madison/allowed-emails';

import { isAllowedEmail, LOCAL_OWNER_ID, ownerOnly, staffVerdict } from '../staff';

const allowed = onAllowList(['@acme.example.com', '@example.org']);

describe('the staff rule', () => {
  it.each(['ana@acme.example.com', 'Ana@Acme.Example.com', 'old@example.org'])('lets in verified staff %s', (email) => {
    expect(staffVerdict({ email, emailVerified: true }, allowed)).toBe('staff');
  });

  it.each([false, null, undefined])('refuses a staff address Zernio has not verified (emailVerified %s)', (emailVerified) => {
    expect(staffVerdict({ email: 'ana@acme.example.com', emailVerified }, allowed)).toBe('email_not_verified');
  });

  it.each(['pat@gmail.com', 'p@partner.example', 'x@acme.example.com.evil.io'])('refuses verified non-staff %s', (email) => {
    expect(staffVerdict({ email, emailVerified: true }, allowed)).toBe('not_staff');
  });

  it.each([{ email: null, emailVerified: true }, { email: '', emailVerified: true }, { emailVerified: true }, {}, null, undefined])(
    'refuses a user without an email (%o)',
    (user) => {
      expect(staffVerdict(user, allowed)).toBe('not_staff');
    },
  );
});

describe('the allow list', () => {
  it('lets nobody in when it is empty, and only the fixed owner in local mode', () => {
    for (const email of ['ana@acme.example.com', 'pat@example.com', '', ' ', null, undefined]) {
      expect(onAllowList([])(email)).toBe(false);
      expect(ownerOnly(email)).toBe(email === LOCAL_OWNER_ID);
    }
  });

  it('takes whole addresses and whole domains', () => {
    const allowed = onAllowList(['pat@example.com', '@acme.com']);
    for (const email of ['pat@example.com', ' Pat@Example.com', 'sam@acme.com', 'SAM@ACME.COM']) expect(allowed(email)).toBe(true);
    for (const email of [
      'sam@example.com',
      'xpat@example.com',
      'sam@mail.acme.com',
      'sam@notacme.com',
      'sam@acme.com.evil.io',
      '@acme.com@evil.io',
      'acme.com',
      '',
      null,
    ]) {
      expect(allowed(email)).toBe(false);
    }
  });

  it('is the one owner in local mode, not the company’s list', () => {
    const env = { MADISON_AUTH: 'local' };
    expect(isAllowedEmail(' Local-Owner ', env)).toBe(true);
    expect(isAllowedEmail('ana@acme.example.com', env)).toBe(false);
    // An owner email of an older install is not read.
    expect(isAllowedEmail('pat@example.com', { ...env, MADISON_OWNER_EMAIL: 'pat@example.com' })).toBe(false);
    expect(isAllowedEmail('', env)).toBe(false);
    expect(staffVerdict({ email: LOCAL_OWNER_ID, emailVerified: true }, ownerOnly)).toBe('staff');
    expect(staffVerdict({ email: LOCAL_OWNER_ID, emailVerified: false }, ownerOnly)).toBe('email_not_verified');
  });

  it('is the company’s list without local mode, also when an owner is set', () => {
    expect(isAllowedEmail('ana@acme.example.com', {})).toBe(true);
    expect(isAllowedEmail('pat@example.com', { MADISON_OWNER_EMAIL: 'pat@example.com' })).toBe(false);
  });
});
