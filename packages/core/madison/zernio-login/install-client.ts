import { z } from 'zod';

import { putSecretOnce, replaceSecret } from '../repositories/secrets.repository';
import type { MadisonDb } from '../types';
import { exchangeZernioCode } from './client';
import { type InstallRow, readRow, sealRow, type Settings } from './install-rows';

/**
 * The OAuth client of this one self-hosted install. Each install registers itself at Zernio (RFC 7591) the first time that somebody
 * presses "Log in with Zernio", and keeps the client id. It is a public client: it has no secret, and PKCE protects each login. So
 * the code of Madison, which anybody can read, holds nothing secret.
 */
const TIMEOUT_MS = 15_000;
const CLIENT_NAME = 'Madison (self-hosted)';
/** Where Zernio sends the browser back to, under the address that the page is open at. */
export const LOGIN_CALLBACK_PATH = '/api/auth/zernio/callback';
/** The names of this computer, and not [::1]: Madison does not listen there, so another program could. Zernio compares a loopback address without its port (RFC 8252), so another MADISON_PORT needs no new client. */
const REDIRECT_URIS = ['http://localhost', 'http://127.0.0.1'].map((origin) => `${origin}${LOGIN_CALLBACK_PATH}`);

type Client = { clientId: string; zernioUrl: string; scope: string };
const CLIENT: InstallRow<Client> = {
  name: 'zernio-install-client',
  schema: z.object({ clientId: z.string().min(1).max(200), zernioUrl: z.string(), scope: z.string() }),
};
const answerSchema = z.object({ client_id: z.string().min(1).max(200) });

/** Zernio did not register the install: no answer (`status` null), or a refusal. Its text holds nothing of Zernio's answer. */
export class RegistrationError extends Error {
  constructor(readonly status: number | null) {
    super(
      status ? `Zernio answered ${status} to the registration of this install` : 'Zernio did not answer the registration of this install',
    );
    this.name = 'RegistrationError';
  }
}

async function register({ zernioUrl, scope }: Omit<Client, 'clientId'>, fetchImpl: typeof fetch): Promise<string> {
  let response: Response;
  try {
    response = await fetchImpl(`${zernioUrl}/api/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        client_name: CLIENT_NAME,
        redirect_uris: REDIRECT_URIS,
        // Zernio's default is the first one only, and a login that cannot refresh ends after an hour.
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        scope,
      }),
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new RegistrationError(null);
  }
  const answer = response.ok ? answerSchema.safeParse(await response.json().catch(() => null)) : null;
  if (!answer?.success) throw new RegistrationError(response.status);
  return answer.data.client_id;
}

/**
 * The client id of this install, registered now when it has none that fits. A stored id is used with no call to Zernio, also after a
 * restart. `refused`: an id that Zernio does not know any more, so the install registers again. Two calls at the same moment end with
 * the same id: the second one takes what the first one stored.
 */
export async function installClientId(
  db: MadisonDb,
  { workspaceId, zernioUrl, scope, refused }: { workspaceId: string; zernioUrl: string; scope: string; refused?: string },
  { settings, fetchImpl = fetch }: { settings: Settings; fetchImpl?: typeof fetch },
): Promise<string> {
  const wanted = { zernioUrl: zernioUrl.replace(/\/+$/, ''), scope };
  const fits = (value: Client) => value.zernioUrl === wanted.zernioUrl && value.scope === scope && value.clientId !== refused;
  const row = { workspaceId, name: CLIENT.name };
  const before = await readRow(db, CLIENT, workspaceId, settings);
  if (before.state === 'read' && fits(before.value)) return before.value.clientId;

  const clientId = await register(wanted, fetchImpl);
  const sealed = sealRow({ ...wanted, clientId }, row, settings);
  // A row that does not open (another MADISON_SECRET_KEY) is replaced too: it names a client, not a person, so nobody gains by it.
  const written =
    before.state === 'none'
      ? await putSecretOnce(db, { ...row, sealed, last4: '' })
      : await replaceSecret(db, row, { was: before.sealed, sealed });
  if (written) return clientId;
  const now = await readRow(db, CLIENT, workspaceId, settings);
  if (now.state === 'read' && fits(now.value)) return now.value.clientId;
  throw new Error('The Zernio client of this install changed while it was registered. Try again');
}

/**
 * `installClientId`, with one question to Zernio: does it still know this client? Zernio can remove a client, and its page would then
 * stop the person with an error, with no way back to Madison. Zernio looks at the client before the code, so a made-up code tells.
 */
export async function knownInstallClientId(
  db: MadisonDb,
  options: { workspaceId: string; zernioUrl: string; scope: string },
  deps: { settings: Settings; fetchImpl?: typeof fetch },
): Promise<string> {
  const clientId = await installClientId(db, options, deps);
  const answer = await exchangeZernioCode(
    { zernioUrl: options.zernioUrl, clientId, clientSecret: null },
    { code: 'does-zernio-know-this-client', redirectUri: REDIRECT_URIS[0]!, codeVerifier: 'x'.repeat(43) },
    { fetch: deps.fetchImpl },
  );
  if (answer.ok || answer.why === 'refused') return clientId;
  if (answer.why === 'unavailable') throw new RegistrationError(null);
  return installClientId(db, { ...options, refused: clientId }, deps);
}
