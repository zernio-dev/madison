import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migrateDatabase } from '@madison/core/db/migrate';
import { storeZernioKey } from '@madison/core/madison/secrets/zernio-key';
import { withPgDb } from './shared/pg-db';

/** A Postgres server this test may create a database on. CI has one (the job scheduler of ci.yml); elsewhere the test is skipped without it. */
const SERVER_URL = process.env.MADISON_TEST_DATABASE_URL;
const ROOT = fileURLToPath(new URL('../../..', import.meta.url).href);
const SCHEDULER = fileURLToPath(new URL('..', import.meta.url).href);

/** The command itself, as a person types it, against a fake Zernio with no rules: a sync that writes would create them all. */
describe.skipIf(!SERVER_URL && !process.env.CI)('the sync-rules command', () => {
  const name = `madison_test_${randomUUID().replaceAll('-', '')}`;
  const databaseUrl = () => Object.assign(new URL(SERVER_URL!), { pathname: `/${name}` }).href;
  const query = async ({ url, statement }: { url: string; statement: string }) => {
    const client = new Client({ connectionString: url });
    await client.connect();
    try {
      return (await client.query(statement)).rows;
    } finally {
      await client.end();
    }
  };
  const ownRules = () => query({ url: databaseUrl(), statement: 'select rule_checks from madison_own_rules' });

  const calls: string[] = [];
  const keys = new Set<string | undefined>();
  let zernio: Server;
  let sequence = 0;
  let hourlyWindows = true;
  const run = ({ command, cwd = ROOT, env = {} }: { command: string; cwd?: string; env?: Record<string, string> }) => {
    // Without the npm and pnpm settings of the test run itself, and outside a checkout, so that no git fetch runs.
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^p?npm_/.test(key.toLowerCase())));
    const [file, ...args] = command.split(' ');
    return new Promise<{ code: number; output: string }>((resolve) => {
      execFile(
        file,
        args,
        {
          cwd,
          env: {
            ...inherited,
            GIT_DIR: '/nonexistent',
            DATABASE_URL: databaseUrl(),
            ZERNIO_URL: `http://127.0.0.1:${(zernio.address() as AddressInfo).port}`,
            ZERNIO_RULES_API_KEY: 'fake',
            ...env,
          },
        },
        (error, stdout, stderr) => resolve({ code: error ? 1 : 0, output: `${stdout}${stderr}` }),
      );
    });
  };

  beforeAll(async () => {
    await query({ url: SERVER_URL!, statement: `CREATE DATABASE ${name}` });
    await migrateDatabase({ DATABASE_URL: databaseUrl(), MADISON_MIGRATE_ON_START: '1' });
    zernio = createServer((request, response) => {
      const { pathname } = new URL(request.url ?? '/', 'http://fake');
      calls.push(`${request.method} ${pathname}`);
      keys.add(request.headers.authorization);
      const created = { id: `new-${++sequence}` };
      const answer =
        request.method === 'GET' ? { rules: [], automations: [], nextCursor: null, hourlyWindows } : { rule: created, automation: created };
      request.resume().on('end', () => response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(answer)));
    });
    await new Promise<void>((resolve) => zernio.listen(0, '127.0.0.1', resolve));
  });
  afterAll(async () => {
    zernio.close();
    await query({ url: SERVER_URL!, statement: `DROP DATABASE IF EXISTS ${name} WITH (FORCE)` });
  });
  beforeEach(async () => {
    calls.length = 0;
    keys.clear();
    hourlyWindows = true;
    await query({ url: databaseUrl(), statement: 'delete from madison_own_rules' });
  });

  it.each<Parameters<typeof run>[0]>([
    { command: 'pnpm sync-rules' },
    { command: 'pnpm sync-rules --dry-run' },
    // --dry-run wins over --apply, in any order.
    { command: 'pnpm sync-rules --apply --dry-run' },
    { command: 'pnpm sync-rules --dry-run --apply' },
    { command: 'pnpm sync-rules', cwd: SCHEDULER },
    { command: 'node --import tsx src/sync-rules.ts', cwd: SCHEDULER },
    { command: 'node --import tsx src/sync-rules.ts --dry-run', cwd: SCHEDULER },
    {
      command: 'node --import tsx src/sync-rules.ts',
      cwd: SCHEDULER,
      env: { ZERNIO_RULES_API_KEY: '', ZERNIO_STAFF_API_KEY: 'read-only' },
    },
    { command: 'node --import tsx src/sync-rules.ts', cwd: SCHEDULER, env: { ZERNIO_RULES_API_KEY: '', ZERNIO_API_KEY: 'read-only' } },
  ])(
    'writes nothing: $command',
    async (form) => {
      const { code, output } = await run(form);
      expect(output).toContain('Dry run, nothing written');
      expect(output).toContain('would create');
      expect(code).toBe(0);
      expect(calls.length).toBeGreaterThan(0);
      expect(calls.filter((call) => !call.startsWith('GET '))).toEqual([]);
      expect(await ownRules()).toEqual([]);
    },
    60_000,
  );

  it('writes with --apply after the --, and only with the key for writes', async () => {
    const refused = await run({ command: 'pnpm sync-rules --apply', env: { ZERNIO_RULES_API_KEY: '', ZERNIO_STAFF_API_KEY: 'read-only' } });
    expect(refused).toMatchObject({ code: 1, output: expect.stringContaining('ZERNIO_RULES_API_KEY is not set') });
    expect(calls).toEqual([]);

    const { code, output } = await run({ command: 'pnpm sync-rules --apply' });
    expect(output).not.toContain('Dry run');
    expect(code).toBe(0);
    expect(calls).toContain('POST /api/v1/ads/rules');
    expect(calls).toContain('POST /api/v1/automations');
    const stored = (await ownRules()) as Array<{ rule_checks: Record<string, string> }>;
    expect(stored.flatMap(({ rule_checks }) => Object.keys(rule_checks))).toHaveLength(
      calls.filter((call) => call.startsWith('POST ')).length,
    );
  }, 120_000);

  it('takes the key that a person typed in the web app when the settings have none', async () => {
    const MADISON_SECRET_KEY = 'ab'.repeat(32);
    const noKey = { ZERNIO_RULES_API_KEY: '', ZERNIO_API_KEY: '', ZERNIO_STAFF_API_KEY: '', MADISON_SECRET_KEY };
    const command = 'node --import tsx src/sync-rules.ts';
    for (const form of [command, `${command} --apply`]) {
      expect(await run({ command: form, cwd: SCHEDULER, env: noKey })).toMatchObject({
        code: 1,
        output: expect.stringContaining('Or type a key in Settings'),
      });
    }
    expect(calls).toEqual([]);

    await withPgDb({ connectionString: databaseUrl(), applicationName: 'test' }, (db) =>
      storeZernioKey(db, 'typed-key', { MADISON_SECRET_KEY }),
    );
    expect(await run({ command, cwd: SCHEDULER, env: noKey })).toMatchObject({
      code: 0,
      output: expect.stringContaining('Dry run, nothing written'),
    });
    const written = await run({ command: `${command} --apply`, cwd: SCHEDULER, env: noKey });
    expect(written.code).toBe(0);
    expect(calls).toContain('POST /api/v1/ads/rules');
    expect([...keys]).toEqual(['Bearer typed-key']);
    expect(written.output).not.toContain('typed-key');

    // A key of the settings wins, and that one may be read-only.
    calls.length = 0;
    const refused = await run({ command: `${command} --apply`, cwd: SCHEDULER, env: { ...noKey, ZERNIO_API_KEY: 'read-only' } });
    expect(refused).toMatchObject({ code: 1, output: expect.stringContaining('ZERNIO_RULES_API_KEY is not set') });
    expect(refused.output).not.toContain('Or type a key');
    expect(calls).toEqual([]);
  }, 120_000);

  it('names the rules that an account without hourly numbers cannot have, and makes the rest on both accounts', async () => {
    hourlyWindows = false;
    const dry = await run({ command: 'pnpm sync-rules' });
    expect(dry).toMatchObject({ code: 0, output: expect.stringContaining('left out, not possible here: create') });
    const planned = dry.output.match(/: would create /g)!.length;
    calls.length = 0;
    const { code, output } = await run({ command: 'pnpm sync-rules --apply' });
    expect(output).toContain('left out, not possible here: create');
    expect(code).toBe(0);
    expect(calls.filter((call) => call.startsWith('POST '))).toHaveLength(planned);
    expect(calls.filter((call) => call === 'POST /api/v1/automations')).toHaveLength(2);
  }, 120_000);

  it('refuses an argument it does not know, before any call', async () => {
    for (const args of ['--apply --dry-run=true', '--aply', '-- --apply']) {
      expect(await run({ command: `pnpm sync-rules ${args}` })).toMatchObject({
        code: 1,
        output: expect.stringContaining('Nothing was written'),
      });
    }
    expect(calls).toEqual([]);
  }, 60_000);

  it('marks a failed try of the set-up page as ready after --apply, and leaves one that a try holds', async () => {
    // The rows of madison_own_rules name the ad accounts of the test settings.
    expect((await run({ command: 'pnpm sync-rules --apply' })).code).toBe(0);
    const rowOf = (state: string, lockedUntil: string) =>
      `insert into madison_rules_setup (workspace_id, customer_id, platform, state, failures, next_try_at, locked_until, problem, created_at, updated_at)
        select workspace_id, customer_id, 'google', '${state}', 2, null, ${lockedUntil}, 'Run sync-rules', now(), now() from madison_own_rules`;
    const rows = () => query({ url: databaseUrl(), statement: 'select state, failures, problem from madison_rules_setup' });
    await query({ url: databaseUrl(), statement: 'delete from madison_rules_setup' });
    await query({ url: databaseUrl(), statement: rowOf('failed', 'null') });
    const count = (await rows()).length;
    expect(count).toBeGreaterThan(0);
    expect((await run({ command: 'pnpm sync-rules' })).code).toBe(0);
    expect((await rows()).filter(({ state }) => state === 'failed')).toHaveLength(count);
    expect((await run({ command: 'pnpm sync-rules --apply' })).code).toBe(0);
    expect((await rows()).filter((row) => row.state === 'ready' && row.failures === 0 && row.problem === null)).toHaveLength(count);
    // A try that holds the ad account now ends it itself.
    await query({ url: databaseUrl(), statement: 'delete from madison_rules_setup' });
    await query({ url: databaseUrl(), statement: rowOf('making', "now() + interval '10 minutes'") });
    expect((await run({ command: 'pnpm sync-rules --apply' })).code).toBe(0);
    expect((await rows()).filter(({ state }) => state === 'making')).toHaveLength(count);
  }, 240_000);

  // Last: it drops the table.
  it('without the madison_own_rules table, a dry run still shows every account, and --apply writes nothing', async () => {
    await query({ url: databaseUrl(), statement: 'drop table madison_own_rules' });
    const dry = await run({ command: 'pnpm sync-rules' });
    expect(dry.code).toBe(0);
    expect(dry.output.match(/The table madison_own_rules is missing/g)).toHaveLength(2);
    expect(dry.output).toContain('Dry run, nothing written');
    expect(await run({ command: 'pnpm sync-rules --apply' })).toMatchObject({
      code: 1,
      output: expect.stringContaining('run the database migration 0006_own-rules first'),
    });
    expect(calls.filter((call) => !call.startsWith('GET '))).toEqual([]);
  }, 60_000);
});

describe('the sync-rules command with no ad account', () => {
  // A new install: the settings have an empty list of accounts. It needs no database and no key, and it ends well.
  it('says there is nothing to sync, asks for no database or key, and exits 0', async () => {
    const inherited = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !/^p?npm_/i.test(key) && !/^(DATABASE_URL|ZERNIO_)/.test(key)),
    );
    // MADISON_COMPANY_DIR is an empty folder, so that a `company/` of this clone does not answer for the settings.
    const env = {
      ...inherited,
      GIT_DIR: '/nonexistent',
      MADISON_COMPANY_DIR: mkdtempSync(join(tmpdir(), 'madison-company-')),
      MADISON_COMPANY_CONFIG: JSON.stringify({ workspace: { id: 'acme' }, accounts: [] }),
    };
    for (const args of [[], ['--apply']]) {
      const { code, output } = await new Promise<{ code: number; output: string }>((resolve) => {
        execFile('node', ['--import', 'tsx', 'src/sync-rules.ts', ...args], { cwd: SCHEDULER, env }, (error, stdout, stderr) =>
          resolve({ code: error ? 1 : 0, output: `${stdout}${stderr}` }),
        );
      });
      expect(output).toContain('No ad account is chosen, or none is switched on, so there are no rules to sync');
      expect(output).not.toContain('Error');
      expect(code).toBe(0);
    }
  }, 60_000);
});
