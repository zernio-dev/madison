import { expect, test } from '@playwright/test';

import { inTheApp, inTheAppWithItsMenu } from '../lib/account-menu';
import {
  CLOUD_URL,
  cloudSql,
  fakeTurnstile,
  googleAnswers,
  type Person,
  signInWithGoogle,
  startCloud,
  stopCloud,
  workspaceOf,
} from '../lib/cloud';
import { CONTINUE, modelBar, modelPanel, openedPicker, pickAdAccount, saveModelKey, storyStep } from '../lib/flow';
import { fake, KEY, usual } from '../lib/fake';
import { KEYS } from '../lib/provider-keys';
import { seedSetupDone } from '../lib/seed';
import { expectNoSideScroll, shot } from '../lib/ui';

// Two people of the hosted Madison (MADISON_MODE=cloud), walked as they meet it, with a screenshot of each screen:
// (a) a brand-new person with no Zernio account: a link that starts the login (`?start=google`), the set-up story (how to get a
//     Zernio key, the ad accounts, the brain, the starter rules), and the first look at the app;
// (d) people invited to that workspace. One joins by the link, lands in the workspace, reads who the owner is, and sees no owner
//     settings and no owner set-up steps. One logs in without the link and is asked first. One has a workspace of their own.
// Zernio is the fake API (.github/fake-zernio), Google and Cloudflare the fakes of e2e/lib/cloud.ts. The people are made up.
test.describe.configure({ mode: 'serial' });
test.use({ baseURL: CLOUD_URL });

const NINA: Person = { sub: 'g-nina', email: 'nina@example.org', email_verified: true, name: 'Nina Example' };
const OMAR: Person = { sub: 'g-omar', email: 'omar@example.org', email_verified: true, name: 'Omar Example' };
// Invited too, but they log in from the landing, not by the link. Pam has nothing in Madison; Rosa has a workspace of her own.
const PAM: Person = { sub: 'g-pam', email: 'pam@example.org', email_verified: true, name: 'Pam Example' };
const ROSA: Person = { sub: 'g-rosa', email: 'rosa@example.org', email_verified: true, name: 'Rosa Example' };
/** Nina finished the set-up of her workspace, or not yet: the invites need the app, and her walk through the steps comes last. */
const ninaFinished = (finished: boolean) => {
  const workspace = workspaceOf(NINA.email);
  if (finished) seedSetupDone({ run: cloudSql, workspace });
  else cloudSql(`DELETE FROM madison_state WHERE customer_id = 'install:setup-done' AND workspace_id = '${workspace}'`);
};
let inviteLink: URL | null = null;
let rosasLink: URL | null = null;

test.beforeAll(async () => {
  startCloud();
  await fake.reset();
  await fake.scenario(usual());
});

test.afterAll(() => stopCloud());

test.beforeEach(async ({ context }) => {
  await context.clearCookies();
  await fakeTurnstile(context);
});

test('(a) a link signs a new person in with one click, and opens the set-up of a new workspace', async ({ page }) => {
  await googleAnswers(page, NINA);
  // `?start=google`: Turnstile passes, then the login starts by itself.
  await page.goto('/?start=google');
  await page.waitForURL((url) => url.pathname === '/setup', { timeout: 60_000 });
  expect(
    cloudSql(`SELECT m.role FROM madison_members m JOIN madison_auth_users u ON u.id = m.user_id WHERE u.email = '${NINA.email}'`),
  ).toBe('owner');
  // A workspace that the cloud adopted from an older Madison (its audit row, as cloud/adopt.ts writes it) still sends its owner to the
  // set-up until it is done: also when the older Madison had pressed Done (its mark, older than the adoption, comes along).
  const nina = workspaceOf(NINA.email);
  cloudSql(
    `INSERT INTO madison_state (customer_id, created_at, updated_at, workspace_id) VALUES ('install:setup-done', now() - interval '1 day', now() - interval '1 day', '${nina}')`,
  );
  cloudSql(
    `INSERT INTO madison_audit (id, action, actor_user_id, detail, created_at, updated_at, workspace_id) VALUES (substr(md5(random()::text), 1, 24), 'workspace.adopted', NULL, '{}', now(), now(), '${nina}')`,
  );
  await page.goto('/');
  await page.waitForURL((url) => url.pathname === '/setup', { timeout: 30_000 });
  await expect(storyStep(page, 1)).toBeVisible({ timeout: 60_000 });
  await shot(page, 'owner-lands-on-setup');
  // A person who wants to leave does not have to finish the set-up: the export and the delete are in the account menu.
  await page.getByRole('button', { name: /^Account of / }).click();
  await page.getByRole('menuitem', { name: 'Your data' }).click();
  await page.waitForURL((url) => url.pathname === '/setup/your-data', { timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Export' })).toBeVisible({ timeout: 30_000 });
  await shot(page, 'your-data-during-the-setup');
  await page.getByRole('link', { name: 'Back to the set-up' }).click();
  await expect(storyStep(page, 1)).toBeVisible({ timeout: 30_000 });
  // The rest of the spec walks every step of a new workspace: the adoption row goes again.
  cloudSql(`DELETE FROM madison_audit WHERE action = 'workspace.adopted' AND workspace_id = '${nina}'`);
  cloudSql(`DELETE FROM madison_state WHERE customer_id = 'install:setup-done' AND workspace_id = '${nina}'`);
  // A person who has a session goes straight into the app.
  await page.goto('/?start=google');
  await inTheApp(page);
});

test('(a) the login page names Zernio’s terms and privacy policy', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Terms of Service' })).toHaveAttribute('href', 'https://zernio.com/tos');
  await expect(page.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', 'https://zernio.com/privacy-policy');
  await shot(page, 'sign-in');
});

test('(d) the owner invites a person', async ({ page }) => {
  await signInWithGoogle(page, NINA);
  await inTheApp(page);
  ninaFinished(true);
  await page.goto('/settings');
  const members = page.getByRole('region', { name: 'Members' });
  await members.getByRole('textbox', { name: 'Email address to invite' }).fill(OMAR.email);
  await members.getByRole('button', { name: 'Invite', exact: true }).click();
  await expect(members.getByRole('textbox', { name: 'Invite link' })).toHaveValue(/\?invite=\S+$/);
  inviteLink = new URL(await members.getByRole('textbox', { name: 'Invite link' }).inputValue());
  for (const person of [PAM, ROSA]) {
    await members.getByRole('button', { name: 'Done' }).click();
    await members.getByRole('textbox', { name: 'Email address to invite' }).fill(person.email);
    await members.getByRole('button', { name: 'Invite', exact: true }).click();
    await expect(members.getByText('Send this link to').getByText(person.email)).toBeVisible();
  }
  rosasLink = new URL(await members.getByRole('textbox', { name: 'Invite link' }).inputValue());
  // An owner reads no member note, and keeps the way back to the set-up.
  await expect(page.getByText('You are a member of this workspace')).toHaveCount(0);
  await expect(page.locator('#app-content').getByRole('link', { name: 'Open the set-up' }).last()).toBeVisible();
  await expect(page.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', 'https://zernio.com/privacy-policy');
  await shot(page, 'owner-settings');
  await page.getByRole('button', { name: 'Delete workspace' }).click();
  const question = page.getByRole('dialog');
  await expect(question.getByRole('button', { name: 'Delete workspace' })).toBeDisabled();
  await shot(page, 'delete-workspace-question');
  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(question).toHaveCount(0);
});

test('(d) the invited person joins by the link, reads who the owner is, and sees no owner settings or steps', async ({ page }) => {
  expect(inviteLink).not.toBeNull();
  const invite = `${inviteLink!.pathname}${inviteLink!.search}`;
  await page.goto(invite);
  await expect(page.getByText('You are invited to a workspace.', { exact: false })).toBeVisible();
  await shot(page, 'invite-sign-in');
  // While the owner has not finished the set-up, a member reads who must, and has nothing to press. The app opens by itself after it.
  ninaFinished(false);
  await signInWithGoogle(page, OMAR, invite);
  await expect(page.getByText(`${NINA.name} (${NINA.email}) invited ${OMAR.email} to`)).toBeVisible({ timeout: 60_000 });
  await shot(page, 'invite-choice');
  await page.getByRole('button', { name: /^Join / }).click();
  await inTheApp(page, '/setup');
  expect(workspaceOf(OMAR.email)).toBe(workspaceOf(NINA.email));
  await expect(page.getByRole('heading', { name: 'Madison is not ready yet' })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#app-content')).toContainText(`${NINA.name} (${NINA.email}) must finish the set-up first.`);
  await expect(page.locator('#app-content').getByRole('button')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Monitoring' })).toHaveCount(0);
  await shot(page, 'member-waits-for-the-owner');
  await page.goto('/rules');
  await inTheApp(page, '/setup');
  await page.goto('/');
  await inTheApp(page, '/setup');
  ninaFinished(true);
  // The page that they asked for first opens by itself.
  await inTheApp(page, '/rules');
  await page.goto('/');
  await inTheApp(page, '/');
  // The set-up is the owner's: no Set up tab.
  await expect(page.getByRole('link', { name: 'Set up' })).toHaveCount(0);
  await page.waitForTimeout(3000);
  // Nor the dot of Settings: it is for the person who can act on it.
  await expect(page.getByLabel('Needs attention')).toHaveCount(0);
  await shot(page, 'member-monitoring');

  await page.goto('/settings');
  const note = page.getByRole('note').filter({ hasText: 'You are a member of this workspace' });
  await expect(note).toBeVisible({ timeout: 30_000 });
  await expect(note).toContainText(`Its owner, ${NINA.name} (${NINA.email}), sets it up`);
  // The keys show their state only, and nothing of the set-up is offered.
  await expect(page.getByRole('button', { name: /^(Save key|Add key|Change|Remove)\b/ })).toHaveCount(0);
  await expect(page.locator('#app-content').getByRole('link', { name: 'Open the set-up' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Members' }).getByRole('textbox', { name: 'Email address to invite' })).toHaveCount(0);
  await shot(page, 'member-settings');

  // The Ad accounts page: a member reads it, and an owner makes the changes.
  await page.getByRole('link', { name: 'Ad accounts' }).first().click();
  await expect(page.getByText('Madison has no Zernio key yet. The owner of the workspace can change that.')).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByRole('button', { name: /Connect|Reconnect|ad account$/ })).toHaveCount(0);
  await shot(page, 'member-ad-accounts');

  // The set-up page, typed in: who the owner is and what is set, no step to press.
  await page.goto('/setup');
  await expect(page.getByRole('note').filter({ hasText: 'You are a member of this workspace' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Zernio API key')).toBeVisible();
  await expect(storyStep(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Continue|Save key|Choose ad account/ })).toHaveCount(0);
  await shot(page, 'member-setup');

  // The server refuses what the page does not offer: a member deletes no rule (only an owner does, as for the keys).
  const deleted = await page.evaluate(async () => {
    const response = await fetch('/api/rules/000000000000000000000000?customerId=1', { method: 'DELETE' });
    return { status: response.status, error: ((await response.json()) as { error?: string }).error };
  });
  expect(deleted).toEqual({ status: 403, error: 'Only the owner of the workspace can delete a rule' });

  // Log out: the cloud app leaves to its public site, the app's address without `app.`. This one (127.0.0.1) has none, so the
  // login page opens.
  await page.getByRole('button', { name: /^Account of / }).click();
  await page.getByRole('menuitem', { name: 'Log out' }).click();
  await expect(page.getByRole('heading', { name: 'Log in to Madison' })).toBeVisible({ timeout: 30_000 });
});

test('(d) an invited person who logs in without the link is asked before a workspace is made, and joins', async ({ page }) => {
  const made = () => cloudSql(`SELECT count(*) FROM madison_workspaces`);
  const before = made();
  /** The choice, which keeps the page that the person asked for. */
  const atTheChoice = (next: string) =>
    page.waitForURL((url) => url.pathname === '/join' && url.searchParams.get('next') === next, { timeout: 60_000 });
  await signInWithGoogle(page, PAM);
  // The login leads a new person to the set-up.
  await atTheChoice('/setup');
  await expect(page.getByText(`${NINA.name} (${NINA.email}) invited ${PAM.email} to`)).toBeVisible();
  await shot(page, 'join-choice');
  // No page of the app opens before the choice, and nothing was made.
  await page.goto('/rules');
  await atTheChoice('/rules');
  await page.goto('/setup');
  await atTheChoice('/setup');
  expect(made()).toBe(before);
  // Today's one new workspace is Nina's: a workspace of their own waits, and the invite is still there to take.
  await page.getByRole('button', { name: 'Make my own workspace' }).click();
  await expect(page.getByText('You are on the waitlist', { exact: false })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: /^Join / }).click();
  // The app opens, not the set-up: that is of a workspace of their own, and this one is Nina's.
  await inTheApp(page, '/');
  await expect(page.getByRole('link', { name: 'Set up' })).toHaveCount(0);
  expect(workspaceOf(PAM.email)).toBe(workspaceOf(NINA.email));
  expect(made()).toBe(before);
  // The next login opens the app, with no question.
  await page.context().clearCookies();
  await signInWithGoogle(page, PAM);
  await inTheApp(page, '/');
});

test('(d) an invited person whose own workspace has something in it reads why, what to do, and loses nothing', async ({ page }) => {
  await signInWithGoogle(page, ROSA);
  await page.waitForURL((url) => url.pathname === '/join', { timeout: 60_000 });
  // Her own workspace, as an earlier sign-up made it, with a key in it (the day's one new workspace is taken).
  cloudSql(`INSERT INTO madison_workspaces (id, name, slug, created_at, updated_at) VALUES ('rosas', 'Rosa', 'rosas', now(), now())`);
  cloudSql(
    `INSERT INTO madison_members (id, workspace_id, user_id, role, created_at, updated_at) SELECT 'm-rosa', 'rosas', id, 'owner', now(), now() FROM madison_auth_users WHERE email = '${ROSA.email}'`,
  );
  cloudSql(
    `INSERT INTO madison_secrets (workspace_id, name, sealed, last4, created_at, updated_at) VALUES ('rosas', 'zernio', 'made-up', 'ZRN1', now(), now())`,
  );
  const invite = `${rosasLink!.pathname}${rosasLink!.search}`;
  await page.context().clearCookies();
  await signInWithGoogle(page, ROSA, invite);
  await page.waitForURL((url) => url.pathname === '/join' && url.searchParams.has('invite'), { timeout: 60_000 });
  await expect(page.getByText('Your own workspace has an API key in it', { exact: false })).toContainText('Nothing was changed');
  await expect(page.getByRole('button', { name: /^Join / })).toHaveCount(0);
  await shot(page, 'join-own-workspace-used');
  await page.getByRole('button', { name: 'Open my workspace' }).click();
  await inTheApp(page);
  expect(workspaceOf(ROSA.email)).toBe('rosas');
  // The rows of this test go: the specs after it count workspaces and members.
  cloudSql(`DELETE FROM madison_secrets WHERE workspace_id = 'rosas'`);
  cloudSql(`DELETE FROM madison_workspaces WHERE id = 'rosas'`);
});

test('(a) a new person walks the set-up: Zernio key, ad accounts, model key, brain, starter rules', async ({ page }) => {
  ninaFinished(false);
  await signInWithGoogle(page, NINA);
  await page.waitForURL((url) => url.pathname === '/setup', { timeout: 60_000 });

  // Step 1: what Zernio is for, and how a person with no Zernio account gets a key.
  const one = storyStep(page, 1);
  await expect(one).toBeVisible({ timeout: 60_000 });
  await expect(one.getByText(/Madison reads your Google Ads and Meta ads through Zernio, with this key/)).toBeVisible();
  // Madison needs this connection: no way past it.
  await expect(one.getByRole('button', { name: 'Continue', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: /^Skip|without an ad account/ })).toHaveCount(0);
  await expect(one.getByRole('link', { name: 'Sign up at zernio.com' })).toHaveAttribute('href', 'https://zernio.com/signup');
  await expect(one.getByRole('link', { name: 'API keys' })).toHaveAttribute('href', 'https://zernio.com/dashboard/api-keys');
  await shot(page, 'setup-1-zernio-key');

  // A new workspace may be asked its company's name first.
  const company = page.getByRole('group', { name: 'Your company' });
  if (await company.isVisible()) {
    await company.getByLabel('Company name').fill('Example Co');
    await company.getByRole('button').first().click();
    await expect(page.getByText('Example Co').first()).toBeVisible({ timeout: 30_000 });
  }

  // A new Zernio account has no ad platform connected yet.
  await fake.scenario({ ...usual(), connections: [], adAccounts: {} });
  await page.locator('#workspace-key-zernio').fill(KEY);
  await page.locator('#workspace-key-zernio').locator('xpath=ancestor::form[1]').getByRole('button', { name: 'Save key' }).click();
  // A key that works leaves only the ad accounts.
  await expect(page.locator('#workspace-key-zernio')).toHaveCount(0, { timeout: 60_000 });
  await expect(one.getByRole('group', { name: 'Zernio key' })).toHaveCount(0);

  // No platform connected: each row starts Zernio's login from here.
  const google = one.getByRole('group', { name: 'Google Ads' });
  await expect(google.getByRole('button', { name: 'Connect Google Ads' })).toBeVisible({ timeout: 60_000 });
  // The logo and the name stand beside the button. No link sends the person away, and nothing asks them to check again.
  await expect(google.getByRole('button')).toHaveText(['Connect']);
  await expect(one.getByRole('button', { name: 'Check again' })).toHaveCount(0);
  await expect(one.getByRole('link', { name: 'Connections' })).toHaveCount(0);
  // A person with no ads yet is not stuck here.
  await expect(one.getByRole('button', { name: 'Continue without an ad account' })).toBeVisible({ timeout: 60_000 });
  await shot(page, 'setup-1-no-platform');
  // On a small phone too, the button stands beside the name, inside its row.
  await page.setViewportSize({ width: 320, height: 700 });
  await expectNoSideScroll(page);
  const [row, name, button] = await Promise.all(
    [google, google.getByText('Google Ads', { exact: true }), google.getByRole('button')].map(async (part) => (await part.boundingBox())!),
  );
  expect(button.x).toBeGreaterThanOrEqual(name.x + name.width);
  expect(button.y).toBeLessThan(name.y + name.height);
  expect(button.x + button.width).toBeLessThanOrEqual(row.x + row.width);
  await google.screenshot({ path: 'screens/16-cloud-new-person-row-320.png' });
  await page.setViewportSize({ width: 1440, height: 900 });

  // A platform that the person connects in Zernio itself shows by itself, and goes again with its login.
  const metaRow = one.getByRole('group', { name: 'Meta Ads' });
  await fake.scenario({ ...usual(), connections: usual().connections!.slice(1), adAccounts: {} });
  await expect(metaRow.getByRole('button', { name: 'Choose ad account' })).toBeVisible({ timeout: 60_000 });
  await fake.scenario({ ...usual(), connections: [], adAccounts: {} });
  await expect(metaRow.getByRole('button', { name: 'Connect Meta Ads' })).toBeVisible({ timeout: 60_000 });

  // A Zernio account with no profile yet, where Madison may not make one: the row says what to do and where, and its button connects after it.
  await fake.scenario({ noProfile: 'refused' });
  await google.getByRole('button', { name: 'Connect Google Ads' }).click();
  await expect(google.getByRole('alert')).toContainText('Your Zernio workspace has no profile.', { timeout: 60_000 });
  await expect(google.getByRole('alert').getByRole('link', { name: 'Open Zernio profiles' })).toBeVisible();
  // Madison may make the profile now, and Zernio is busy for a moment: one press is enough.
  await fake.scenario({ noProfile: true, nextConnects: [{ status: 429, code: 'rate_limited', message: 'Too many requests.' }] });

  // Zernio's login page (the fake's) ends at once and sends the browser back to the set-up page of this app, with the state only.
  await google.getByRole('button', { name: 'Connect Google Ads' }).click();
  // The choice of the ad account opens by itself.
  const googleAccounts = await openedPicker(page, 'Google Ads');
  await expect(page).toHaveURL(/\/setup(\?step=connect)?$/);
  const [sent] = await fake.connects();
  expect(sent).toMatchObject({ platform: 'googleads' });
  const back = new URL(String(sent.redirectUrl));
  expect(back.origin).toBe(new URL(CLOUD_URL).origin);
  expect(back.pathname).toBe('/setup');
  expect([...back.searchParams.keys()]).toEqual(['connect']);
  // The way back is read once: the same state again is not one that Madison knows.
  const again = await page.evaluate(
    async (state) => (await fetch(`/api/setup/connect?state=${state}`)).status,
    back.searchParams.get('connect')!,
  );
  expect(again).toBe(404);
  await shot(page, 'setup-1-connected');
  await pickAdAccount(page, googleAccounts, /Example New Shop/);

  const meta = one.getByRole('group', { name: 'Meta Ads' });
  await meta.getByRole('button', { name: 'Connect Meta Ads' }).click();
  await pickAdAccount(page, await openedPicker(page, 'Meta Ads'), /Example New Meta Shop/);
  await shot(page, 'setup-1-chosen');
  // The login's parameters are gone for good, and the address names the step.
  await expect(page).toHaveURL(/\/setup\?step=connect$/);
  await one.getByRole('button', { name: 'Continue', exact: true }).click();

  // Step 2: the starter alerts. Madison has no model yet: the set-up asks for none, and has no step for the brain, which needs one.
  const rules = storyStep(page, 2);
  await expect(rules).toContainText('Choose your starter alerts', { timeout: 60_000 });
  await expect(rules).toContainText('Step 2 of 3');
  // The browser's Back goes one step back, not out of the set-up.
  await page.goBack();
  await expect(one).toBeVisible({ timeout: 30_000 });
  await page.goForward();
  await expect(rules).toBeVisible({ timeout: 30_000 });
  // A reload stays on the step.
  await page.reload();
  await expect(rules).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(3000);
  await shot(page, 'setup-2-rules');
  const accept = rules.getByRole('button', { name: 'Accept', exact: true });
  if ((await accept.count()) > 1) {
    await rules.getByRole('button', { name: 'Deny', exact: true }).first().click();
    await accept.first().click();
    await page.waitForTimeout(2000);
    await shot(page, 'setup-2-rules-decided');
  }
  await rules.getByRole('button', { name: CONTINUE }).click();

  // Step 3: what comes now and when, and the way into the app.
  const last = storyStep(page, 3);
  await expect(last.getByRole('listitem').filter({ hasText: 'First check' })).toContainText('Now', { timeout: 60_000 });
  // No model yet, so no report is promised.
  await expect(last.getByRole('listitem')).toHaveCount(1);
  await expect(last.getByLabel(/API key/)).toHaveCount(0);
  await shot(page, 'setup-3-ready');
  await last.getByRole('button', { name: 'Open Madison' }).click();
  await inTheAppWithItsMenu(page);
});

test('(a) the first look at the app: Monitoring, Rules, Brain and the first chat', async ({ page }) => {
  await signInWithGoogle(page, NINA);
  await inTheApp(page, '/');
  // The set-up is done: no Set up tab any more.
  await expect(page.getByRole('link', { name: 'Set up' })).toHaveCount(0);
  // The checks run with no model. One grey bar says what waits for it, and nothing says that something broke.
  await expect(modelBar(page)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByLabel('Needs attention')).toHaveCount(0);
  await expect(page.getByText(/needs your attention|needs your Anthropic API key/)).toHaveCount(0);
  await page.waitForTimeout(3000);
  await shot(page, 'app-monitoring-no-model');
  await page.getByRole('button', { name: 'Choose a model' }).click();
  await expect(modelPanel(page).getByLabel('Anthropic API key')).toBeVisible({ timeout: 60_000 });
  await shot(page, 'app-model-panel');
  await page.keyboard.press('Escape');
  await saveModelKey(page, KEYS.anthropic);
  await shot(page, 'app-monitoring');
  for (const [path, name] of [
    ['/rules', 'app-rules'],
    ['/brain', 'app-brain'],
  ] as const) {
    await page.goto(path);
    await page.waitForTimeout(3000);
    await shot(page, name);
  }
  await page.goto('/chat');
  const message = page.getByRole('textbox', { name: 'Message Madison' });
  await expect(message).toBeVisible({ timeout: 60_000 });
  await shot(page, 'chat-empty');
  await message.fill('How are my ads doing this week?');
  await page.getByRole('button', { name: 'Send' }).click();
  // What the first chat answers here (the compose stack has no workspace object) is in the screenshot.
  await page.waitForTimeout(15_000);
  await shot(page, 'chat-first');
});
