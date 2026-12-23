#!/usr/bin/env node
// After a deploy: Madison's Workers have no public address on workers.dev, only the app's own domain (cloud-deploy.yml).
//
//   node .github/ci/workers-dev-off.mjs <worker name> ...
//
// Reads CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID. It changes nothing. It never prints the address: its middle part names
// the account.
import { cloudflareApi } from '../../scripts/cloud/hyperdrive.mjs';

/**
 * Cloudflare's own setting of each Worker (an error when an address is on), and then a request to the old address: a warning
 * when the app still answers there after `tries`, because Cloudflare does not say how long a switched-off address lives.
 */
export async function checkWorkersDevOff(
  api,
  names,
  { fetchImpl = fetch, tries = 10, wait = () => new Promise((done) => setTimeout(done, 6000)) } = {},
) {
  const lines = [];
  const off = [];
  for (const name of names) {
    let setting;
    try {
      setting = await readAgain(() => api('GET', `/workers/scripts/${name}/subdomain`), wait);
    } catch (error) {
      if (error.status !== 404) throw new Error(`The workers.dev setting of ${name} could not be read: ${error.message}`);
      lines.push(`${name}: not deployed`);
      continue;
    }
    // Both must be a clear "no": an answer without them proves nothing.
    if (typeof setting?.enabled !== 'boolean' || typeof setting.previews_enabled !== 'boolean')
      throw new Error(`Cloudflare did not say whether ${name} has a workers.dev address`);
    if (setting.enabled || setting.previews_enabled)
      throw new Error(`${name} has a workers.dev address: set "workers_dev" and "preview_urls" to false in its wrangler.jsonc`);
    off.push(name);
    lines.push(`${name}: workers.dev and preview addresses are off`);
  }
  let account;
  try {
    account = (await readAgain(() => api('GET', '/workers/subdomain'), wait))?.subdomain;
  } catch {
    // The token may not read it, or the account has none.
  }
  if (!account) return [...lines, 'the old addresses were not asked: the name of the account on workers.dev could not be read'];
  for (const name of off) {
    let answers = true;
    for (let attempt = 1; answers && attempt <= tries; attempt++) {
      if (attempt > 1) await wait();
      answers = await isMadison(fetchImpl, `https://${name}.${account}.workers.dev/api/health`);
    }
    lines.push(
      answers
        ? `::warning::${name} still answers as Madison at its old address: look again later`
        : `${name}: the old address does not answer as Madison`,
    );
  }
  return lines;
}

/**
 * `fetch` with a time limit for the whole answer: an API that takes the request and stays silent would hold each read for five
 * minutes. The body is read here, so an answer that stops in the middle is an error, and is asked again.
 */
export function limited(ms) {
  return async (url, init) => {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(ms) });
    return new Response(await response.arrayBuffer(), { status: response.status });
  };
}

/** A read of Cloudflare's API, up to three times: a short failure there must not turn a good deploy red. */
async function readAgain(read, wait) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      // No status: the request itself failed.
      const mayPass = error.status === undefined || error.status === 429 || error.status >= 500;
      if (!mayPass || attempt === 3) throw error;
      await wait();
    }
  }
}

/** Whether the app itself answers there (`/api/health`): Cloudflare's own page, an error and no answer are a no. */
async function isMadison(fetchImpl, url) {
  try {
    const response = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    return response.status === 200 && (await response.json())?.status === 'ok';
  } catch {
    return false;
  }
}

if (import.meta.main) {
  const names = process.argv.slice(2);
  const { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: accountId } = process.env;
  try {
    const api = cloudflareApi({ token, accountId, fetchImpl: limited(15_000) });
    if (!names.length) throw new Error('Usage: workers-dev-off.mjs <worker name> ...');
    console.log((await checkWorkersDevOff(api, names)).join('\n'));
  } catch (error) {
    console.log(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
