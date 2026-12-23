/**
 * Registers the hosted Madison at Zernio, once, for "Log in with Zernio", and stores the client as two secrets of the deploy's
 * GitHub environment. A person runs it, in a clone of this repository, signed in to `gh` with the right to set the secrets:
 *
 *   node scripts/cloud/zernio-client.mjs [--environment production] [--replace]
 *
 * It says what it is about to do and asks once. It prints no secret and writes none to a file. It changes nothing in the live app: the
 * next deploy brings the secrets to the Workers, and MADISON_SIGN_IN (apps/web/wrangler.jsonc) decides who signs people in.
 *
 * Safe to run twice. What was registered is kept in the environment's variable ZERNIO_LOGIN_CLIENT (id, addresses, rights: nothing
 * secret), and a second run finds it, checks it and makes no other. `--replace` makes a new client all the same: every workspace must
 * then connect Zernio again. When a step fails, or the person presses Ctrl-C, it takes back what this run did, the registration too.
 */
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';

const TIMEOUT_MS = 20_000;
const NAME = 'Madison';
/** All that a workspace's login may ask for: ZERNIO_LOGIN_SCOPES of packages/core/madison/zernio-login/client.ts (a test compares them). */
export const SCOPES = 'accounts:read accounts:write ads:read ads:write email';
/** The sign-in's way back (better-auth), and the one of "Connect Zernio" in Settings (apps/web/libs/setup/zernio-connect.ts). */
export const CALLBACKS = ['/api/auth/callback/zernio', '/api/settings/zernio-login/callback'];
const ID = 'ZERNIO_LOGIN_CLIENT_ID';
const SECRET = 'ZERNIO_LOGIN_CLIENT_SECRET';
const RECORD = 'ZERNIO_LOGIN_CLIENT';

const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const words = (scope) => String(scope).split(' ').filter(Boolean);

class Stop extends Error {}

/** `gh` with the value on its standard input, never in its arguments. Its own words are shown only when it says why it failed. */
export function ghWith(run = spawnSync) {
  return (args, input) => {
    const { status, stdout, stderr, error } = run('gh', args, { input, encoding: 'utf8' });
    if (error || status !== 0) throw new Stop(`gh ${args.slice(0, 2).join(' ')} failed: ${(error?.message ?? stderr).trim()}`);
    return stdout.trim();
  };
}

function readRecord(text) {
  try {
    const record = JSON.parse(text);
    return typeof record?.id === 'string' && Array.isArray(record.callbacks) && typeof record.scope === 'string' ? record : null;
  } catch {
    return null;
  }
}

/**
 * Whether Zernio takes this id and secret: a code that nobody has gets "invalid_grant" from the client's own check, and a wrong id or
 * secret gets "invalid_client".
 */
async function clientWorks({ zernioUrl, id, secret, redirectUri, fetch }) {
  const response = await fetch(new URL('/api/oauth/token', zernioUrl), {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: `Basic ${Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString('base64')}`,
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: 'madison-check-no-such-code',
      redirect_uri: redirectUri,
      code_verifier: 'madison-check-no-such-verifier-0123456789-0123456789',
    }).toString(),
  });
  const body = await response.json().catch(() => null);
  return body?.error === 'invalid_grant';
}

async function register({ zernioUrl, callbacks, fetch }) {
  const asked = fetch(new URL('/api/oauth/register', zernioUrl), {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: NAME,
      redirect_uris: callbacks,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'client_secret_basic',
      scope: SCOPES,
    }),
  });
  const response = await asked.catch(() => {
    throw new Stop(`Zernio did not answer. It may have registered a client "${NAME}" that nobody uses. Nothing was changed on GitHub.`);
  });
  // The body of a refusal has no secret, but it is not needed: the status says enough.
  if (response.status !== 201) throw new Stop(`Zernio did not register the client: it answered ${response.status}. Nothing was changed.`);
  const made = await response.json();
  if (!made?.client_id || !made.client_secret) throw new Stop('Zernio answered without a client. Nothing was stored.');
  return made;
}

/** Takes the registration back at Zernio. True when Zernio confirmed it. */
async function unregister({ zernioUrl, made, fetch }) {
  if (!made.registration_access_token) return false;
  try {
    const response = await fetch(new URL(`/api/oauth/register/${encodeURIComponent(made.client_id)}`, zernioUrl), {
      method: 'DELETE',
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { Authorization: `Bearer ${made.registration_access_token}` },
    });
    return response.status === 204;
  } catch {
    return false;
  }
}

/**
 * The whole run. Gives the exit code: 0 done, or found and good; 1 stopped. `gh(args, input)`, `ask(question)`, `say(line)` and `fetch`
 * come from outside, so a test needs neither GitHub nor Zernio. `stopped()`: the person pressed Ctrl-C after the yes.
 */
export async function run({
  environment = 'production',
  replace = false,
  zernioUrl = 'https://zernio.com',
  gh,
  ask,
  say,
  fetch,
  stopped = () => false,
}) {
  const goOn = () => {
    if (stopped()) throw new Stop('you stopped it');
  };
  try {
    const repo = gh(['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']);
    const at = ['--env', environment, '--repo', repo];
    const variables = JSON.parse(gh(['variable', 'list', ...at, '--json', 'name,value']));
    const secrets = JSON.parse(gh(['secret', 'list', ...at, '--json', 'name'])).map(({ name }) => name);
    const valueOf = (name) => variables.find((one) => one.name === name)?.value;
    const cloudUrl = valueOf('CLOUD_URL');
    if (!cloudUrl?.startsWith('https://'))
      throw new Stop(`The environment ${environment} of ${repo} has no CLOUD_URL. Nothing was changed.`);
    const callbacks = CALLBACKS.map((path) => new URL(path, cloudUrl).toString());
    const earlier = readRecord(valueOf(RECORD) ?? '');
    const has = { id: secrets.includes(ID), secret: secrets.includes(SECRET) };

    if (earlier && !replace) {
      const wrong = [
        !has.id && `the secret ${ID} is missing`,
        !has.secret && `the secret ${SECRET} is missing`,
        !same(earlier.callbacks, callbacks) && 'it has other addresses to come back to',
        !same(words(earlier.scope), words(SCOPES)) && 'it has other rights',
      ].filter(Boolean);
      say(`Found an earlier registration: client ${earlier.id}, made on ${earlier.at}. This run makes no second one.`);
      if (wrong.length === 0) {
        say('Both secrets are set, and its addresses and rights are the right ones. There is nothing to do.');
        return 0;
      }
      say(`It is not complete: ${wrong.join('; ')}. Run it again with --replace to make a new one.`);
      return 1;
    }
    if (!earlier && (has.id || has.secret) && !replace) {
      say(
        `${environment} has ${[has.id && ID, has.secret && SECRET].filter(Boolean).join(' and ')}, but no note of a registration (${RECORD}).`,
      );
      say('Nothing was changed. If no workspace is connected with Zernio yet, run it again with --replace.');
      return 1;
    }

    say(`This registers "${NAME}" as an app at ${zernioUrl}, for the environment ${environment} of ${repo}:`);
    for (const callback of callbacks) say(`  people come back to ${callback}`);
    say(`  it may ask people for: ${SCOPES}`);
    say(`Then it stores the client as the secrets ${ID} and ${SECRET} there, and a note without secrets as the variable ${RECORD}.`);
    say('It does not change the live app, and nobody signs in differently after it.');
    if (earlier || has.id || has.secret) {
      say('It REPLACES the client that is there: every workspace that is connected must connect Zernio again.');
      say('If it stops halfway, the earlier client is gone too: run it again until it says "Done", before the next deploy.');
    }
    if (!/^y(es)?$/i.test((await ask('Go on? [y/N] ')).trim())) {
      say('Stopped. Nothing was changed.');
      return 1;
    }

    const made = await register({ zernioUrl, callbacks, fetch });
    say(`1/4 Registered at Zernio: client ${made.client_id}.`);
    const stored = [];
    try {
      goOn();
      if (!same(made.redirect_uris ?? [], callbacks) || !same(words(made.scope), words(SCOPES)))
        throw new Stop('Zernio registered other addresses or other rights than asked');
      if (!(await clientWorks({ zernioUrl, id: made.client_id, secret: made.client_secret, redirectUri: callbacks[0], fetch })))
        throw new Stop('Zernio does not take the new client');
      say('2/4 Zernio takes the client, with the right addresses and rights.');
      for (const [name, value] of [
        [ID, made.client_id],
        [SECRET, made.client_secret],
      ]) {
        goOn();
        stored.push(name);
        gh(['secret', 'set', name, ...at], value);
      }
      say('3/4 Stored the two secrets.');
      goOn();
      const record = { id: made.client_id, at: new Date().toISOString().slice(0, 10), callbacks, scope: SCOPES };
      gh(['variable', 'set', RECORD, ...at], JSON.stringify(record));
      const now = JSON.parse(gh(['secret', 'list', ...at, '--json', 'name'])).map(({ name }) => name);
      if (!now.includes(ID) || !now.includes(SECRET)) throw new Stop('GitHub does not list both secrets');
      say('4/4 Checked: both secrets are set. Done.');
      say('Next: the deploy gives both secrets to the Workers. MADISON_SIGN_IN says who signs people in.');
      return 0;
    } catch (error) {
      say(`Stopped: ${error instanceof Stop ? error.message : 'an error that was not expected'}. Taking back what this run did.`);
      const gone = await unregister({ zernioUrl, made, fetch });
      say(
        gone
          ? '  The registration is deleted at Zernio.'
          : `  Zernio did not confirm the delete. Client ${made.client_id} stays there, unused.`,
      );
      // Secrets of a client that is gone are worth nothing: also in place of earlier ones, which GitHub does not give back.
      for (const name of stored) {
        try {
          gh(['secret', 'delete', name, ...at]);
          say(`  The secret ${name} is deleted.`);
        } catch {
          say(`  The secret ${name} may still be there: it is worth nothing. The next run needs --replace.`);
        }
      }
      if (stored.length > 0 && valueOf(RECORD) === undefined)
        try {
          gh(['variable', 'delete', RECORD, ...at]);
        } catch {
          // It was not written yet.
        }
      say('You can run it again.');
      return 1;
    }
  } catch (error) {
    say(error instanceof Stop ? error.message : 'Stopped: Zernio or GitHub gave no answer that can be read. Nothing was changed.');
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const known = args.every((arg, at) => arg === '--replace' || arg === '--environment' || args[at - 1] === '--environment');
  const environment = args.includes('--environment') ? args[args.indexOf('--environment') + 1] : undefined;
  if (!known || (args.includes('--environment') && !environment)) {
    console.error('Usage: node scripts/cloud/zernio-client.mjs [--environment production] [--replace]');
    process.exit(1);
  }
  // The first Ctrl-C after the yes ends the run between two steps, and what it did is taken back.
  let interrupted = false;
  const ask = async (question) => {
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    try {
      return await prompt.question(question);
    } finally {
      prompt.close();
      process.on('SIGINT', () => {
        interrupted = true;
        console.log('Stopping…');
      });
    }
  };
  process.exitCode = await run({
    environment,
    replace: args.includes('--replace'),
    gh: ghWith(),
    ask,
    say: console.log,
    fetch,
    stopped: () => interrupted,
  });
}
