import { expect, type Page, test } from '@playwright/test';

import { inTheApp } from '../lib/account-menu';
import { CLOUD_URL, cloudSql, fakeTurnstile, type Person, signInWithGoogle, startCloud, stopCloud, workspaceOf } from '../lib/cloud';
import { fake, KEY, META_CONNECTION, type Scenario, usual } from '../lib/fake';
import { ACCOUNTS_PAGE, adsRow, chooseAdAccount, type Platform, picker, step, storyStep } from '../lib/flow';
import { META_CUSTOMER, seedSetupDone, seedStopped, type SeedTarget } from '../lib/seed';
import { freshMadison } from '../lib/stack';
import { expectNoSideScroll, shot, signedIn } from '../lib/ui';

// The checks of a Meta ad account stopped, because Zernio has its connection no more. Monitoring says so, and its button leads to the page
// where the person logs in again. The same ad account is then chosen by itself, and the checks start again. Self-hosted: the real scheduler
// makes the check after it. Hosted: an owner, and a member who may not connect.
test.describe.configure({ mode: 'serial', timeout: 6 * 60_000 });

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const META_SHOP = usual().adAccounts![META_CONNECTION];
/** Zernio has no Meta connection. A new login gives one with another id and the same ad account. */
const withoutMeta = (): Scenario => ({
  ...usual(),
  connections: usual().connections!.filter(({ id }) => id !== META_CONNECTION),
  adAccounts: Object.fromEntries(Object.entries(usual().adAccounts!).filter(([id]) => id !== META_CONNECTION)),
  newAdAccounts: [{ afterMs: 0, adAccounts: META_SHOP }],
});

const STOPPED = 'Madison stopped the checks of Meta Ads, because it no longer finds this connection in Zernio.';
const stopped = (page: Page) => page.locator('#app-content').getByText(STOPPED);
const connectLink = (page: Page) => page.locator('#app-content').getByRole('link', { name: 'Connect Meta Ads' });

async function choose(page: Page, platforms: Platform[]): Promise<void> {
  await page.goto(ACCOUNTS_PAGE);
  for (const platform of platforms) {
    await chooseAdAccount(page, platform, platform === 'Meta Ads' ? /Example Meta Shop/ : /Example Shop/);
    await expect(adsRow(page, platform)).toContainText(platform === 'Meta Ads' ? META_CUSTOMER : '1234567890', { timeout: 60_000 });
  }
}

/** Madison's alerts are on the connection of Meta that is chosen now, and none of them is on at another login too. Ad accounts shows no line then. */
const alertsReady = (page: Page) =>
  expect
    .poll(
      async () => {
        const answer = (await (await page.request.get('/api/setup/rules')).json()) as {
          rules?: { customerId: string; state: string; told?: { elsewhere: boolean } }[];
        };
        const meta = answer.rules?.find(({ customerId }) => customerId === META_CUSTOMER);
        return meta && { state: meta.state, elsewhere: meta.told?.elsewhere ?? false };
      },
      { timeout: 120_000 },
    )
    .toEqual({ state: 'ready', elsewhere: false });

/** Monitoring says why the checks stopped, at the top and in the card of the checks, and does not say that all is well. */
async function readsWhy(page: Page, then: string): Promise<void> {
  await page.goto('/');
  await expect(stopped(page).first()).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('#app-content').getByText(then).first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('No open problems')).toHaveCount(0);
  await expectNoSideScroll(page);
}

/** From the button of the message to a connected ad account, with no other choice to make. `rules`: until Madison's alerts are on it too. */
async function connectsAgain(page: Page, { rules = false } = {}): Promise<void> {
  await connectLink(page).first().click();
  await expect(page).toHaveURL(new RegExp(`${ACCOUNTS_PAGE}$`));
  const connect = adsRow(page, 'Meta Ads').getByRole('button', { name: 'Connect Meta Ads' });
  await expect(connect).toBeVisible({ timeout: 60_000 });
  await expectNoSideScroll(page);
  await shot(page, 'ad-accounts-not-connected');
  // The fake's page ends the login at once, and sends the browser back. Then Madison stores the ad account of the new connection.
  const stored = page.waitForResponse(
    (response) => response.request().method() === 'PUT' && new URL(response.url()).pathname === '/api/setup/ad-accounts',
    { timeout: 60_000 },
  );
  await connect.click();
  expect((await stored).ok()).toBe(true);
  await expect(connect).toHaveCount(0, { timeout: 60_000 });
  await expect(page).toHaveURL(new RegExp(`${ACCOUNTS_PAGE}$`), { timeout: 60_000 });
  await expect(adsRow(page, 'Meta Ads')).toContainText(META_CUSTOMER, { timeout: 60_000 });
  await expect(picker(page, 'Meta Ads')).toHaveCount(0, { timeout: 60_000 });
  expect((await fake.connects()).at(-1)).toMatchObject({ platform: 'metaads' });
  // Zernio keeps the alerts of the old connection, but they watch no ads any more: nothing to turn off there.
  if (rules) await alertsReady(page);
  await shot(page, 'ad-accounts-connected-again');
  await page.goto('/');
  await expect(page.locator('#app-content').getByText('Meta Ads is connected again').first()).toBeVisible({ timeout: 60_000 });
  await expect(stopped(page)).toHaveCount(0);
  await expect(connectLink(page)).toHaveCount(0);
  await shot(page, 'monitoring-connected-again');
}

for (const [name, viewport, platforms] of [
  ['one ad account, on a phone', PHONE, ['Meta Ads']],
  ['two ad accounts, on a computer', DESKTOP, ['Google Ads', 'Meta Ads']],
] as const)
  test(`self-hosted, ${name}: from the message to running checks`, async ({ page }) => {
    await freshMadison();
    await signedIn(page);
    await expect(step(page, 2)).toBeVisible({ timeout: 60_000 });
    seedSetupDone();
    await choose(page, [...platforms]);
    await alertsReady(page);
    await fake.scenario(withoutMeta());
    seedStopped(META_CUSTOMER);
    await page.setViewportSize(viewport);
    await readsWhy(page, 'Connect it again to start the checks.');
    await shot(page, 'monitoring-stopped');
    await connectsAgain(page, { rules: true });

    // The next check starts them again: here the one that a person starts.
    await page.setViewportSize(DESKTOP);
    await page.getByRole('tab', { name: 'Runs', exact: true }).click();
    await page
      .getByRole('button', { name: /Run the hourly checks now|Run check/i })
      .first()
      .click();
    await expect(page.getByText('Meta Ads is connected again')).toHaveCount(0, { timeout: 120_000 });
    await page.goto('/');
    await expect(page.locator('#app-content')).toBeVisible({ timeout: 60_000 });
    await page.getByRole('tab', { name: 'Signals', exact: true }).click();
    await page.getByRole('button', { name: 'More on this list' }).click();
    await page.getByRole('menuitem', { name: 'History' }).click();
    const again = page.getByText('Checks started again').first();
    await expect(again).toBeVisible({ timeout: 60_000 });
    for (const size of [PHONE, DESKTOP]) {
      await page.setViewportSize(size);
      await again.scrollIntoViewIfNeeded();
      // The whole label: its column does not cut it.
      await expect(again).toBeInViewport({ ratio: 1 });
    }
    await expect(page.getByText(/^Changes made between .+ and .+ are not in this list$/).first()).toBeVisible();
    await expect(page.getByText('Checks stopped').first()).toBeVisible();
    await expect(stopped(page)).toHaveCount(0);
    await shot(page, 'history');
  });

test.describe('hosted', () => {
  test.use({ baseURL: CLOUD_URL });
  const IVY: Person = { sub: 'g-ivy', email: 'ivy@example.org', email_verified: true, name: 'Ivy Example' };
  const target = (): SeedTarget => ({ run: cloudSql, workspace: workspaceOf(IVY.email) });
  const role = (is: 'owner' | 'member') =>
    cloudSql(`UPDATE madison_members SET role = '${is}' WHERE user_id = (SELECT id FROM madison_auth_users WHERE email = '${IVY.email}')`);
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    startCloud();
    await fake.reset();
    await fake.scenario(usual());
    page = await (await browser.newContext({ baseURL: CLOUD_URL })).newPage();
    await fakeTurnstile(page);
  });
  test.afterAll(async () => {
    await page?.context().close();
    await fake.reset();
    stopCloud();
  });

  test('a member reads whom to ask, and has no button', async () => {
    await signInWithGoogle(page, IVY);
    await page.waitForURL((url) => url.pathname === '/setup');
    await expect(storyStep(page, 1)).toBeVisible({ timeout: 60_000 });
    const field = page.getByRole('group', { name: 'Zernio API key' });
    await field.locator('input').fill(KEY);
    await field.getByRole('button', { name: 'Save key' }).click();
    await expect(step(page, 2)).toBeVisible({ timeout: 60_000 });
    seedSetupDone(target());
    await choose(page, ['Google Ads', 'Meta Ads']);
    await fake.scenario(withoutMeta());
    seedStopped(META_CUSTOMER, target());
    role('member');
    await page.setViewportSize(PHONE);
    await readsWhy(page, 'Ask the owner to connect it again.');
    await expect(connectLink(page)).toHaveCount(0);
    await shot(page, 'hosted-member');
  });

  test('an owner connects it again from the message', async () => {
    role('owner');
    await readsWhy(page, 'Connect it again to start the checks.');
    await shot(page, 'hosted-owner');
    await connectsAgain(page);
    await inTheApp(page, '/');
  });
});
