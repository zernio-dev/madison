#!/usr/bin/env node
// The Hyperdrive configs of the hosted cloud, through Cloudflare's API. No value passes through a command line: the
// arguments are names, and the token, the account, the database URL and the passwords come from the environment.
//
//   node scripts/cloud/hyperdrive.mjs upsert [--repoint] <config>=<login role>:<PASSWORD_ENV> ...
//     (.github/workflows/cloud-db-setup.yml) creates each config, or updates it, on the host, port and database of
//     MADISON_MIGRATIONS_URL (direct port 5432 only), with the login role and the password in the variable PASSWORD_ENV. Prints names and ids.
//
//   node scripts/cloud/hyperdrive.mjs check [--repoint] <config>=<login role>:<PASSWORD_ENV> ...
//     (cloud-db-setup.yml, before any password changes) checks the arguments, MADISON_MIGRATIONS_URL, that the token
//     reads the Hyperdrive configs, and that no config of those names points to another database. Changes nothing.
//
//   --repoint: a config of one of those names that points to another database is moved to MADISON_MIGRATIONS_URL's
//     (when that URL changed on purpose). Without it, such a config stops the run.
//
//   node scripts/cloud/hyperdrive.mjs fill <wrangler.json[c]> [<out.json>]
//     (.github/workflows/cloud-deploy.yml) sets the id of each Hyperdrive binding of a Worker config: wrangler.jsonc gives
//     it as `hyperdrive:<config name>`, and the id of the account's config of that name replaces it, so no id is
//     committed. Writes JSON, to <out.json> or in place. Fails when a config does not exist (run cloud-db-setup first),
//     or points to another database than MADISON_MIGRATIONS_URL's.
//
//   node scripts/cloud/hyperdrive.mjs limit <max_connections> <reserved>
//     (cloud-deploy.yml, before the migrations) sets each config's origin_connection_limit from the database's
//     max_connections (sizeOriginLimits), by PATCH of that one field: origin, password and cache stay. Checks them after.
//
//   node scripts/cloud/hyperdrive.mjs missing-queues <wrangler.json[c]> ...
//     (cloud-deploy.yml, before the migrations) fails when a config names a queue that the account does not have. Changes nothing.
//
//   node scripts/cloud/hyperdrive.mjs drop-undeployed <wrangler.json>
//     (cloud-deploy.yml, right before the app Worker's deploy) leaves out each Durable Object binding whose class lives
//     in another Worker that does not exist yet (the workspace Worker waits for its own secrets): Cloudflare refuses a
//     binding to a script that does not exist. The first deploy after that Worker's adds it.
//
//   node scripts/cloud/hyperdrive.mjs missing-classes <wrangler.json>
//     prints a line for each such binding and changes nothing: the scheduler, which needs its binding, is not deployed.
//
// All read CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.
import { readFileSync, writeFileSync } from 'node:fs';

const API = 'https://api.cloudflare.com/client/v4';
const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
// Hyperdrive pools the connections itself: it must reach Postgres directly, never through a pooler such as PgBouncer
// (6432), which would break the session settings of the app's logins.
const DIRECT_POSTGRES_PORT = 5432;

/** A Cloudflare API client. Errors give the status and Cloudflare's own messages, never what was sent. */
export function cloudflareApi({ token, accountId, fetchImpl = fetch }) {
  if (!token || !accountId) throw new Error('CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID must be set');
  return async (method, path, body) => {
    const response = await fetchImpl(`${API}/accounts/${accountId}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await response.json().catch(() => ({}));
    if (!response.ok || json.success === false) {
      const errors = (json.errors ?? []).map((error) => `${error.code}: ${error.message}`).join('; ');
      throw Object.assign(
        new Error(`${method} ${path.replace(/[0-9a-f]{32}/g, '<id>')}: HTTP ${response.status}${errors ? ` (${errors})` : ''}`),
        { status: response.status, codes: (json.errors ?? []).map((error) => error.code) },
      );
    }
    return json.result;
  };
}

/** Host and database of a Postgres URL, for a Hyperdrive origin with another login, always on the direct port 5432. */
export function originOf(databaseUrl, user, password) {
  let url;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new Error('MADISON_MIGRATIONS_URL is not a URL');
  }
  if (!/^postgres(ql)?:$/.test(url.protocol)) throw new Error('MADISON_MIGRATIONS_URL is not a postgres:// URL');
  const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!url.hostname || !database) throw new Error('MADISON_MIGRATIONS_URL has no host or no database');
  if (url.port && Number(url.port) !== DIRECT_POSTGRES_PORT)
    throw new Error(
      `MADISON_MIGRATIONS_URL uses the port ${url.port}: Hyperdrive needs the direct Postgres port ${DIRECT_POSTGRES_PORT}, not a pooler`,
    );
  if (!user || !password) throw new Error(`no login role or no password for ${user || 'a config'}`);
  return { scheme: 'postgres', host: url.hostname, port: DIRECT_POSTGRES_PORT, database, user: `${user}${loginSuffixOf(url)}`, password };
}

/**
 * Some hosted Postgres servers route a connection by its login name, `<role>.<branch>`, and refuse a bare role name.
 * The migrations login then has that form, and each role's login takes the same suffix: everything from its first dot.
 * A login without a dot gives none.
 */
function loginSuffixOf(url) {
  const login = decodeURIComponent(url.username);
  const dot = login.indexOf('.');
  return dot > 0 ? login.slice(dot) : '';
}

/**
 * The Worker config without the Durable Object bindings whose class lives in another Worker that does not exist yet.
 * Any other error of the lookup fails, so a binding is left out only on a clear 404.
 */
export async function dropUndeployedClasses(api, config) {
  const bindings = config.durable_objects?.bindings ?? [];
  const kept = [];
  const warnings = [];
  for (const binding of bindings) {
    if (!binding.script_name || binding.script_name === config.name) {
      kept.push(binding);
      continue;
    }
    if (!NAME_PATTERN.test(binding.script_name)) throw new Error(`not a Worker name: ${binding.script_name}`);
    try {
      await api('GET', `/workers/scripts/${binding.script_name}/settings`);
      kept.push(binding);
    } catch (error) {
      if (error?.status !== 404) throw error;
      warnings.push(`the Worker ${binding.script_name} is not deployed yet: the binding ${binding.name} is left out of this deploy`);
    }
  }
  if (!warnings.length) return { config, warnings };
  return { config: { ...config, durable_objects: { ...config.durable_objects, bindings: kept } }, warnings };
}

/**
 * The queues that the Worker configs name (to send to, to read from, for failed messages) and the account does not have.
 * Only reads. It fails when the list cannot be read.
 */
export async function missingQueues(api, configs) {
  const named = configs.flatMap(({ queues }) => [
    ...(queues?.producers ?? []).map((producer) => producer.queue),
    ...(queues?.consumers ?? []).flatMap((consumer) => [consumer.queue, consumer.dead_letter_queue]),
  ]);
  const names = [...new Set(named.filter(Boolean))];
  const missing = [];
  // One by one, by name: the list of all queues comes in pages.
  for (const name of names) {
    const found = await api('GET', `/queues?name=${encodeURIComponent(name)}`);
    if (!found.some((queue) => queue.queue_name === name)) missing.push(name);
  }
  return { names, missing };
}

/** `<config>=<role>:<PASSWORD_ENV>` */
export function parseUpsert(argument) {
  const match = /^([a-z0-9-]+)=([a-z_][a-z0-9_]*):([A-Z][A-Z0-9_]*)$/.exec(argument);
  if (!match || !NAME_PATTERN.test(match[1])) throw new Error(`not <config>=<role>:<PASSWORD_ENV>: ${argument}`);
  return { name: match[1], user: match[2], passwordEnv: match[3] };
}

/**
 * No query cache: Hyperdrive keys its cache on a query's text and parameters, not on the session's app.workspace_id, so
 * a read that row-level security alone narrows could get another workspace's cached answer.
 */
const CACHING = { disabled: true };

/**
 * Creates the config `name`, or updates the one of that name, always with the query cache off (CACHING). An existing config is updated only when it points to the
 * same host and database, unless `repoint` says to move it to this database (cloud-db-setup's input repoint, for the
 * configs that the workflow names, when MADISON_MIGRATIONS_URL changes). Returns its id and what was done.
 */
export async function upsertConfig(api, name, origin, { repoint = false } = {}) {
  const existing = (await api('GET', '/hyperdrive/configs')).find((config) => config.name === name);
  if (existing) {
    const moved = !sameDatabase(existing, origin);
    if (moved && !repoint) assertSameDatabase(existing, origin);
    if (moved) assertRepointable(name);
    // A PUT replaces the whole config: the connection limit that the deploy set (setOriginLimits) is sent again.
    const limit = Number.isInteger(existing.origin_connection_limit) ? { origin_connection_limit: existing.origin_connection_limit } : {};
    const updated = await api('PUT', `/hyperdrive/configs/${existing.id}`, { name, origin, caching: CACHING, ...limit });
    return { id: updated.id ?? existing.id, action: moved ? 'moved to this database' : 'updated' };
  }
  const created = await api('POST', '/hyperdrive/configs', { name, origin, caching: CACHING });
  return { id: created.id, action: 'created' };
}

function sameDatabase(config, origin) {
  return config.origin?.host === origin.host && config.origin?.database === origin.database;
}

/** Refuses a config that points to another host or database than `origin`: it belongs to something else. */
export function assertSameDatabase(config, origin) {
  if (!sameDatabase(config, origin))
    throw new Error(`the Hyperdrive config ${config.name} exists and points to another database: not changed or used`);
}

/**
 * Before any password changes (cloud-db-setup's check): the arguments and MADISON_MIGRATIONS_URL are valid, the token
 * reads the configs, and no config of these names points to another database, unless `repoint` moves it. Returns one
 * line per config.
 */
export async function checkUpserts(api, upserts, databaseUrl, { repoint = false } = {}) {
  const configs = await api('GET', '/hyperdrive/configs');
  return upserts.map(({ name, user }) => {
    const origin = originOf(databaseUrl, user, 'not-checked-here');
    const existing = configs.find((config) => config.name === name);
    if (!existing) return `${name}: to create`;
    if (sameDatabase(existing, origin)) return `${name}: to update`;
    if (!repoint) assertSameDatabase(existing, origin);
    assertRepointable(name);
    return `${name}: to move to this database (repoint)`;
  });
}

/**
 * How the database's connections are shared out (cloud-deploy's step before the migrations), from its live
 * max_connections, so a larger database needs no change here. The app's config gets about a third of max_connections, the
 * scheduler's a sixth, the staff config Hyperdrive's minimum; the rest stays free for the database host's own logins and
 * the deploy's (the migrations, the checks, the smoke test's session, a person's psql). At 50: 16, 8 and 5, so 29 + 3
 * reserved leave 18. With no limit, each config may open up to 60 (100 at most) on a paid account, so the three of them
 * can take every slot, and the migrations then find none.
 */
export const ORIGIN_SHARES = { madison: 0.32, 'madison-scheduler-db': 0.16, 'madison-staff': 0 };
// Always left free, on a small database too: the host's own idle logins (about 3) and the deploy's one login at a time.
// At 25 connections (3 reserved), 25 - 3 - 6 leaves 16 for the configs: 6, 5 and 5.
export const HEADROOM = 6;
const MIN_ORIGIN = 5;
const MAX_ORIGIN = 100;

/** The `origin_connection_limit` of each config, from the database's max_connections and reserved slots. */
export function sizeOriginLimits(maxConnections, reserved) {
  if (!Number.isInteger(maxConnections) || !Number.isInteger(reserved) || maxConnections <= 0 || reserved < 0)
    throw new Error('max_connections and the reserved slots must be whole numbers');
  const room = maxConnections - reserved - HEADROOM;
  const names = Object.keys(ORIGIN_SHARES);
  if (room < MIN_ORIGIN * names.length)
    throw new Error(
      `the database allows ${maxConnections} connections (${reserved} reserved): too few for ${names.length} Hyperdrive configs of at least ${MIN_ORIGIN} each and ${HEADROOM} for the deploy`,
    );
  const limits = Object.fromEntries(
    names.map((name) => [name, Math.min(MAX_ORIGIN, Math.max(MIN_ORIGIN, Math.floor(maxConnections * ORIGIN_SHARES[name])))]),
  );
  // On a small database the shares can pass the room: the app's config, then the scheduler's, give back down to the minimum.
  for (const name of names) {
    const over = Object.values(limits).reduce((sum, limit) => sum + limit, 0) - room;
    if (over <= 0) break;
    limits[name] -= Math.min(over, limits[name] - MIN_ORIGIN);
  }
  return limits;
}

/**
 * Sets the connection limit of each config by name (PATCH with that one field: its origin, password and cache stay as
 * they are), then reads the configs back and checks each limit. A config not made yet (madison-staff before its role)
 * is left out. Returns one line per config.
 */
export async function setOriginLimits(api, limits) {
  const lines = [];
  const configs = await api('GET', '/hyperdrive/configs');
  for (const [name, limit] of Object.entries(limits)) {
    const found = configs.find((config) => config.name === name);
    if (!found) {
      lines.push(`${name}: not made yet, no limit to set`);
      continue;
    }
    // Only when it changes: a deploy with the limits already set sends nothing.
    if (found.origin_connection_limit !== limit) await api('PATCH', `/hyperdrive/configs/${found.id}`, { origin_connection_limit: limit });
  }
  const after = await api('GET', '/hyperdrive/configs');
  for (const [name, limit] of Object.entries(limits)) {
    const found = after.find((config) => config.name === name);
    if (!found) continue;
    if (found.origin_connection_limit !== limit)
      throw new Error(
        `the Hyperdrive config ${name} has the limit ${found.origin_connection_limit ?? 'none'} after the change, not ${limit}`,
      );
    lines.push(`${name}: at most ${limit} connections to the database`);
  }
  return lines;
}

/** The only configs that --repoint may move: the hosted service's own (cloud-db-setup.yml). Never another name. */
export const REPOINTABLE = ['madison', 'madison-staff', 'madison-scheduler-db'];

function assertRepointable(name) {
  if (!REPOINTABLE.includes(name)) throw new Error(`--repoint never moves the config ${name}: only ${REPOINTABLE.join(', ')}`);
}

const CONFIG_REFERENCE = /^hyperdrive:([a-z0-9][a-z0-9-]{0,62})$/;

/**
 * The Worker config with the id of each Hyperdrive binding set: wrangler.jsonc gives the id as `hyperdrive:<config
 * name>`, and the id of the account's config of that name replaces it. Fails on any other id, on a missing config, and
 * on a config that points to another database than `origin` (host and database of MADISON_MIGRATIONS_URL).
 */
export async function fillIds(api, config, origin) {
  const bindings = config.hyperdrive ?? [];
  if (!bindings.length) return { config, filled: [] };
  const configs = await api('GET', '/hyperdrive/configs');
  const filled = [];
  const lines = [];
  for (const binding of bindings) {
    const name = CONFIG_REFERENCE.exec(binding.id ?? '')?.[1];
    if (!name) throw new Error(`the Hyperdrive binding ${binding.binding} must have the id hyperdrive:<config name>`);
    const found = configs.find((one) => one.name === name);
    if (!found) throw new Error(`no Hyperdrive config ${name} for the binding ${binding.binding}: run cloud-db-setup first`);
    assertSameDatabase(found, origin);
    // A config whose cache someone turned on (or an older one, made before CACHING) is not used: run cloud-db-setup.
    if (found.caching?.disabled !== true)
      throw new Error(`the Hyperdrive config ${name} has its query cache on: run cloud-db-setup, which turns it off`);
    filled.push({ ...binding, id: found.id });
    lines.push(`${binding.binding}: ${name} (${found.id})`);
  }
  return { config: { ...config, hyperdrive: filled }, filled: lines };
}

/** JSON with comments and trailing commas (wrangler.jsonc), as wrangler reads it. */
export function parseJsonc(text) {
  // One pass that keeps strings as they are: comments go, and so does a comma before } or ].
  let out = '';
  for (let i = 0; i < text.length;) {
    const char = text[i];
    if (char === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (char === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
    } else if (char === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      if (close < 0) throw new Error('a comment is not closed');
      i = close + 2;
    } else {
      out += char;
      i += 1;
    }
  }
  let json = '';
  for (let i = 0; i < out.length;) {
    const char = out[i];
    if (char === '"') {
      let j = i + 1;
      while (j < out.length && out[j] !== '"') j += out[j] === '\\' ? 2 : 1;
      json += out.slice(i, j + 1);
      i = j + 1;
    } else if (char === ',' && /^\s*[}\]]/.test(out.slice(i + 1))) {
      i += 1;
    } else {
      json += char;
      i += 1;
    }
  }
  return JSON.parse(json);
}

async function main([command, ...rest], env) {
  const api = cloudflareApi({ token: env.CLOUDFLARE_API_TOKEN, accountId: env.CLOUDFLARE_ACCOUNT_ID });
  const repoint = rest[0] === '--repoint';
  if (repoint) rest.shift();
  if (command === 'upsert' && rest.length) {
    const wanted = rest.map(parseUpsert);
    for (const { name, user, passwordEnv } of wanted) {
      const origin = originOf(env.MADISON_MIGRATIONS_URL, user, env[passwordEnv]);
      const { id, action } = await upsertConfig(api, name, origin, { repoint });
      console.log(`${name}: ${id} (${action}, login ${user})`);
    }
    return;
  }
  if (command === 'check' && rest.length) {
    console.log((await checkUpserts(api, rest.map(parseUpsert), env.MADISON_MIGRATIONS_URL, { repoint })).join('\n'));
    return;
  }
  if (repoint) throw new Error('--repoint goes with check and upsert only');
  if (command === 'fill' && (rest.length === 1 || rest.length === 2)) {
    const [from, to = from] = rest;
    const origin = originOf(env.MADISON_MIGRATIONS_URL, 'not-used', 'not-used');
    const { config, filled } = await fillIds(api, parseJsonc(readFileSync(from, 'utf8')), origin);
    writeFileSync(to, `${JSON.stringify(config, null, 2)}\n`);
    console.log(filled.length ? filled.join('\n') : 'no Hyperdrive binding');
    return;
  }
  if (command === 'limit' && rest.length === 2) {
    try {
      const limits = sizeOriginLimits(Number(rest[0]), Number(rest[1]));
      console.log((await setOriginLimits(api, limits)).join('\n'));
    } catch (error) {
      // Never stops the deploy (a database too small for the three configs' minimum, a token that may not edit
      // Hyperdrive, an API that refuses the change, an account that caps the limit lower): the migrations still wait for
      // a free connection. The next deploy tries again.
      console.log(`::warning::The Hyperdrive limits were not set: ${error instanceof Error ? error.message : String(error)}`);
    }
    return;
  }
  if (command === 'missing-classes' && rest.length === 1) {
    const { warnings } = await dropUndeployedClasses(api, parseJsonc(readFileSync(rest[0], 'utf8')));
    for (const warning of warnings) console.log(warning);
    return;
  }
  if (command === 'missing-queues' && rest.length) {
    const { names, missing } = await missingQueues(
      api,
      rest.map((path) => parseJsonc(readFileSync(path, 'utf8'))),
    );
    if (missing.length)
      throw new Error(
        `Nothing was changed: the account has no queue ${missing.join(', ')}. A deploy creates none. Make it by hand with "wrangler queues create <name>", then deploy again`,
      );
    console.log(names.length ? `every queue exists: ${names.join(', ')}` : 'no queue');
    return;
  }
  if (command === 'drop-undeployed' && rest.length === 1) {
    const { config, warnings } = await dropUndeployedClasses(api, parseJsonc(readFileSync(rest[0], 'utf8')));
    writeFileSync(rest[0], `${JSON.stringify(config, null, 2)}\n`);
    for (const warning of warnings) console.log(`::warning::${warning}`);
    console.log(warnings.length ? `${warnings.length} binding(s) left out` : 'every Durable Object binding kept');
    return;
  }
  throw new Error(
    'Usage: hyperdrive.mjs check|upsert [--repoint] <config>=<role>:<PASSWORD_ENV> ... | fill <wrangler.json[c]> [<out.json>] | limit <max_connections> <reserved> | drop-undeployed|missing-classes <wrangler.json> | missing-queues <wrangler.json[c]> ...',
  );
}

if (import.meta.main) {
  main(process.argv.slice(2), process.env).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
