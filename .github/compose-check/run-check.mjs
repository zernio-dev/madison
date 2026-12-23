/**
 * The "Run check" part of the compose check: signs in to the web app of a running compose.yaml as chat.mjs does, presses the
 * button through the route that it calls (POST /api/sweep, which asks the scheduler's POST /sweep with CRON_SECRET), and
 * waits until the database has the sweep that it started. Then the agent's container must not be able to start a sweep.
 */
import { execFileSync } from 'node:child_process';

const WEB = `http://127.0.0.1:${process.env.MADISON_PORT ?? 3000}`;
const KEY = process.env.FAKE_ZERNIO_KEY;
if (!KEY) throw new Error('FAKE_ZERNIO_KEY is not set');
const WAIT_MS = 3 * 60_000;
const compose = (...args) => execFileSync('docker', ['compose', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const sql = (query) => compose('exec', '-T', 'postgres', 'psql', '-U', 'madison', '-d', 'madison', '-tAc', query).trim();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fail = (message) => {
  console.log(`::error::${message}`);
  process.exit(1);
};

const signedIn = await fetch(`${WEB}/api/auth/sign-in/local`, {
  method: 'POST',
  headers: { origin: WEB, 'content-type': 'application/json' },
  body: JSON.stringify({ key: KEY }),
});
if (signedIn.status !== 200) fail(`Sign-in answered ${signedIn.status}`);
const cookie = signedIn.headers
  .getSetCookie()
  .map((line) => line.split(';')[0])
  .join('; ');

const manual = () => Number(sql("select count(*) from madison_sweeps where trigger = 'manual'"));
const before = manual();
// The scheduler's own timer may be in the middle of an hourly sweep: the answer is then that sweep (`since`), and the button is pressed again.
let answered;
for (const end = Date.now() + WAIT_MS; Date.now() < end; await sleep(5_000)) {
  const response = await fetch(`${WEB}/api/sweep`, {
    method: 'POST',
    headers: { origin: WEB, cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'hourly' }),
  });
  const text = await response.text();
  console.log(`Run check answered ${response.status}: ${text.slice(0, 300)}`);
  if (response.status !== 409 && !(response.ok && 'since' in JSON.parse(text))) {
    answered = { status: response.status, text };
    break;
  }
}
if (answered?.status !== 200)
  fail(`Run check did not work: ${answered ? `${answered.status} ${answered.text.slice(0, 300)}` : 'a sweep was running for 3 minutes'}`);
const body = JSON.parse(answered.text);
// 'checks-not-set-up' is an ended sweep that says the rules of Madison are not made yet, which they are not in this check.
if (!['ok', 'checks-not-set-up'].includes(body.status)) fail(`The sweep of Run check ended as ${body.status}`);

let after = before;
for (const end = Date.now() + WAIT_MS; Date.now() < end && after <= before; await sleep(2_000)) after = manual();
if (after <= before) fail('Run check made no manual sweep in the database');
const notOk = sql("select count(*) from madison_sweeps where trigger = 'manual' and status <> 'ok'");
if (notOk !== '0') fail(`${notOk} manual sweeps did not end as ok in the database`);
console.log(`ok   Run check made ${after - before} manual sweeps of the scheduler in compose`);

// The agent shares the network of the scheduler, and must not have what it takes to use it.
const fromAgent = (headers) =>
  compose(
    'exec',
    '-T',
    'agent',
    'node',
    '-e',
    `
  fetch('http://scheduler:8788/sweep', { method: 'POST', headers: ${JSON.stringify(headers)}, body: '{"kind":"hourly"}' })
    .then((r) => console.log(r.status), () => console.log('unreachable'))`,
  ).trim();
const noSecret = fromAgent({ 'content-type': 'application/json' });
const wrongSecret = fromAgent({ 'content-type': 'application/json', authorization: 'Bearer wrong' });
if (noSecret !== '401' || wrongSecret !== '401') fail(`The agent got ${noSecret} and ${wrongSecret} from the scheduler, not 401 and 401`);
if (compose('exec', '-T', 'agent', 'env').includes('CRON_SECRET')) fail('The agent has CRON_SECRET');
if (manual() !== after) fail('A request of the agent started a sweep');
console.log('ok   the agent cannot start a sweep');
