import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { compose, ROOT } from './stack';

export { authorizeUrls, fakeTurnstile, googleAnswers, googleButton, type Person, signInWithGoogle } from './google';

/**
 * A hosted Madison (MADISON_MODE=cloud) for a spec: the service `web-cloud` of e2e/compose.yaml, the same web image on its own
 * database (madison_cloud) and port (3100), with one new workspace a day. Google's token endpoint and Cloudflare's siteverify are
 * the fake of .github/fake-google, under their real names; Google's consent page is `googleAnswers` (./google). The people are made up.
 * A spec calls `startCloud` in its beforeAll and `stopCloud` in its afterAll, and uses `test.use({ baseURL: CLOUD_URL })`.
 */
export const CLOUD_URL = 'http://127.0.0.1:3100';

/** Who logs people in: `MADISON_SIGN_IN`. */
type SignIn = 'google' | 'both' | 'zernio';

const CERTS = resolve(ROOT, 'e2e/.cloud-certs');
const CLOUD_DB = 'madison_cloud';

/** A query on the cloud's database, as its owner: no row-level security. */
export const cloudSql = (query: string) => compose('exec', '-T', 'postgres', 'psql', '-U', 'madison', '-d', CLOUD_DB, '-tAc', query).trim();

/** A certificate authority, and a certificate it signs for the two names that fake-google answers. Only `web-cloud` trusts it. */
function makeCertificates(): void {
  mkdirSync(CERTS, { recursive: true });
  const openssl = (...args: string[]) => execFileSync('openssl', args, { cwd: CERTS, stdio: 'ignore' });
  openssl(
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '2',
    '-subj',
    '/CN=Madison e2e CA',
    '-keyout',
    'ca-key.pem',
    '-out',
    'ca.pem',
  );
  openssl('req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=fake-google', '-keyout', 'server-key.pem', '-out', 'server.csr');
  writeFileSync(resolve(CERTS, 'san.ext'), 'subjectAltName=DNS:oauth2.googleapis.com,DNS:challenges.cloudflare.com\n');
  openssl(
    'x509',
    '-req',
    '-in',
    'server.csr',
    '-CA',
    'ca.pem',
    '-CAkey',
    'ca-key.pem',
    '-CAcreateserial',
    '-days',
    '2',
    '-extfile',
    'san.ext',
    '-out',
    'server.pem',
  );
}

/** Runs SQL in the postgres container with the database's own password as `:'pw'`: only that container holds it, and no file has it. */
const asOwner = (statements: string) =>
  compose(
    'exec',
    '-T',
    'postgres',
    'sh',
    '-c',
    `printf '%s\\n' "$0" | psql -U madison -d madison -v ON_ERROR_STOP=1 -v pw="$POSTGRES_PASSWORD"`,
    statements,
  );

/**
 * A new, empty cloud: certificates, the database made again, the two logins of the cloud, and `web-cloud` started (its start runs
 * the migrations). `signIn` is the cloud's `MADISON_SIGN_IN`, and `newWorkspaces` how many a day it makes.
 */
export function startCloud({ signIn = 'google', newWorkspaces = 1 }: { signIn?: SignIn; newWorkspaces?: number } = {}): void {
  process.env.MADISON_E2E_SIGN_IN = signIn;
  process.env.MADISON_E2E_CAP_SIGNUPS = String(newWorkspaces);
  makeCertificates();
  compose('--profile', 'cloud', 'rm', '--stop', '--force', 'web-cloud', 'fake-google');
  compose('exec', '-T', 'postgres', 'psql', '-U', 'madison', '-d', 'madison', '-c', `DROP DATABASE IF EXISTS ${CLOUD_DB} WITH (FORCE)`);
  compose('exec', '-T', 'postgres', 'psql', '-U', 'madison', '-d', 'madison', '-c', `CREATE DATABASE ${CLOUD_DB}`);
  // The staff login of MADISON_STAFF_DATABASE_URL (e2e/compose.yaml), as the role madison_staff: the kill switch's total, and the
  // login's memberships and new workspaces.
  asOwner(
    "DROP ROLE IF EXISTS madison_e2e_staff; CREATE ROLE madison_e2e_staff LOGIN PASSWORD :'pw' IN ROLE pg_read_all_data, pg_write_all_data;",
  );
  // The app's login of DATABASE_URL, as db/roles.ts makes madison_web in the cloud: a member of madison_tenant, so row-level
  // security holds it. Made before the migrations, so that they grant its functions to madison_tenant.
  asOwner(
    [
      "DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'madison_tenant') THEN CREATE ROLE madison_tenant NOLOGIN; END IF; END $$;",
      // The group stands in for the login of that name: the migrations give it the function that only the web app may call.
      "DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'madison_web') THEN CREATE ROLE madison_web NOLOGIN; END IF; END $$;",
      'DROP ROLE IF EXISTS madison_e2e_web;',
      "CREATE ROLE madison_e2e_web LOGIN PASSWORD :'pw' IN ROLE pg_read_all_data, pg_write_all_data, madison_tenant, madison_web;",
    ].join(' '),
  );
  up();
}

const up = () => compose('--profile', 'cloud', 'up', '-d', '--no-build', '--wait', '--wait-timeout', '240', 'web-cloud');

/** The same cloud and its data, deployed again with another `MADISON_SIGN_IN`, as the live one changes over and goes back. */
export function switchSignIn(signIn: SignIn): void {
  process.env.MADISON_E2E_SIGN_IN = signIn;
  up();
}

export function stopCloud(): void {
  // The next spec starts a cloud of its own, with the settings that it says.
  delete process.env.MADISON_E2E_SIGN_IN;
  delete process.env.MADISON_E2E_CAP_SIGNUPS;
  compose('--profile', 'cloud', 'rm', '--stop', '--force', 'web-cloud', 'fake-google');
}

/** The id of the workspace that this person is a member of. */
export const workspaceOf = (email: string) =>
  cloudSql(
    `SELECT m.workspace_id FROM madison_members m JOIN madison_auth_users u ON u.id = m.user_id WHERE u.email = '${email.replaceAll("'", "''")}'`,
  );
