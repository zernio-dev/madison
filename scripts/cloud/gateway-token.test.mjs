import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkGatewayToken, gatewayName } from './gateway-token.mjs';

const TOKEN = 'made-up-gateway-token';
const ACCOUNT = 'a'.repeat(31) + '1';

/** The check on this answer of the gateway, and the calls that it made. */
async function check(answer, token = TOKEN, accountId = ACCOUNT) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, headers: init.headers, redirect: init.redirect });
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const said = await checkGatewayToken({ token, accountId, gateway: 'madison', fetch });
  assert.ok(!said.line.includes(ACCOUNT), 'the line names the account');
  assert.ok(!said.line.includes(TOKEN), 'the line holds the token');
  return { ...said, calls };
}

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const gatewayError = (status, message) => json(status, { success: false, name: 'AiGatewayError', internalCode: 2009, message });

test("the gateway's own Unauthorized is a refused token, and the line says what to do", async () => {
  const { code, line, calls } = await check(gatewayError(401, 'Unauthorized'));
  assert.equal(code, 1);
  assert.match(line, /^AI_GATEWAY_TOKEN is not accepted by the gateway "madison".*"AI Gateway: Run"/);
  assert.equal(calls[0].url, `https://gateway.ai.cloudflare.com/v1/${ACCOUNT}/madison/anthropic/v1/models`);
  assert.equal(calls[0].headers['cf-aig-authorization'], `Bearer ${TOKEN}`);
  assert.equal(calls[0].headers['cf-aig-collect-log-payload'], 'false');
  assert.equal(calls[0].headers['x-api-key'], undefined);
  assert.equal(calls[0].redirect, 'manual');
});

test('an answer that came after the check of the token says that it is accepted', async () => {
  const missingKey = { type: 'error', error: { type: 'authentication_error', message: 'x-api-key header is required' } };
  for (const answer of [json(401, missingKey), json(200, { data: [] }), gatewayError(401, 'Credential error: rejected by the provider')])
    assert.equal((await check(answer)).code, 0);
});

test('no answer, a redirect, and a busy or broken gateway are not known: neither accepted nor refused', async () => {
  const redirect = new Response(null, { status: 302, headers: { location: 'https://example.com/' } });
  for (const answer of [
    new Error(`fetch failed: ${ACCOUNT} ${TOKEN}`),
    new Response('<html>', { status: 502 }),
    gatewayError(429, 'Rate limited'),
    redirect,
  ])
    assert.equal((await check(answer)).code, 2);
});

test('no good account id is not known, with no call', async () => {
  for (const accountId of ['', `${ACCOUNT}\n`, 'an-account']) {
    const { code, calls } = await check(json(200, {}), TOKEN, accountId);
    assert.equal(code, 2);
    assert.deepEqual(calls, []);
  }
});

test('no token, and a token with a space or a line end, are said with no call', async () => {
  for (const [token, words] of [
    ['', /is not set/],
    [`${TOKEN}\n`, /a space or a line end/],
    [` ${TOKEN}`, /a space or a line end/],
  ]) {
    const { code, line, calls } = await check(json(200, {}), token);
    assert.equal(code, 1);
    assert.match(line, words);
    assert.deepEqual(calls, []);
  }
});

test("the gateway is the one of the workspace Worker's config", () => {
  assert.equal(gatewayName(), 'madison');
  assert.throws(() => gatewayName('{}'), /no AI_GATEWAY_NAME/);
});
