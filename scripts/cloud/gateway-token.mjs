/**
 * Whether AI Gateway takes the hosted service's token: without it no cloud chat or job gets an answer from any model, and the workspace
 * Worker learns it only when a person asks. cloud-token-check.yml fails on it, and cloud-deploy.yml warns before it sends the token to
 * the Worker.
 *
 *   AI_GATEWAY_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... node scripts/cloud/gateway-token.mjs
 *
 * One read of Anthropic's model list through the gateway of infra/worker/wrangler.jsonc, with no provider key, so it costs nothing. The
 * gateway checks its own token first and says "Unauthorized": any other answer counts as accepted, so this finds a refused token and no
 * other fault of the gateway (smoke check 6 does). It prints one line, never the token, the account id or the answer. It ends with 0
 * (accepted), 1 (not accepted) or 2 (not known: no answer, a busy or broken gateway, or no good account id).
 */
import { readFileSync } from 'node:fs';

const TIMEOUT_MS = 20_000;
const FIX = 'make a Cloudflare API token with "AI Gateway: Run" on this account and store it as the secret AI_GATEWAY_TOKEN';

/** The gateway that the workspace Worker calls. */
export function gatewayName(config = readFileSync(new URL('../../infra/worker/wrangler.jsonc', import.meta.url), 'utf8')) {
  const name = /"AI_GATEWAY_NAME":\s*"([\w-]+)"/.exec(config)?.[1];
  if (!name) throw new Error('infra/worker/wrangler.jsonc has no AI_GATEWAY_NAME');
  return name;
}

/** What the token is worth: `code` is the exit code, `line` says it with no secret in it. */
export async function checkGatewayToken({ token, accountId, gateway, fetch = globalThis.fetch }) {
  if (!token) return { code: 1, line: `AI_GATEWAY_TOKEN is not set: ${FIX}` };
  // Said, not repaired: the deploy sends the secret to the Worker as it is.
  if (/\s/.test(token)) return { code: 1, line: 'AI_GATEWAY_TOKEN has a space or a line end in it: store it again without' };
  const unknown = (why) => ({ code: 2, line: `AI Gateway gave no answer that says if it takes AI_GATEWAY_TOKEN (${why}): not checked` });
  if (!/^[0-9a-f]{32}$/.test(accountId)) return unknown('CLOUDFLARE_ACCOUNT_ID is not an account id');
  let status;
  let body;
  try {
    const answer = await fetch(`https://gateway.ai.cloudflare.com/v1/${accountId}/${gateway}/anthropic/v1/models`, {
      headers: {
        'cf-aig-authorization': `Bearer ${token}`,
        'cf-aig-collect-log-payload': 'false',
        'anthropic-version': '2023-06-01',
      },
      // As the Worker: a redirect would take the token along.
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    status = answer.status;
    body = await answer.text();
  } catch {
    // Its message can hold the address, with the account id.
    return unknown('the call failed');
  }
  if (status < 200 || (status >= 300 && status < 400) || status === 429 || status >= 500) return unknown(`HTTP ${status}`);
  let error = null;
  try {
    error = JSON.parse(body);
  } catch {
    // Not JSON: not the gateway's refusal.
  }
  if (error?.name === 'AiGatewayError' && error.message === 'Unauthorized')
    return { code: 1, line: `AI_GATEWAY_TOKEN is not accepted by the gateway "${gateway}", so no cloud chat gets an answer: ${FIX}` };
  return { code: 0, line: `AI_GATEWAY_TOKEN is accepted by the gateway "${gateway}"` };
}

if (import.meta.main) {
  const { AI_GATEWAY_TOKEN: token = '', CLOUDFLARE_ACCOUNT_ID: accountId = '' } = process.env;
  const { code, line } = await checkGatewayToken({ token, accountId, gateway: gatewayName() });
  console.log(line);
  process.exitCode = code;
}
