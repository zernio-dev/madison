import { expect, type Page, test } from '@playwright/test';

import { CLOUD_URL, fakeTurnstile, startCloud, stopCloud } from '../lib/cloud';
import { type Billing, fake, usual } from '../lib/fake';
import { adsRow, chooseAdAccount, openedPicker } from '../lib/flow';
import { expectNoSideScroll, shot } from '../lib/ui';
import { continueWithZernio, FAKE_ZERNIO_BY_NAME, zernioAnswers } from '../lib/zernio-login';

/**
 * A hosted Madison and a Zernio workspace whose 2 free accounts are in use: a new login of an ad platform needs a card first. Zernio says
 * it at the start, or only after the login. The fake says each reason by itself, whatever the date is (.github/fake-zernio/billing.mjs).
 * No card and no real page.
 */
test.describe.configure({ mode: 'serial' });
test.use({ baseURL: CLOUD_URL, launchOptions: { args: [FAKE_ZERNIO_BY_NAME] } });

const FREE = 'Your 2 free Zernio accounts are in use. Add a card in Zernio billing to connect more.';
const BILLING = 'https://zernio.com/dashboard/billing';
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

let page: Page;
const row = () => adsRow(page, 'Google Ads');
const problem = () => row().getByRole('alert');
/** How many logins of an ad platform Madison asked for, also the ones that Zernio refused. */
const starts = async () => (await fake.log()).filter((line) => line.endsWith('POST /v2/connections')).length;
const inSetup = () => expect(page).toHaveURL(new RegExp(`^${CLOUD_URL}/setup(\\?step=connect)?$`));

/** Zernio's billing as the test says, two connected accounts, and the step of the ad accounts. */
async function openStep(billing: Billing | null): Promise<void> {
  await fake.scenario({ ...usual(), billing });
  await page.goto('/setup?step=connect');
  await expect(row().getByRole('button', { name: 'Connect another account' })).toBeEnabled({ timeout: 60_000 });
}
const connect = () => row().getByRole('button', { name: 'Connect another account' }).click();

test.beforeAll(async ({ browser }) => {
  startCloud({ signIn: 'zernio', newWorkspaces: 1 });
  await fake.reset();
  await fake.scenario({ ...usual(), login: null });
  const context = await browser.newContext({ baseURL: CLOUD_URL });
  await fakeTurnstile(context);
  await zernioAnswers(context, 'http://fake-zernio:4010');
  page = await context.newPage();
  await continueWithZernio(page, 'Nora Example');
  await page.waitForURL('**/setup**', { timeout: 60_000 });
});
test.afterAll(async () => {
  await page?.context().close();
  await fake.reset();
  stopCloud();
});

for (const [name, viewport] of [
  ['desktop', DESKTOP],
  ['phone', PHONE],
] as const)
  test(`refused at the start: Zernio billing opens beside Madison, and one press connects after it: ${name}`, async () => {
    await page.setViewportSize(viewport);
    await openStep({ reason: 'free_tier_exceeded', mayChange: true, at: 'start' });
    await connect();
    await expect(problem()).toContainText(FREE, { timeout: 60_000 });
    const way = problem().getByRole('link', { name: 'Open Zernio billing' });
    await expect(way).toHaveAttribute('href', `${BILLING}?add_payment_method=1`);
    await expect(way).toHaveAttribute('target', '_blank');
    await expect(problem().getByRole('button')).toHaveText(['Try again']);
    await expectNoSideScroll(page);
    if (name === 'desktop') await shot(page, 'start');

    // With no card, Zernio gives the same answer. With one, one press connects, of the notice or of the row: the person never left this page.
    await connect();
    await expect(problem()).toContainText(FREE, { timeout: 60_000 });
    await fake.scenario({ billing: null });
    const before = await starts();
    if (name === 'desktop') await problem().getByRole('button', { name: 'Try again' }).click();
    else await connect();
    await expect((await openedPicker(page)).getByRole('option', { name: /Example New Shop/ })).toBeVisible({ timeout: 60_000 });
    expect(await starts()).toBe(before + 1);
    await expect(row().getByText(FREE)).toHaveCount(0);
    if (name === 'desktop') await shot(page, 'after-the-card');
  });

test('a card that Zernio wants to check first: its own reason, and not the card form again', async () => {
  await page.setViewportSize(DESKTOP);
  await openStep({ reason: 'free_tier_exceeded', mayChange: true, at: 'start' });
  await connect();
  await expect(problem()).toContainText(FREE, { timeout: 60_000 });
  await fake.scenario({ billing: { reason: 'card_verification_required', mayChange: true, at: 'start' } });
  await connect();
  await expect(problem()).toContainText('Zernio needs a card check first. Do it in Zernio billing, then connect again.', {
    timeout: 60_000,
  });
  await expect(problem().getByRole('link')).toHaveAttribute('href', `${BILLING}?verify_card=1`);
  await expect(problem().getByRole('button')).toHaveText(['Try again']);
  await shot(page, 'card-check');
});

const OWNER = 'Ask the owner of your Zernio workspace';
/** What the row says and which one page it opens, for each reason, for a person who may change the billing and for one who may not. */
const CASES: {
  reason: Billing['reason'];
  mayChange: boolean;
  start: { text: string; way: string | null };
  back: { text: string; way: string | null };
}[] = [
  {
    reason: 'free_tier_exceeded',
    mayChange: true,
    start: { text: FREE, way: `${BILLING}?add_payment_method=1` },
    back: {
      text: 'Zernio needs a card to connect more accounts. Add one in Zernio billing, then connect again.',
      way: `${BILLING}?add_payment_method=1`,
    },
  },
  {
    reason: 'free_tier_exceeded',
    mayChange: false,
    start: { text: `The 2 free Zernio accounts are in use. ${OWNER} to add a card`, way: null },
    back: { text: `Zernio needs a card to connect more accounts. ${OWNER} to add one`, way: null },
  },
  {
    reason: 'card_verification_required',
    mayChange: true,
    start: { text: 'Zernio needs a card check first. Do it in Zernio billing', way: `${BILLING}?verify_card=1` },
    back: { text: 'Zernio needs a card check first. Do it in Zernio billing', way: `${BILLING}?verify_card=1` },
  },
  {
    reason: 'card_verification_required',
    mayChange: false,
    start: { text: `Zernio needs a card check first. ${OWNER} to do it`, way: null },
    back: { text: `Zernio needs a card check first. ${OWNER} to do it`, way: null },
  },
  {
    reason: 'workspace_billing_required',
    mayChange: true,
    start: { text: 'Your Zernio workspace has no billing yet.', way: `${BILLING}?set_up_billing=1` },
    back: { text: 'Your Zernio workspace has no billing yet. Its owner sets it up in Zernio billing.', way: `${BILLING}?set_up_billing=1` },
  },
  {
    reason: 'workspace_billing_required',
    mayChange: false,
    start: { text: `Your Zernio workspace has no billing yet. ${OWNER} to set it up`, way: null },
    // The way back does not say who the person is.
    back: { text: 'Your Zernio workspace has no billing yet. Its owner sets it up in Zernio billing.', way: `${BILLING}?set_up_billing=1` },
  },
  {
    reason: 'enterprise_required',
    mayChange: true,
    start: { text: 'Your Zernio contract has no room for more accounts.', way: 'https://zernio.com/enterprise' },
    back: { text: 'Your Zernio contract has no room for more accounts.', way: 'https://zernio.com/enterprise' },
  },
];

for (const at of ['start', 'return'] as const)
  test(`each reason has its own sentence, one page to open, and Try again for after it: ${at === 'start' ? 'at the start' : 'on the way back'}`, async () => {
    for (const { reason, mayChange, start, back } of CASES) {
      const { text, way } = at === 'start' ? start : back;
      await openStep({ reason, mayChange, at });
      await connect();
      // The way back ends in Madison, at the step that the person left, and with a clean address.
      await expect(problem()).toContainText(text, { timeout: 60_000 });
      if (at === 'return') await expect(problem()).toContainText('Google Ads is not connected.');
      await inSetup();
      await expect(problem().getByText('payment_required')).toHaveCount(0);
      if (way) {
        await expect(problem().getByRole('link')).toHaveCount(1);
        await expect(problem().getByRole('link')).toHaveAttribute('href', way);
        await expect(problem().getByRole('button')).toHaveText(['Try again']);
      } else await expect(problem().locator(`a[href^="${BILLING}"]`)).toHaveCount(0);
      if (reason !== 'card_verification_required')
        await shot(page, `${at}-${reason.replaceAll('_', '-')}-${mayChange ? 'may-change' : 'asks-owner'}`);
    }
  });

test('an ad account that is in Zernio already is chosen with no new login and no card', async () => {
  await openStep({ reason: 'free_tier_exceeded', mayChange: true, at: 'start' });
  const before = await starts();
  await chooseAdAccount(page, 'Google Ads', /Example Shop/);
  await expect(row()).toContainText('1234567890', { timeout: 60_000 });
  await expect(problem()).toHaveCount(0);
  expect(await starts()).toBe(before);
});
