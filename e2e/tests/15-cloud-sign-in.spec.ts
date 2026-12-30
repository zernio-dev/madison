import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { inTheApp, openAccountMenu } from '../lib/account-menu';
import { fakeTurnstile } from '../lib/google';
import { seedSetupDone } from '../lib/seed';
import { compose, ROOT } from '../lib/stack';
import { shot } from '../lib/ui';

// The login of a hosted Madison (MADISON_MODE=cloud): Turnstile, Log in with Google, the abuse filter, the first workspace and
// the waitlist. The service `web-cloud` of e2e/compose.yaml runs the same web image on its own database, with one new workspace a
// day. Google's token endpoint and Cloudflare's siteverify are the fake of .github/fake-google, under their real names; Google's
// consent page is this file's stand-in (`googleAnswers`), and Turnstile's script the one of e2e/lib/google.ts. The people are made up.
test.describe.configure({ mode: 'serial' });
test.use({ baseURL: 'http://127.0.0.1:3100' });

const CERTS = resolve(ROOT, 'e2e/.cloud-certs');
const CLOUD_DB = 'madison_cloud';

type Person = { sub: string; email: string; email_verified: boolean; name: string };
const ANA: Person = { sub: 'g-ana', email: 'ana@example.org', email_verified: true, name: 'Ana Example' };
const BEN: Person = { sub: 'g-ben', email: 'ben@example.org', email_verified: true, name: 'Ben Example' };
const PAT: Person = { sub: 'g-pat', email: 'pat@mailinator.com', email_verified: true, name: 'Pat Example' };
const CLEO: Person = { sub: 'g-cleo', email: 'cleo@example.org', email_verified: true, name: 'Cleo Example' };
/** The link of the owner's invite to Cleo (Settings › Members), which she opens in a later test. */
let inviteLink: URL | null = null;

const cloudSql = (query: string) => compose('exec', '-T', 'postgres', 'psql', '-U', 'madison', '-d', CLOUD_DB, '-tAc', query).trim();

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

const authorizeUrls: URL[] = [];

/** Google's consent page: it sends the browser back to Madison with a code that the fake token endpoint turns into this person. */
async function googleAnswers(page: Page, person: Person): Promise<void> {
  await page.route('https://accounts.google.com/**', async (route) => {
    const asked = new URL(route.request().url());
    authorizeUrls.push(asked);
    const back = new URL(asked.searchParams.get('redirect_uri')!);
    back.searchParams.set('code', `person.${Buffer.from(JSON.stringify(person)).toString('base64url')}`);
    back.searchParams.set('state', asked.searchParams.get('state')!);
    await route.fulfill({ status: 302, headers: { location: back.toString() } });
  });
}

const googleButton = (page: Page) => page.getByRole('button', { name: 'Continue with Google' });

/**
 * The login page, Turnstile passed (`fakeTurnstile`), and the button pressed. better-auth lets one address start
 * about three logins in ten seconds, and these tests start them faster: on its 429 the test waits as it says
 * (`x-retry-after`), passes Turnstile again (a token works once) and presses again. A person sees "Too many tries".
 */
async function signInWithGoogle(page: Page, person: Person, path = '/'): Promise<void> {
  await googleAnswers(page, person);
  await page.goto(path);
  for (let attempt = 0; attempt < 3; attempt++) {
    await expect(googleButton(page)).toBeEnabled({ timeout: 30_000 });
    const started = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/auth/sign-in/social' && response.request().method() === 'POST',
    );
    await googleButton(page).click();
    const answer = await started;
    if (answer.status() !== 429) return;
    await page.waitForTimeout((Number(answer.headers()['x-retry-after']) || 10) * 1000 + 500);
  }
  throw new Error('the login start was refused with 429 three times');
}

test.beforeAll(async () => {
  makeCertificates();
  compose('--profile', 'cloud', 'rm', '--stop', '--force', 'web-cloud', 'fake-google');
  compose('exec', '-T', 'postgres', 'psql', '-U', 'madison', '-d', 'madison', '-c', `DROP DATABASE IF EXISTS ${CLOUD_DB} WITH (FORCE)`);
  compose('exec', '-T', 'postgres', 'psql', '-U', 'madison', '-d', 'madison', '-c', `CREATE DATABASE ${CLOUD_DB}`);
  // The staff login of MADISON_STAFF_DATABASE_URL (e2e/compose.yaml), as the role madison_staff: the kill switch's total, and the
  // login's memberships and new workspaces (`cloudMembershipDb`).
  // Its password is the database's own, which only the postgres container holds: psql reads it there, and no file has it.
  compose(
    'exec',
    '-T',
    'postgres',
    'sh',
    '-c',
    `printf '%s\\n' "$0" | psql -U madison -d madison -v ON_ERROR_STOP=1 -v pw="$POSTGRES_PASSWORD"`,
    "DROP ROLE IF EXISTS madison_e2e_staff; CREATE ROLE madison_e2e_staff LOGIN PASSWORD :'pw' IN ROLE pg_read_all_data, pg_write_all_data;",
  );
  // The app's login of DATABASE_URL, as db/roles.ts makes madison_web in the cloud: a member of madison_tenant, so row-level
  // security holds it. Made before the migrations, so that 0020 grants its two membership functions to madison_tenant.
  compose(
    'exec',
    '-T',
    'postgres',
    'sh',
    '-c',
    `printf '%s\\n' "$0" | psql -U madison -d madison -v ON_ERROR_STOP=1 -v pw="$POSTGRES_PASSWORD"`,
    [
      "DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'madison_tenant') THEN CREATE ROLE madison_tenant NOLOGIN; END IF; END $$;",
      // The group stands in for the login of that name: the migrations give it the function that only the web app may call.
      "DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'madison_web') THEN CREATE ROLE madison_web NOLOGIN; END IF; END $$;",
      'DROP ROLE IF EXISTS madison_e2e_web;',
      "CREATE ROLE madison_e2e_web LOGIN PASSWORD :'pw' IN ROLE pg_read_all_data, pg_write_all_data, madison_tenant, madison_web;",
    ].join(' '),
  );
  compose('--profile', 'cloud', 'up', '-d', '--no-build', '--wait', '--wait-timeout', '240', 'web-cloud');
});

test.afterAll(async () => {
  compose('--profile', 'cloud', 'rm', '--stop', '--force', 'web-cloud', 'fake-google');
});

test.beforeEach(async ({ context }) => {
  await context.clearCookies();
  await fakeTurnstile(context);
});

test('the login page offers Google only, behind Turnstile', async ({ page }) => {
  // The page asks for Turnstile's script, and the button, which stays disabled until the widget gives a token, turns on. The real
  // widget is a check of the live smoke test.
  const turnstileScript = page.waitForResponse(
    (response) => response.url().startsWith('https://challenges.cloudflare.com/turnstile/v0/') && response.ok(),
  );
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Log in to Madison' })).toBeVisible();
  await expect(page.getByText('By logging in you accept Zernio')).toBeVisible();
  await turnstileScript;
  await expect(page.locator('[data-turnstile]')).toBeAttached();
  await expect(googleButton(page)).toBeEnabled({ timeout: 30_000 });
  await expect(page.getByText(/Log in with Zernio/)).toHaveCount(0);
  await expect(page.locator('input:not([type=hidden])')).toHaveCount(0);
  await shot(page, 'cloud-sign-in');
});

test('a new person gets a workspace as its owner, and opens the set-up', async ({ page }) => {
  await signInWithGoogle(page, ANA);
  await page.waitForURL((url) => url.pathname === '/setup');
  const asked = authorizeUrls.at(-1)!;
  expect(asked.searchParams.get('scope')!.split(' ').sort()).toEqual(['email', 'openid', 'profile']);
  expect(asked.searchParams.get('client_id')).toBe('e2e-google-client');
  expect(cloudSql('SELECT count(*) FROM madison_workspaces')).toBe('1');
  expect(
    cloudSql("SELECT m.role FROM madison_members m JOIN madison_auth_users u ON u.id = m.user_id WHERE u.email = 'ana@example.org'"),
  ).toBe('owner');
  expect(cloudSql(`SELECT count(*) FROM madison_signups WHERE google_subject = '${ANA.sub}' AND workspace_at IS NOT NULL`)).toBe('1');
  // The set-up of the new workspace opens at its first step: the workspace's Zernio key, as in Settings, and no login of an ad
  // platform from here. There is no way to another page until the set-up is finished.
  await expect(page.getByRole('heading', { name: 'Connect your ads' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Zernio API key').first()).toBeVisible();
  for (const name of ['Set up', 'Monitoring', 'Chat', 'Rules', 'Brain', 'Ad accounts', 'Settings', 'Proposals'])
    await expect(page.getByRole('link', { name, exact: true })).toHaveCount(0);
  await shot(page, 'cloud-setup-step-1');
  // Opening the app sends the owner back to the set-up until it is done.
  await page.goto('/');
  await page.waitForURL((url) => url.pathname === '/setup');
  await expect(page.getByRole('heading', { name: 'Connect your ads' })).toBeVisible({ timeout: 30_000 });
});

test('the theme selector: one row of the account menu, none in the sidebar or Settings', async ({ page }) => {
  await signInWithGoogle(page, ANA);
  await inTheApp(page);
  // The rest of this file is about the app after the set-up.
  seedSetupDone({ run: cloudSql, workspace: cloudSql('SELECT id FROM madison_workspaces') });
  await page.goto('/settings');
  await expect(page.locator('#app-content').getByRole('link', { name: 'Open the set-up' }).last()).toBeVisible();
  await expect(page.getByRole('radiogroup', { name: 'Theme' })).toHaveCount(0);
  await expect(page.locator('#app-content').getByRole('heading', { name: 'Theme' })).toHaveCount(0);
  const { menu } = await openAccountMenu(page);
  const theme = menu.getByRole('group', { name: 'Theme' });
  await expect(theme.getByRole('menuitemradio', { name: 'System' })).toHaveAttribute('aria-checked', 'true');
  await shot(page, 'cloud-menu-theme', { only: 'desktop' });
  await theme.getByRole('menuitemradio', { name: 'Dark' }).click();
  await expect(page.locator('html')).toHaveClass(/\bdark\b/);
  // The menu stays open after a pick.
  await expect(theme.getByRole('menuitemradio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'true');
  await shot(page, 'cloud-menu-theme-dark', { only: 'desktop' });
  await theme.getByRole('menuitemradio', { name: 'System' }).click();
  await expect(theme.getByRole('menuitemradio', { name: 'System' })).toHaveAttribute('aria-checked', 'true');
});

test('a disposable address gets no account', async ({ page }) => {
  await signInWithGoogle(page, PAT);
  await page.waitForURL((url) => url.pathname === '/' && url.searchParams.get('error') === 'disposable_email');
  await expect(page.getByText('Madison does not take disposable email addresses.', { exact: false })).toBeVisible();
  expect(cloudSql("SELECT count(*) FROM madison_auth_users WHERE email = 'pat@mailinator.com'")).toBe('0');
});

test("past the day's cap, a new person is put on the waitlist and sees why", async ({ page }) => {
  await signInWithGoogle(page, BEN);
  await page.waitForURL('**/waitlist');
  await expect(page.getByRole('heading', { name: 'You are on the waitlist' })).toBeVisible();
  expect(cloudSql('SELECT count(*) FROM madison_workspaces')).toBe('1');
  expect(cloudSql(`SELECT count(*) FROM madison_signups WHERE google_subject = '${BEN.sub}' AND workspace_at IS NULL`)).toBe('1');
  expect(
    cloudSql(
      "SELECT count(*) FROM madison_auth_sessions s JOIN madison_auth_users u ON u.id = s.user_id WHERE u.email = 'ben@example.org'",
    ),
  ).toBe('0');
  await shot(page, 'cloud-waitlist');
});

test('the owner logs in again into the same workspace, past the cap', async ({ page }) => {
  await signInWithGoogle(page, ANA);
  await inTheApp(page);
  expect(cloudSql('SELECT count(*) FROM madison_workspaces')).toBe('1');
});

test("the owner sees the workspace's members and invites a person, through the held login", async ({ page }) => {
  await signInWithGoogle(page, ANA);
  await inTheApp(page);
  const workspace = cloudSql('SELECT id FROM madison_workspaces');
  await page.goto('/settings');
  const members = page.getByRole('region', { name: 'Members' });
  await expect(members.getByText('Ana Example (you)')).toBeVisible();
  await expect(members.getByText('Owner', { exact: true })).toBeVisible();
  await shot(page, 'cloud-members');

  await members.getByRole('textbox', { name: 'Email address to invite' }).fill('cleo@example.org');
  await members.getByRole('button', { name: 'Invite', exact: true }).click();
  await expect(members.getByRole('textbox', { name: 'Invite link' })).toHaveValue(/^http:\/\/127\.0\.0\.1:3100\/\?invite=\S+$/);
  await expect(members.getByText('cleo@example.org').first()).toBeVisible();
  inviteLink = new URL(await members.getByRole('textbox', { name: 'Invite link' }).inputValue());
  await shot(page, 'cloud-members-invite');
  // The invite is the workspace's own row, and the web app's connections are the held login's.
  expect(cloudSql(`SELECT count(*) FROM madison_invites WHERE workspace_id = '${workspace}' AND email = 'cleo@example.org'`)).toBe('1');
  expect(cloudSql("SELECT count(*) > 0 FROM pg_stat_activity WHERE datname = 'madison_cloud' AND usename = 'madison_e2e_web'")).toBe('t');
});

test("the invited person opens the link, logs in with Google and joins the owner's workspace, past the cap", async ({ page }) => {
  expect(inviteLink).not.toBeNull();
  const workspace = cloudSql('SELECT id FROM madison_workspaces');
  await page.goto(`${inviteLink!.pathname}${inviteLink!.search}`);
  await expect(page.getByText('You are invited to a workspace.', { exact: false })).toBeVisible();
  await signInWithGoogle(page, CLEO, `${inviteLink!.pathname}${inviteLink!.search}`);
  // Nobody joins before they read whose workspace it is, and say yes.
  await expect(page.getByText(/^Ana Example \(.+\) invited cleo@example\.org to /)).toBeVisible({ timeout: 60_000 });
  expect(cloudSql(`SELECT count(*) FROM madison_members WHERE workspace_id = '${workspace}'`)).toBe('1');
  await page.getByRole('button', { name: /^Join / }).click();
  await inTheApp(page);
  expect(
    cloudSql(
      "SELECT m.role || ' ' || m.workspace_id FROM madison_members m JOIN madison_auth_users u ON u.id = m.user_id WHERE u.email = 'cleo@example.org'",
    ),
    // The level that the invite form selects first: "Chat and approve".
  ).toBe(`approver ${workspace}`);
  // One workspace still: a person who joins by an invite gets no free one, and the day's cap does not stop her.
  expect(cloudSql('SELECT count(*) FROM madison_workspaces')).toBe('1');
  expect(cloudSql(`SELECT status FROM madison_invites WHERE workspace_id = '${workspace}' AND email = 'cleo@example.org'`)).toBe(
    'accepted',
  );
  await page.goto('/settings');
  const members = page.getByRole('region', { name: 'Members' });
  await expect(members.getByText('Cleo Example (you)')).toBeVisible();
  await expect(members.getByText('Ana Example')).toBeVisible();
  // A member sees the people, and cannot invite.
  await expect(members.getByRole('textbox', { name: 'Email address to invite' })).toHaveCount(0);
  await shot(page, 'cloud-members-joined');
  // A member is not sent to the set-up, whose steps only an owner can press.
  await page.goto('/');
  await inTheApp(page, '/');
});
