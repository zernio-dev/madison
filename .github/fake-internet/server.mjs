/**
 * The Internet that the two Workers of the hosted Madison see in the browser suite of cloud chats (e2e/cloud-chat): one HTTPS server
 * that answers under the real names of what they call. The Workers' process has a hosts file of its own that points these names here
 * (e2e/cloud-chat/start.sh), and trusts the certificate that the suite makes, so Madison's code runs as in the cloud, with no switch
 * for tests, and no call reaches a real provider.
 *
 * - `gateway.ai.cloudflare.com` (AI Gateway): takes a call with the gateway token and a model key, and passes it to the fake model.
 * - `<account>.r2.cloudflarestorage.com` (R2 over S3, the sandbox's brain mount): takes a request signed with the suite's R2 key, signs
 *   it again, and passes it to the S3 endpoint of the local R2 of `wrangler dev`: the bucket that the app writes.
 * - `cloudflare-dns.com` (DNS over HTTPS, web_fetch's check of a name): the names of `DNS` below, and no other.
 * - `api.anthropic.com` and `generativelanguage.googleapis.com` (the check of a typed key): the fake model.
 * - `zernio.com`, `api.zernio.com` and `mcp.zernio.com`: the fake Zernio.
 * - `shop.example`: a small page for web_fetch.
 *
 *   node .github/fake-internet/server.mjs names    # the names it answers, one a line (for the certificate and the hosts file)
 *   HOST=127.77.0.3 CERT=... KEY=... ACCOUNT_ID=... GATEWAY_TOKEN=... R2_ACCESS_KEY_ID=... R2_SECRET_ACCESS_KEY=... \
 *     R2_LOCAL=http://127.0.0.1:3100 node .github/fake-internet/server.mjs
 */
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:https';

const env = process.env;
const ACCOUNT_ID = env.ACCOUNT_ID ?? '';
const FAKE_MODEL = env.FAKE_MODEL_URL ?? 'http://127.0.0.1:4020';
const FAKE_ZERNIO = env.FAKE_ZERNIO_URL ?? 'http://127.0.0.1:4010';
/** Where `wrangler dev` serves the S3 API of its local R2 buckets. */
const LOCAL_S3 = '/cdn-cgi/local/r2/s3';

/** What DNS over HTTPS says: a public address for the page, and a private one for a name that must be refused. */
const DNS = { 'shop.example': '93.184.215.14', 'inside.example': '10.0.0.5' };
const PAGE = `<!doctype html><html><head><title>Example Shop</title></head><body>
<h1>Example Shop</h1><p>The autumn sale ends on Sunday: 20% off every lamp.</p></body></html>`;

const json = (response, status, body, type = 'application/json') =>
  response.writeHead(status, { 'content-type': type }).end(JSON.stringify(body));

/** Passes the request on, its body and the answer streamed. `headers` replaces the ones of the same name. */
function pass(request, response, origin, path, headers = {}) {
  const url = new URL(origin);
  const upstream = httpRequest(
    { host: url.hostname, port: url.port, method: request.method, path, headers: { ...request.headers, host: url.host, ...headers } },
    (answer) => {
      response.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(response);
    },
  );
  upstream.on('error', (error) => {
    console.log(`upstream ${url.host}: ${error.message}`);
    if (response.headersSent) response.destroy();
    else json(response, 502, { error: 'fake_upstream' });
  });
  request.pipe(upstream);
}

/** The providers that the fake model answers for: the header of the key, and how a key starts. */
const KEYS = { anthropic: { header: 'x-api-key', start: 'sk-ant-' }, 'google-ai-studio': { header: 'x-goog-api-key', start: 'AIza' } };

/** AI Gateway: `/v1/<account>/<gateway>/<provider>/<the provider's own path>`. */
function gateway(request, response, url) {
  const [, account, provider, path] = /^\/v1\/([^/]+)\/madison\/([a-z-]+)(\/.*)$/.exec(url.pathname) ?? [];
  if (account !== ACCOUNT_ID || !(provider in KEYS)) return json(response, 404, { error: 'no such gateway' });
  if (request.headers['cf-aig-authorization'] !== `Bearer ${env.GATEWAY_TOKEN}`) return json(response, 401, { error: 'gateway token' });
  // The sandbox's placeholder key must never come this far: the hook puts the workspace's own in its place.
  const { header, start } = KEYS[provider];
  if (!String(request.headers[header] ?? '').startsWith(start)) return json(response, 401, { error: 'no workspace key' });
  return pass(request, response, FAKE_MODEL, `${path}${url.search}`);
}

const hmac = (key, text) => createHmac('sha256', key).update(text).digest();
const uriEncode = (text) => encodeURIComponent(text).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

/** The request's headers for another host and path, signed as AWS Signature Version 4 with the body left out of the signature. */
export function signS3({ method, host, pathname, searchParams, accessKeyId, secretAccessKey, now = new Date() }) {
  const date = now.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const scope = `${date.slice(0, 8)}/auto/s3/aws4_request`;
  const signed = { host, 'x-amz-content-sha256': 'UNSIGNED-PAYLOAD', 'x-amz-date': date };
  const names = Object.keys(signed).join(';');
  const query = [...searchParams]
    .map(([name, value]) => [uriEncode(name), uriEncode(value)])
    .sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : 1) : a < b ? -1 : 1))
    .map((pair) => pair.join('='))
    .join('&');
  const lines = Object.entries(signed).map(([name, value]) => `${name}:${value}\n`);
  const canonical = [method, pathname, query, lines.join(''), names, 'UNSIGNED-PAYLOAD'].join('\n');
  const text = ['AWS4-HMAC-SHA256', date, scope, createHash('sha256').update(canonical).digest('hex')].join('\n');
  const key = ['auto', 's3', 'aws4_request'].reduce(hmac, hmac(`AWS4${secretAccessKey}`, date.slice(0, 8)));
  const signature = createHmac('sha256', key).update(text).digest('hex');
  return {
    ...signed,
    authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${names}, Signature=${signature}`,
  };
}

/** R2 over S3: a request that the Worker signed with the suite's key goes on to the local bucket, signed for its other address. */
function r2(request, response, url) {
  if (!String(request.headers.authorization ?? '').includes(`Credential=${env.R2_ACCESS_KEY_ID}/`))
    return json(response, 403, { error: 'not the R2 key' });
  const local = new URL(env.R2_LOCAL);
  const pathname = `${LOCAL_S3}${url.pathname}`;
  const headers = signS3({
    method: request.method,
    host: local.host,
    pathname,
    searchParams: url.searchParams,
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY,
  });
  return pass(request, response, local.origin, `${pathname}${url.search}`, headers);
}

function dns(response, url) {
  const name = url.searchParams.get('name') ?? '';
  const address = url.searchParams.get('type') === 'A' ? DNS[name] : undefined;
  const Answer = address ? [{ name, type: 1, TTL: 60, data: address }] : [];
  return json(response, 200, { Status: name in DNS ? 0 : 3, Answer }, 'application/dns-json');
}

const SITES = {
  'gateway.ai.cloudflare.com': gateway,
  [`${ACCOUNT_ID}.r2.cloudflarestorage.com`]: r2,
  'cloudflare-dns.com': (_request, response, url) => dns(response, url),
  'api.anthropic.com': (request, response, url) => pass(request, response, FAKE_MODEL, `${url.pathname}${url.search}`),
  'generativelanguage.googleapis.com': (request, response, url) => pass(request, response, FAKE_MODEL, `${url.pathname}${url.search}`),
  'zernio.com': (request, response, url) => pass(request, response, FAKE_ZERNIO, `${url.pathname}${url.search}`),
  'api.zernio.com': (request, response, url) => pass(request, response, FAKE_ZERNIO, `${url.pathname}${url.search}`),
  'mcp.zernio.com': (request, response, url) => pass(request, response, FAKE_ZERNIO, `${url.pathname}${url.search}`),
  'shop.example': (_request, response) => response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE),
};

if (import.meta.main) {
  if (!ACCOUNT_ID) throw new Error('ACCOUNT_ID is not set');
  if (process.argv[2] === 'names') console.log(Object.keys(SITES).join('\n'));
  else
    createServer({ cert: readFileSync(env.CERT), key: readFileSync(env.KEY) }, (request, response) => {
      const host = (request.headers.host ?? '').split(':')[0];
      const url = new URL(request.url ?? '/', `https://${host}`);
      response.on('finish', () => console.log(`${response.statusCode} ${request.method} ${host}${url.pathname}`));
      const site = SITES[host];
      return site ? site(request, response, url) : json(response, 404, { error: 'not on this Internet' });
    }).listen(Number(env.PORT ?? 443), env.HOST ?? '127.0.0.1', () => console.log(`Fake Internet on ${env.HOST}`));
}
