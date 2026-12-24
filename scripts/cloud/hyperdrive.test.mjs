import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  checkUpserts,
  cloudflareApi,
  dropUndeployedClasses,
  fillIds,
  HEADROOM,
  missingQueues,
  originOf,
  parseJsonc,
  parseUpsert,
  setOriginLimits,
  sizeOriginLimits,
  upsertConfig,
} from './hyperdrive.mjs';

const ACCOUNT = 'a'.repeat(31) + '1';
const TOKEN = 'test-token-value';
const PASSWORD = 'test-password-value';

/** A fake Cloudflare API with a list of Hyperdrive configs; records each call. */
function fakeCloudflare(configs = [], scripts = []) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const path = url.replace(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}`, '');
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method, path, body, auth: init.headers.authorization });
    const reply = (status, result, errors = []) =>
      new Response(JSON.stringify({ success: status < 400, errors, result }), { status, headers: { 'content-type': 'application/json' } });
    if (init.method === 'GET' && path === '/hyperdrive/configs') return reply(200, configs);
    const script = /^\/workers\/scripts\/([^/]+)\/settings$/.exec(path);
    if (init.method === 'GET' && script) {
      if (script[1] === 'broken') return reply(500, null, [{ code: 10013, message: 'internal error' }]);
      if (scripts.includes(script[1])) return reply(200, {});
      return reply(404, null, [{ code: 10007, message: 'This Worker does not exist on your account.' }]);
    }
    if (init.method === 'POST' && path === '/hyperdrive/configs') return reply(200, { id: 'b'.repeat(32), name: body.name });
    if (init.method === 'PATCH') {
      const id = path.split('/').pop();
      const config = configs.find((one) => one.id === id);
      if (!config) return reply(404, null, [{ code: 7003, message: 'no config' }]);
      // As the API: only the fields sent change.
      Object.assign(config, body);
      return reply(200, config);
    }
    if (init.method === 'PUT') {
      if (body.origin.password === 'refuse') return reply(400, null, [{ code: 2008, message: 'could not connect to the origin' }]);
      return reply(200, { id: path.split('/').pop(), name: body.name });
    }
    return reply(404, null, [{ code: 7003, message: 'no route' }]);
  };
  return { api: cloudflareApi({ token: TOKEN, accountId: ACCOUNT, fetchImpl }), calls };
}

test('originOf takes host and database of the URL, the direct port 5432, and the login and password given', () => {
  assert.deepEqual(originOf('postgresql://postgres:other@db.example.test:5432/madison?sslmode=require', 'madison_web', PASSWORD), {
    scheme: 'postgres',
    host: 'db.example.test',
    port: 5432,
    database: 'madison',
    user: 'madison_web',
    password: PASSWORD,
  });
  assert.equal(originOf('postgres://u:p@db.example.test/madison', 'madison_web', PASSWORD).port, 5432);
  // A server that routes by `<role>.<branch>`: each role's login keeps the suffix of the migrations login.
  assert.equal(originOf('postgres://postgres.br4nch:p@db.example.test/madison', 'madison_web', PASSWORD).user, 'madison_web.br4nch');
  assert.equal(originOf('postgres://postgres.a.b:p@db.example.test/madison', 'madison_staff', PASSWORD).user, 'madison_staff.a.b');
  assert.equal(originOf('postgres://postgres:p@db.example.test/madison', 'madison_web', PASSWORD).user, 'madison_web');
  // Never a pooler's port: PgBouncer's 6432 or any other.
  for (const port of ['6432', '5433', '6543']) {
    assert.throws(() => originOf(`postgres://u:p@db.example.test:${port}/madison`, 'madison_web', PASSWORD), /direct Postgres port 5432/);
  }
  assert.throws(() => originOf('mysql://db.example.test/madison', 'madison_web', PASSWORD), /postgres/);
  assert.throws(() => originOf('postgres://db.example.test/', 'madison_web', PASSWORD), /no host or no database/);
  assert.throws(() => originOf('postgres://db.example.test/madison', 'madison_staff', undefined), /no password for madison_staff/);
  // A URL that does not parse is not echoed: it holds a password.
  assert.throws(
    () => originOf('not a url with secret-part', 'x', PASSWORD),
    (error) => !error.message.includes('secret-part'),
  );
});

test('parseUpsert reads <config>=<role>:<PASSWORD_ENV> and refuses anything else', () => {
  assert.deepEqual(parseUpsert('madison-staff=madison_staff:MADISON_STAFF_PASSWORD'), {
    name: 'madison-staff',
    user: 'madison_staff',
    passwordEnv: 'MADISON_STAFF_PASSWORD',
  });
  for (const bad of ['madison', 'Madison=madison_web:X', 'x=madison_web:lower', 'x=madison-web:X']) {
    assert.throws(() => parseUpsert(bad), /not <config>/);
  }
});

test('upsertConfig creates a missing config and updates an existing one of the same name on the same database only', async () => {
  const ours = { host: 'db.example.test', port: 5432, database: 'madison', user: 'madison_web' };
  const created = fakeCloudflare([
    { id: 'c'.repeat(32), name: 'madison-scheduler', origin: { host: 'other.example.test', database: 'old' } },
  ]);
  const origin = originOf('postgres://u:p@db.example.test/madison', 'madison_web', PASSWORD);
  assert.deepEqual(await upsertConfig(created.api, 'madison', origin), { id: 'b'.repeat(32), action: 'created' });
  assert.deepEqual(
    created.calls.map(({ method, path }) => `${method} ${path}`),
    ['GET /hyperdrive/configs', 'POST /hyperdrive/configs'],
  );
  // Always with the query cache off: it is keyed on the query, not on the workspace of the session.
  assert.deepEqual(created.calls[1].body, { name: 'madison', origin, caching: { disabled: true } });
  assert.equal(created.calls[1].auth, `Bearer ${TOKEN}`);

  const updated = fakeCloudflare([
    { id: 'c'.repeat(32), name: 'madison-scheduler', origin: { host: 'other.example.test', database: 'old' } },
    { id: 'd'.repeat(32), name: 'madison', origin: ours, origin_connection_limit: 41 },
  ]);
  assert.deepEqual(await upsertConfig(updated.api, 'madison', origin), { id: 'd'.repeat(32), action: 'updated' });
  assert.deepEqual(
    updated.calls.map(({ method, path }) => `${method} ${path}`),
    ['GET /hyperdrive/configs', `PUT /hyperdrive/configs/${'d'.repeat(32)}`],
  );
  // The deploy's connection limit stays: a PUT replaces the whole config.
  assert.deepEqual(updated.calls[1].body, { name: 'madison', origin, caching: { disabled: true }, origin_connection_limit: 41 });

  // A config of that name on another host or database belongs to something else: it is never changed.
  for (const other of [{ ...ours, host: 'other.example.test' }, { ...ours, database: 'old' }, undefined]) {
    const foreign = fakeCloudflare([{ id: 'c'.repeat(32), name: 'madison-scheduler', origin: other }]);
    await assert.rejects(upsertConfig(foreign.api, 'madison-scheduler', origin), /exists and points to another database: not changed/);
    assert.deepEqual(
      foreign.calls.map(({ method }) => method),
      ['GET'],
    );
  }
});

test('repoint moves a config of the name given to this database; check says what each run would do', async () => {
  const url = 'postgres://postgres.br4nch:p@db.example.test/madison';
  const old = { host: 'old.example.test', database: 'madison' };
  const origin = originOf(url, 'madison_web', PASSWORD);
  const moved = fakeCloudflare([{ id: 'd'.repeat(32), name: 'madison', origin: old }]);
  assert.deepEqual(await upsertConfig(moved.api, 'madison', origin, { repoint: true }), {
    id: 'd'.repeat(32),
    action: 'moved to this database',
  });
  assert.deepEqual(moved.calls[1].body, { name: 'madison', origin, caching: { disabled: true } });

  const upserts = [
    parseUpsert('madison=madison_web:MADISON_WEB_PASSWORD'),
    parseUpsert('madison-staff=madison_staff:MADISON_STAFF_PASSWORD'),
  ];
  const configs = [{ id: 'd'.repeat(32), name: 'madison', origin: old }];
  // Without repoint, a config on another database stops the run before any password changes; nothing is written.
  const refused = fakeCloudflare(configs);
  await assert.rejects(checkUpserts(refused.api, upserts, url), /madison exists and points to another database/);
  assert.deepEqual(
    refused.calls.map(({ method }) => method),
    ['GET'],
  );
  assert.deepEqual(await checkUpserts(fakeCloudflare(configs).api, upserts, url, { repoint: true }), [
    'madison: to move to this database (repoint)',
    'madison-staff: to create',
  ]);
  // Even with repoint, a config of another name on another database is never moved.
  const foreignName = [{ id: 'c'.repeat(32), name: 'madison-scheduler', origin: old }];
  const schedulerUpsert = [parseUpsert('madison-scheduler=madison_scheduler:MADISON_SCHEDULER_PASSWORD')];
  await assert.rejects(
    checkUpserts(fakeCloudflare(foreignName).api, schedulerUpsert, url, { repoint: true }),
    /never moves the config madison-scheduler/,
  );
  const foreignWrite = fakeCloudflare(foreignName);
  await assert.rejects(upsertConfig(foreignWrite.api, 'madison-scheduler', origin, { repoint: true }), /never moves/);
  assert.deepEqual(
    foreignWrite.calls.map(({ method }) => method),
    ['GET'],
  );
  const same = [{ id: 'd'.repeat(32), name: 'madison', origin: { host: 'db.example.test', database: 'madison' } }];
  assert.deepEqual(await checkUpserts(fakeCloudflare(same).api, upserts, url), ['madison: to update', 'madison-staff: to create']);
  await assert.rejects(
    checkUpserts(fakeCloudflare(same).api, upserts, 'postgres://db.example.test:6432/madison'),
    /direct Postgres port 5432/,
  );
});

test('an API error names the status and Cloudflare message, never the token, the password or an id', async () => {
  const { api } = fakeCloudflare([{ id: 'd'.repeat(32), name: 'madison', origin: { host: 'db.example.test', database: 'madison' } }]);
  const origin = originOf('postgres://u:p@db.example.test/madison', 'madison_web', 'refuse');
  await assert.rejects(upsertConfig(api, 'madison', origin), (error) => {
    assert.match(error.message, /PUT \/hyperdrive\/configs\/<id>: HTTP 400 \(2008: could not connect to the origin\)/);
    for (const value of [TOKEN, 'refuse', 'd'.repeat(32)]) assert.ok(!error.message.includes(value), `the error holds ${value}`);
    return true;
  });
  assert.throws(() => cloudflareApi({ token: '', accountId: ACCOUNT }), /CLOUDFLARE_API_TOKEN/);
});

const OFF = { disabled: true };

test('fillIds sets each Hyperdrive id from the config that hyperdrive:<name> names, and fails on a missing one', async () => {
  const worker = {
    name: 'madison-scheduler',
    hyperdrive: [
      { binding: 'HYPERDRIVE', id: 'hyperdrive:madison-scheduler-db' },
      { binding: 'HYPERDRIVE_STAFF', id: 'hyperdrive:madison-staff' },
    ],
    vars: { MADISON_MODE: 'cloud' },
  };
  const ours = { host: 'db.example.test', database: 'madison' };
  const { api } = fakeCloudflare([
    { id: 'c'.repeat(32), name: 'madison-scheduler', origin: { host: 'other.example.test', database: 'old' } },
    { id: 'e'.repeat(32), name: 'madison-scheduler-db', origin: ours, caching: OFF },
    { id: 'f'.repeat(32), name: 'madison-staff', origin: ours, caching: OFF },
  ]);
  const { config, filled } = await fillIds(api, worker, ours);
  // Never the config named as the Worker: only the name the id gives.
  assert.deepEqual(config.hyperdrive, [
    { binding: 'HYPERDRIVE', id: 'e'.repeat(32) },
    { binding: 'HYPERDRIVE_STAFF', id: 'f'.repeat(32) },
  ]);
  assert.deepEqual(config.vars, worker.vars);
  assert.deepEqual(filled, [`HYPERDRIVE: madison-scheduler-db (${'e'.repeat(32)})`, `HYPERDRIVE_STAFF: madison-staff (${'f'.repeat(32)})`]);

  // A config of that name on another database belongs to something else: never used.
  const foreign = fakeCloudflare([
    { id: 'e'.repeat(32), name: 'madison-scheduler-db', origin: ours, caching: OFF },
    { id: 'f'.repeat(32), name: 'madison-staff', origin: { host: 'other.example.test', database: 'madison' }, caching: OFF },
  ]);
  await assert.rejects(fillIds(foreign.api, worker, ours), /madison-staff exists and points to another database/);

  // A config with its query cache on, or without the setting (made before it), is not used.
  for (const caching of [{ disabled: false }, {}, undefined]) {
    const cached = fakeCloudflare([
      { id: 'e'.repeat(32), name: 'madison-scheduler-db', origin: ours, caching },
      { id: 'f'.repeat(32), name: 'madison-staff', origin: ours, caching: OFF },
    ]);
    await assert.rejects(fillIds(cached.api, worker, ours), /madison-scheduler-db has its query cache on: run cloud-db-setup/);
  }

  const missing = fakeCloudflare([{ id: 'e'.repeat(32), name: 'madison-scheduler-db', origin: ours, caching: OFF }]);
  await assert.rejects(
    fillIds(missing.api, worker, ours),
    /no Hyperdrive config madison-staff for the binding HYPERDRIVE_STAFF: run cloud-db-setup first/,
  );
  for (const id of ['not-provisioned-yet', 'a'.repeat(32), 'hyperdrive:', 'hyperdrive:../x', undefined]) {
    const odd = { name: 'x', hyperdrive: [{ binding: 'HYPERDRIVE', id }] };
    await assert.rejects(fillIds(missing.api, odd, ours), /must have the id hyperdrive:<config name>/);
  }
  assert.deepEqual((await fillIds(missing.api, { name: 'x' }, ours)).filled, []);
});

test('parseJsonc reads comments and trailing commas, and keeps strings as they are', () => {
  const text = `// head
{
  /* block */ "name": "madison", // tail
  "url": "https://x.test/a//b", "glob": ["/*", "!/_next/*"], "odd": "a,}\\"",
  "list": [1, 2,],
}`;
  assert.deepEqual(parseJsonc(text), {
    name: 'madison',
    url: 'https://x.test/a//b',
    glob: ['/*', '!/_next/*'],
    odd: 'a,}"',
    list: [1, 2],
  });
  assert.throws(() => parseJsonc('{ /* open'), /not closed/);
});

test('the repository wrangler configs name only Hyperdrive configs by hyperdrive:<name>, never madison-scheduler', () => {
  const files = ['apps/web/wrangler.jsonc', 'infra/worker/wrangler.jsonc', 'apps/scheduler/wrangler.jsonc'];
  const names = [];
  for (const file of files) {
    const config = parseJsonc(readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8'));
    assert.equal(config.env, undefined, `${file} has one environment only`);
    for (const binding of config.hyperdrive ?? []) {
      const match = /^hyperdrive:([a-z0-9-]+)$/.exec(binding.id);
      assert.ok(match, `${file} ${binding.binding}`);
      names.push(match[1]);
    }
  }
  assert.deepEqual([...new Set(names)].sort(), ['madison', 'madison-scheduler-db', 'madison-staff']);
});

test('dropUndeployedClasses leaves out a binding to a Worker that does not exist yet, and fails on any other error', async () => {
  const worker = {
    name: 'madison',
    durable_objects: {
      bindings: [
        { name: 'WORKSPACE', class_name: 'WorkspaceObject', script_name: 'madison-workspace' },
        { name: 'OWN', class_name: 'Own' },
      ],
    },
  };
  const missing = await dropUndeployedClasses(fakeCloudflare().api, worker);
  assert.deepEqual(missing.config.durable_objects.bindings, [{ name: 'OWN', class_name: 'Own' }]);
  assert.deepEqual(missing.warnings, [
    'the Worker madison-workspace is not deployed yet: the binding WORKSPACE is left out of this deploy',
  ]);
  const present = await dropUndeployedClasses(fakeCloudflare([], ['madison-workspace']).api, worker);
  assert.equal(present.config, worker);
  assert.deepEqual(present.warnings, []);
  const broken = { name: 'x', durable_objects: { bindings: [{ name: 'W', class_name: 'C', script_name: 'broken' }] } };
  await assert.rejects(dropUndeployedClasses(fakeCloudflare().api, broken), /HTTP 500/);
  const odd = { name: 'x', durable_objects: { bindings: [{ name: 'W', class_name: 'C', script_name: '../tokens' }] } };
  await assert.rejects(dropUndeployedClasses(fakeCloudflare().api, odd), /not a Worker name/);
  assert.deepEqual((await dropUndeployedClasses(fakeCloudflare().api, { name: 'x' })).warnings, []);
});

test('missingQueues names each queue of a config that the account does not have, and only reads', async () => {
  const calls = [];
  const api = async (method, path) => {
    calls.push(`${method} ${path}`);
    // Like Cloudflare it can answer with more than the name asked for: only the same name counts.
    return [{ queue_name: 'here' }, { queue_name: 'new-queue-old' }];
  };
  const configs = [
    { queues: { producers: [{ binding: 'A', queue: 'here' }] } },
    { queues: { producers: [{ binding: 'A', queue: 'new-queue' }], consumers: [{ queue: 'here', dead_letter_queue: 'failed-ones' }] } },
    {},
  ];
  assert.deepEqual(await missingQueues(api, configs), {
    names: ['here', 'new-queue', 'failed-ones'],
    missing: ['new-queue', 'failed-ones'],
  });
  assert.deepEqual(calls, ['GET /queues?name=here', 'GET /queues?name=new-queue', 'GET /queues?name=failed-ones']);
  assert.deepEqual(await missingQueues(api, [{}]), { names: [], missing: [] });
  const refused = async () => {
    throw new Error('GET /queues: HTTP 403');
  };
  await assert.rejects(missingQueues(refused, configs), /HTTP 403/);
});

test('sizeOriginLimits sizes from the live max_connections and always leaves room for the deploy', () => {
  // A small database, 3 connections reserved, then larger ones.
  assert.deepEqual(sizeOriginLimits(25, 3), { madison: 6, 'madison-scheduler-db': 5, 'madison-staff': 5 });
  assert.deepEqual(sizeOriginLimits(50, 3), { madison: 16, 'madison-scheduler-db': 8, 'madison-staff': 5 });
  assert.deepEqual(sizeOriginLimits(100, 3), { madison: 32, 'madison-scheduler-db': 16, 'madison-staff': 5 });
  // Never under Hyperdrive's minimum, never over its maximum.
  assert.deepEqual(sizeOriginLimits(1000, 3), { madison: 100, 'madison-scheduler-db': 100, 'madison-staff': 5 });
  const sum = (limits) => Object.values(limits).reduce((a, b) => a + b, 0);
  for (let max = 24; max <= 400; max += 1) {
    const limits = sizeOriginLimits(max, 3);
    assert.ok(sum(limits) + 3 + HEADROOM <= max, `max ${max}`);
    for (const limit of Object.values(limits)) assert.ok(limit >= 5 && limit <= 100, `max ${max}`);
  }
  assert.throws(() => sizeOriginLimits(23, 3), /too few for 3 Hyperdrive configs/);
  assert.throws(() => sizeOriginLimits(Number.NaN, 3), /whole numbers/);
});

test('setOriginLimits changes only the limit of each config, checks it after, and leaves out a config not made yet', async () => {
  const origin = { host: 'db.example.test', port: 5432, database: 'madison', user: 'madison_web', scheme: 'postgres' };
  const configs = [
    { id: 'a'.repeat(32), name: 'madison', origin, caching: { disabled: true } },
    { id: 'e'.repeat(32), name: 'madison-scheduler-db', origin: { ...origin, user: 'madison_scheduler' }, caching: { disabled: true } },
    { id: 'c'.repeat(32), name: 'another-app', origin, caching: { disabled: true } },
  ];
  const { api, calls } = fakeCloudflare(configs);
  const lines = await setOriginLimits(api, { madison: 43, 'madison-scheduler-db': 26, 'madison-staff': 17 });
  assert.deepEqual(lines, [
    'madison-staff: not made yet, no limit to set',
    'madison: at most 43 connections to the database',
    'madison-scheduler-db: at most 26 connections to the database',
  ]);
  const patches = calls.filter((call) => call.method === 'PATCH');
  assert.deepEqual(
    patches.map((call) => [call.path, call.body]),
    [
      [`/hyperdrive/configs/${'a'.repeat(32)}`, { origin_connection_limit: 43 }],
      [`/hyperdrive/configs/${'e'.repeat(32)}`, { origin_connection_limit: 26 }],
    ],
  );
  assert.equal(configs[2].origin_connection_limit, undefined, 'another config is not touched');
  assert.deepEqual(configs[0].origin, origin);

  // A second deploy with the same limits sends no change.
  const again = fakeCloudflare(configs);
  await setOriginLimits(again.api, { madison: 43, 'madison-scheduler-db': 26, 'madison-staff': 17 });
  assert.deepEqual(
    again.calls.filter((call) => call.method === 'PATCH'),
    [],
  );
});

test('setOriginLimits fails when a limit does not hold after the change', async () => {
  const configs = [{ id: 'a'.repeat(32), name: 'madison', origin: {}, caching: { disabled: true } }];
  const { api } = fakeCloudflare(configs);
  const capped = async (method, path, body) => {
    const result = await api(method, path, body);
    if (method === 'GET') return result.map((config) => ({ ...config, origin_connection_limit: 20 }));
    return result;
  };
  await assert.rejects(setOriginLimits(capped, { madison: 43 }), /has the limit 20 after the change, not 43/);
});
