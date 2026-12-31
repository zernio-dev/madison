import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { allowedEmailsOf, roleLoginUrl, safeMessage } from './cloud-adopt';

describe('roleLoginUrl', () => {
  it("names the role's login as the migrations login is, on the same server, database and settings", () => {
    const url = new URL(
      roleLoginUrl('postgresql://owner.branch1:secret@db.example.test:5432/app?sslmode=verify-full', 'madison_web', 'pw'),
    );
    expect(url.username).toBe('madison_web.branch1');
    expect(url.password).toBe('pw');
    expect(`${url.host}${url.pathname}${url.search}`).toBe('db.example.test:5432/app?sslmode=verify-full');
  });

  it('gives a bare role name when the migrations login has no dot, and encodes the password', () => {
    const url = new URL(roleLoginUrl('postgres://postgres:secret@localhost/app', 'madison_web', 'a/b@c'));
    expect(url.username).toBe('madison_web');
    expect(decodeURIComponent(url.password)).toBe('a/b@c');
  });
});

describe('allowedEmailsOf', () => {
  const of = (list?: string) => allowedEmailsOf({ ADOPT_ALLOWED_EMAILS: list });

  it('reads full addresses, in lower case', () => {
    expect(of(' Ana@Example.org, cy@acme.example\nben@example.org,')).toEqual(['ana@example.org', 'cy@acme.example', 'ben@example.org']);
  });

  it('refuses no list, and an entry that is not a full address, without its text', () => {
    expect(() => of()).toThrow('ADOPT_ALLOWED_EMAILS is not set');
    expect(() => of('ana@example.org, someone')).toThrow('1 entries of ADOPT_ALLOWED_EMAILS are not a full address');
    expect(() => of('ana@example.org, @acme.example, @example.org')).toThrow('2 entries of ADOPT_ALLOWED_EMAILS are not a full address');
  });
});

describe('safeMessage', () => {
  it("keeps a failed query's cause and constraint, never its parameters", () => {
    const cause = Object.assign(new Error('duplicate key value violates unique constraint "madison_auth_users_email_idx"'), {
      constraint: 'madison_auth_users_email_idx',
    });
    const error = Object.assign(new Error('Failed query: update ... \nparams: someone@example.com,2026'), {
      query: 'update ...',
      params: ['someone@example.com'],
      cause,
    });
    const message = safeMessage(error);
    expect(message).not.toContain('someone@example.com');
    expect(message).toBe(
      'duplicate key value violates unique constraint "madison_auth_users_email_idx" (constraint madison_auth_users_email_idx)',
    );
    expect(safeMessage(Object.assign(new Error('Failed query: x\nparams: a@b.c'), { params: ['a@b.c'] }))).toBe('a query failed');
  });

  it('keeps any other error message', () => {
    expect(safeMessage(new Error('the owner address is not an address'))).toBe('the owner address is not an address');
    expect(safeMessage('text')).toBe('an error that is not an Error');
  });
});

describe('the command', () => {
  it('starts as a person starts it, and does nothing for a word that it does not know', () => {
    const { status, stdout, stderr } = spawnSync(process.execPath, ['--import', 'tsx', 'src/cloud-adopt.ts', 'another-word'], {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      encoding: 'utf8',
    });
    expect(stderr).toContain('Usage: pnpm cloud-adopt adopt <setup id> <workspace id> <rows>, or verify <setup id>');
    expect(stdout).toBe('');
    expect(status).toBe(1);
  }, 30_000);
});
