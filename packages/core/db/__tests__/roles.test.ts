import { describe, expect, it } from 'vitest';
import { MADISON_ROLES, type RoleCheckRow, roleProblems, rolesFor, roleStatements, tenantStatements } from '../roles';

const byName = (name: string) => MADISON_ROLES.find((role) => role.name === name)!;

describe('madison_tenant, for a hosted Madison with many workspaces', () => {
  it('is made only when missing, with no login, given to the app roles and taken from staff', () => {
    expect(tenantStatements(MADISON_ROLES)).toEqual([
      "DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'madison_tenant') THEN CREATE ROLE madison_tenant NOLOGIN; END IF; END $$",
      'GRANT madison_tenant TO madison_web, madison_scheduler',
      'REVOKE madison_tenant FROM madison_staff',
      "DO $$ BEGIN IF to_regprocedure('public.madison_memberships_of(text)') IS NOT NULL THEN GRANT EXECUTE ON FUNCTION public.madison_memberships_of(text), public.madison_invite_by_token(text) TO madison_tenant; END IF; END $$",
      // The invites that wait for a person: the web app's login alone.
      "DO $$ BEGIN IF to_regprocedure('public.madison_service_stopped()') IS NOT NULL THEN GRANT EXECUTE ON FUNCTION public.madison_service_stopped() TO madison_tenant; END IF; END $$",
      "DO $$ BEGIN IF to_regprocedure('public.madison_invites_of_person(text)') IS NOT NULL THEN GRANT EXECUTE ON FUNCTION public.madison_invites_of_person(text) TO madison_web; END IF; END $$",
    ]);
  });

  it('never gives madison_tenant to madison_staff', () => {
    for (const roles of [MADISON_ROLES, [byName('madison_staff')], rolesFor(true)])
      for (const statement of tenantStatements(roles)) expect(statement).not.toMatch(/^GRANT .*madison_staff/);
  });
});

describe('Madison roles', () => {
  it('are one per caller, each with its own password variable', () => {
    expect(MADISON_ROLES.map((role) => role.name)).toEqual(['madison_web', 'madison_scheduler', 'madison_staff']);
    expect(new Set(MADISON_ROLES.map((role) => role.passwordEnv)).size).toBe(MADISON_ROLES.length);
    expect(byName('madison_staff').passwordEnv).toBe('MADISON_STAFF_PASSWORD');
  });

  it('makes madison_staff in cloud mode only, so a self-hosted run needs no new password', () => {
    expect(rolesFor(false).map((role) => role.name)).toEqual(['madison_web', 'madison_scheduler']);
    expect(rolesFor(true).map((role) => role.name)).toEqual(['madison_web', 'madison_scheduler', 'madison_staff']);
  });

  it('creates a role only when it is missing, so a second run does not fail', () => {
    const [create] = roleStatements(byName('madison_web'), "'secret'");
    expect(create).toContain("IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'madison_web')");
    expect(create).not.toContain('secret');
  });

  it('sets the password in its own statement, as the quoted literal it is given', () => {
    const statements = roleStatements(byName('madison_scheduler'), "'it''s'");
    expect(statements.filter((statement) => statement.includes('PASSWORD'))).toEqual([
      "ALTER ROLE madison_scheduler WITH LOGIN PASSWORD 'it''s'",
    ]);
  });

  it('gives every role data rights, the app timeouts, and no DDL or other power', () => {
    for (const role of MADISON_ROLES) {
      expect(role.memberOf).toEqual(['pg_read_all_data', 'pg_write_all_data']);
      expect(role.settings).toEqual({ statement_timeout: '60s', lock_timeout: '10s', idle_in_transaction_session_timeout: '60s' });
      expect(roleStatements(role, "'x'").join('\n')).not.toMatch(
        /\b(CREATEDB|CREATEROLE|SUPERUSER|BYPASSRLS|REPLICATION|madison_tenant)\b/,
      );
    }
  });
});

describe('the check after the work', () => {
  const ok = (name: string, tenant: boolean): RoleCheckRow => ({
    name,
    super: false,
    createrole: false,
    createdb: false,
    bypassrls: false,
    replication: false,
    tenant,
    powerful_member: false,
    owner: false,
  });
  const cloudRows = [ok('madison_web', true), ok('madison_scheduler', true), ok('madison_staff', false)];

  it('passes the roles as roles.ts makes them, in both modes', () => {
    expect(roleProblems(rolesFor(true), cloudRows, true)).toEqual([]);
    expect(roleProblems(rolesFor(false), [ok('madison_web', false), ok('madison_scheduler', false)], false)).toEqual([]);
  });

  it('refuses staff in madison_tenant, and a held role out of it, in cloud mode', () => {
    const rows = [ok('madison_web', true), ok('madison_scheduler', false), ok('madison_staff', true)];
    expect(roleProblems(rolesFor(true), rows, true)).toEqual([
      'madison_scheduler is not a member of madison_tenant',
      'madison_staff is a member of madison_tenant',
    ]);
  });

  it('refuses a role that owns the tables', () => {
    const rows = [{ ...ok('madison_web', true), owner: true }, ok('madison_scheduler', true), ok('madison_staff', false)];
    expect(roleProblems(rolesFor(true), rows, true)).toEqual(['madison_web owns the tables']);
  });

  it("refuses a role that can SET ROLE to a powerful role or to the tables' owner", () => {
    const rows = [ok('madison_web', true), ok('madison_scheduler', true), { ...ok('madison_staff', false), powerful_member: true }];
    expect(roleProblems(rolesFor(true), rows, true)).toEqual([
      "madison_staff is a member of a role with such a power, or of the tables' owner",
    ]);
  });

  it('refuses a superuser, CREATEROLE, CREATEDB, BYPASSRLS or replication on any role, and a missing role', () => {
    const rows = [
      { ...ok('madison_web', true), super: true },
      { ...ok('madison_staff', false), createrole: true, bypassrls: true, createdb: true, replication: true },
    ];
    expect(roleProblems(rolesFor(true), rows, true)).toEqual([
      'madison_web has superuser',
      'madison_scheduler is missing',
      'madison_staff has createrole, createdb, bypassrls, replication',
    ]);
  });
});
