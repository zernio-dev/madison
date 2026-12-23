/**
 * A stand-in for Google's token endpoint and Cloudflare's Turnstile siteverify, for the browser suite of a hosted Madison
 * (e2e/tests/15-cloud-sign-in.spec.ts). The web app of that test reaches it under the real names, `oauth2.googleapis.com` and
 * `challenges.cloudflare.com`, through network aliases of the suite's compose file, over HTTPS with a certificate that only that
 * container trusts (NODE_EXTRA_CA_CERTS). So Madison's code runs as it does against Google and Cloudflare, with no switch for tests.
 *
 * - `POST /token` (Google): the code is `person.<base64url JSON of the id token's claims>`, which the suite's stand-in for Google's
 *   consent page puts in the callback. It answers an id token with those claims. The signature is not checked: better-auth reads
 *   the id token that the token endpoint answers over TLS.
 * - `POST /turnstile/v0/siteverify` (Cloudflare): success for Cloudflare's dummy token of its test site keys, with the secret of
 *   TURNSTILE_SECRET_KEY.
 * - `GET /health` on HEALTH_PORT (8080), over plain HTTP.
 * HOST is the address of the HTTPS server (all of them if not set).
 *
 *   CERT=/certs/server.pem KEY=/certs/server-key.pem TURNSTILE_SECRET_KEY=... node .github/fake-google/server.mjs
 */
import { readFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:https';

const CLIENT_ID = process.env.GOOGLE_CLIENT_ID ?? '';
const CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET ?? '';
const TURNSTILE_SECRET = process.env.TURNSTILE_SECRET_KEY ?? '';
/** What Turnstile's widget gives with one of Cloudflare's test site keys. */
const DUMMY_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';

const base64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const json = (response, status, body) => {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
};
const readBody = (request) =>
  new Promise((resolve) => {
    let text = '';
    request.on('data', (chunk) => (text += chunk));
    request.on('end', () => resolve(text));
  });

async function handle(request, response) {
  const host = (request.headers.host ?? '').split(':')[0];
  const text = await readBody(request);
  console.log(`${request.method} ${host}${request.url}`);
  if (request.method === 'POST' && host === 'challenges.cloudflare.com' && request.url === '/turnstile/v0/siteverify') {
    const { secret, response: token } = JSON.parse(text || '{}');
    const success = Boolean(TURNSTILE_SECRET) && secret === TURNSTILE_SECRET && token === DUMMY_TOKEN;
    return json(response, 200, {
      success,
      hostname: '127.0.0.1',
      action: 'sign-in',
      'error-codes': success ? [] : ['invalid-input-response'],
    });
  }
  if (request.method === 'POST' && host === 'oauth2.googleapis.com' && request.url === '/token') {
    const form = new URLSearchParams(text);
    if (form.get('client_id') !== CLIENT_ID || form.get('client_secret') !== CLIENT_SECRET)
      return json(response, 401, { error: 'invalid_client' });
    const code = form.get('code') ?? '';
    if (!code.startsWith('person.') || !form.get('code_verifier')) return json(response, 400, { error: 'invalid_grant' });
    const claims = JSON.parse(Buffer.from(code.slice('person.'.length), 'base64url').toString('utf8'));
    const now = Math.floor(Date.now() / 1000);
    const idToken = `${base64url({ alg: 'RS256', kid: 'fake' })}.${base64url({ iss: 'https://accounts.google.com', aud: CLIENT_ID, iat: now, exp: now + 3600, ...claims })}.fake`;
    return json(response, 200, {
      access_token: 'fake-access',
      id_token: idToken,
      token_type: 'Bearer',
      expires_in: 3599,
      scope: 'openid email profile',
    });
  }
  json(response, 404, { error: 'not_found' });
}

createServer({ cert: readFileSync(process.env.CERT), key: readFileSync(process.env.KEY) }, (request, response) => {
  handle(request, response).catch(() => json(response, 500, { error: 'fake_failed' }));
}).listen(Number(process.env.PORT ?? 443), process.env.HOST ?? '0.0.0.0');

createHttpServer((request, response) => json(response, request.url === '/health' ? 200 : 404, {})).listen(
  Number(process.env.HEALTH_PORT ?? 8080),
  '0.0.0.0',
);
