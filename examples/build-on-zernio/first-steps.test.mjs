// Runs the example against a small fake of Zernio's API v2: made-up data, no key, no account.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./first-steps.mjs', import.meta.url));
const KEY = 'a-made-up-key';
const CHANGE = {
  id: 'change1',
  object: 'ad_change',
  status: 'staged',
  diff: [{ field: 'status', before: 'active', after: 'paused', beforeAvailable: true }],
};

let server;
let calls;
/** `null` instead of an answer cuts the connection. */
let stagedAnswer;
let discardAnswer;

const refuse = (message) => [400, { error: { code: 'unknown_field', message } }];
const list = (data) => [200, { data, pagination: { nextCursor: null, hasMore: false }, meta: { stale: false, staleSince: null } }];
const DAY = 24 * 60 * 60 * 1000;

/** What is wrong with a query, by the specification: a field it does not know, a page over 100, a window over 366 days. */
function wrongQuery(query, known) {
  const unknown = Object.keys(query).find((name) => !known.includes(name));
  if (unknown) return unknown;
  if (query.limit !== undefined && !(/^\d+$/.test(query.limit) && query.limit >= 1 && query.limit <= 100)) return 'limit';
  if (query.fromDate !== undefined && !(/^\d{4}-\d{2}-\d{2}$/.test(query.fromDate) && Date.now() - Date.parse(query.fromDate) <= 366 * DAY))
    return 'fromDate';
  return null;
}

/** Answers the calls of the example with the parts of the API's specification that it uses, and refuses anything else. */
function answer({ method, path, query, body }) {
  const call = `${method} ${path}`;
  if (call === 'GET /ad-accounts') {
    const wrong = wrongQuery(query, ['limit', 'cursor', 'platform']);
    return wrong
      ? refuse(wrong)
      : list([
          { id: 'acc1', platform: 'google', name: 'Acme Bikes' },
          { id: 'acc2', platform: 'facebook', name: null },
        ]);
  }
  if (/^GET \/ad-accounts\/acc[12]\/campaigns$/.test(call)) {
    const wrong = wrongQuery(query, ['limit', 'cursor', 'fromDate', 'toDate', 'sort']) ?? (query.sort === 'spend-desc' ? null : 'sort');
    if (wrong) return refuse(wrong);
    return list(
      path.includes('acc2')
        ? []
        : [
            {
              id: 'camp1',
              campaignName: 'City bikes',
              status: 'active',
              currency: 'EUR',
              metrics: { spend: 120.5, clicks: 80, conversions: 4 },
            },
          ],
    );
  }
  if (call === 'PATCH /campaigns/camp1' && JSON.stringify(query) === '{"stage":"true"}' && JSON.stringify(body) === '{"status":"paused"}')
    return stagedAnswer;
  if (call === 'DELETE /ads/changes/change1') return discardAnswer;
  return [404, { error: { code: 'not_found', message: 'No such call in the fake' } }];
}

beforeEach(async () => {
  calls = [];
  stagedAnswer = [202, CHANGE];
  discardAnswer = [204];
  server = createServer(async (request, response) => {
    let text = '';
    for await (const part of request) text += part;
    const url = new URL(request.url, 'http://fake');
    const call = {
      method: request.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      body: text ? JSON.parse(text) : undefined,
    };
    calls.push(`${call.method} ${call.path}`);
    const reply =
      request.headers.authorization === `Bearer ${KEY}`
        ? answer(call)
        : [401, { error: { code: 'invalid_credentials', message: 'Bad key' } }];
    if (reply === null) return request.socket.destroy();
    const [status, body] = reply;
    response.writeHead(status, { 'Content-Type': 'application/json' }).end(body && JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
});
afterEach(() => new Promise((resolve) => server.close(resolve)));

async function run(args, key = KEY) {
  const child = spawn('node', [SCRIPT, ...args], {
    env: { PATH: process.env.PATH, ZERNIO_API_KEY: key, ZERNIO_API_URL: `http://127.0.0.1:${server.address().port}` },
  });
  let output = '';
  child.stdout.on('data', (data) => {
    output += data;
  });
  child.stderr.on('data', (data) => {
    output += data;
  });
  const status = await new Promise((resolve) => child.on('close', resolve));
  return { status, output };
}

test('shows the ad accounts and the campaigns that spent the most', async () => {
  const { status, output } = await run([]);

  assert.equal(status, 0, output);
  assert.match(output, /acc1 {2}google {2}Acme Bikes/);
  assert.match(output, /camp1 {2}City bikes \(active\): 120\.5 EUR, 80 clicks, 4 conversions/);
  assert.deepEqual(calls, ['GET /ad-accounts', 'GET /ad-accounts/acc1/campaigns']);
});

test('reads the ad account that you name', async () => {
  const { status, output } = await run(['acc2']);

  assert.equal(status, 0, output);
  assert.match(output, /none spent in this time/);
});

test('stages a pause, shows it and discards it, and never confirms', async () => {
  const { status, output } = await run(['--stage', 'camp1']);

  assert.equal(status, 0, output);
  assert.match(output, /status: "active" -> "paused"/);
  assert.match(output, /Discarded change1/);
  assert.deepEqual(calls, ['PATCH /campaigns/camp1', 'DELETE /ads/changes/change1']);
});

test('stops when the answer is not a staged change', async () => {
  for (const body of [
    { id: 'camp1', status: 'paused' },
    { ...CHANGE, status: 'confirmed' },
  ]) {
    stagedAnswer = [200, body];
    const { status, output } = await run(['--stage', 'camp1']);
    assert.equal(status, 1);
    assert.match(output, /did not stage the change/);
  }
});

test('says that a change can still be staged when the discard fails', async () => {
  for (const reply of [[500, { error: { code: 'internal_error', message: 'Try again' } }], null]) {
    discardAnswer = reply;
    const { status, output } = await run(['--stage', 'camp1']);
    assert.equal(status, 1);
    assert.match(output, /change1 may still be staged.*\n?.*DELETE \/ads\/changes\/change1/);
    assert.doesNotMatch(output, /Discarded/);
  }
});

test('says that a change may be staged when the answer is lost, and not when Zernio refuses it', async () => {
  for (const reply of [null, [202], [500, { error: { code: 'internal_error', message: 'Try again' } }]]) {
    stagedAnswer = reply;
    const { status, output } = await run(['--stage', 'camp1']);
    assert.equal(status, 1);
    assert.match(output, /may be staged\. Look for it with GET \/ads\/changes/);
  }
  stagedAnswer = [409, { error: { code: 'invalid_resource_state', message: 'No' } }];
  const { output } = await run(['--stage', 'camp1']);
  assert.match(output, /409 invalid_resource_state/);
  assert.doesNotMatch(output, /may be staged/);
});

test('says what is wrong with the key', async () => {
  const refused = await run([], 'wrong');
  assert.equal(refused.status, 1);
  assert.match(refused.output, /401 invalid_credentials Bad key/);

  const missing = await run([], '');
  assert.equal(missing.status, 1);
  assert.match(missing.output, /Set ZERNIO_API_KEY/);
});
