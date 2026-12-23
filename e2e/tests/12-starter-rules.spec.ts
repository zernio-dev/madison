import { expect, test, type Page } from '@playwright/test';

import { fake, GOOGLE_CONNECTION, usual } from '../lib/fake';
import { adsRow, chooseAdAccount, finishSetup, step, toastWith } from '../lib/flow';
import { seedMonitoring, seedOwnChecks } from '../lib/seed';
import { freshMadison, sql, waitHealthy } from '../lib/stack';
import { shot, signInWith } from '../lib/ui';

/**
 * The starter rules on the Rules page, against the fake Zernio API: Madison suggests them with limits from the account's numbers (the
 * seeded scorecards) and says why; a denied one goes and stays gone; an accepted one is a rule in the fake's store, turned on and only
 * alerting; Accept all saves the rest. Each test reads the fake's store, so it checks what Madison sent. No real ad account is touched.
 */
test.describe.configure({ mode: 'serial' });

const CUSTOMER = '1234567890';
const SUGGESTED = 'Suggested for your account';

let page: Page;
test.beforeAll(async ({ browser }) => {
  waitHealthy();
  await freshMadison(usual());
  page = await (await browser.newContext()).newPage();
  await signInWith(page);
  await expect(step(page, 2)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: /Choose ad account/ }).first()).toBeVisible({ timeout: 60_000 });
  await chooseAdAccount(page, 'Google Ads', /Example Shop/);
  await expect(adsRow(page, 'Google Ads')).toContainText(CUSTOMER, { timeout: 60_000 });
  await finishSetup(page);
  // Madison makes its own checks after the choice; the suggestions wait until it knows them.
  await expect
    .poll(async () => (await fake.log()).some((line) => line.startsWith('201 POST /api/v1/ads/rules')), { timeout: 120_000 })
    .toBe(true);
  seedOwnChecks({});
  // The numbers the limits come from: made-up scorecards of three campaigns.
  seedMonitoring();
});
test.afterAll(async () => {
  await page.context().close();
});

const suggestions = () => page.getByRole('region', { name: SUGGESTED });
const row = (name: string) => suggestions().getByRole('listitem', { name });
const stored = async (name: string) => (await fake.automations()).find((rule) => rule.name === name) as Record<string, unknown> | undefined;

test('the suggestions show with the numbers behind their limits', async () => {
  await page.goto('/rules');
  await expect(suggestions()).toBeVisible({ timeout: 60_000 });
  await expect(row('Cost per conversion too high')).toContainText(/Cost per conversion was [\d.,]+ [A-Z]{3} from \d+ \w+ to \d+ \w+\./);
  await expect(row('Spend spike')).toContainText(/a day \(median\)/);
  await expect(row('ROAS under break-even')).toContainText('break-even');
  await page.waitForLoadState('networkidle');
  await shot(page, 'suggestions');
});

test('deny one: it goes, and does not come back', async () => {
  await row('ROAS under break-even').getByRole('button', { name: 'Deny' }).click();
  await expect(toastWith(page, '1 rule hidden')).toBeVisible({ timeout: 60_000 });
  await expect(row('ROAS under break-even')).toHaveCount(0);
  expect(sql("select key from madison_rule_suggestion_denials where customer_id = '1234567890'")).toBe('roas-low');
  expect(await stored('ROAS under break-even')).toBeUndefined();
  await page.reload();
  await expect(row('Cost per conversion too high')).toBeVisible({ timeout: 60_000 });
  await expect(row('ROAS under break-even')).toHaveCount(0);
  await shot(page, 'denied');
});

test('accept one: it is a rule in Zernio, turned on, that only alerts', async () => {
  await row('Cost per conversion too high').getByRole('button', { name: 'Accept' }).click();
  await expect(toastWith(page, '1 rule saved and turned on')).toBeVisible({ timeout: 60_000 });
  await expect(row('Cost per conversion too high')).toHaveCount(0);
  const rule = await stored('Cost per conversion too high');
  expect(rule).toMatchObject({
    kind: 'ad_rule',
    status: 'active',
    trigger: { type: 'schedule', every: '1d' },
    subjects: { each: 'campaign', adAccounts: [{ accountId: GOOGLE_CONNECTION, adAccountId: CUSTOMER }] },
    conditions: {
      all: [
        { metric: 'cpa', window: 'last_7d', op: '>' },
        { metric: 'conversions', window: 'last_7d', op: '>=', value: 2 },
      ],
    },
    steps: [{ type: 'notify.send' }],
  });
  await expect(page.getByRole('button', { name: /Cost per conversion too high/ })).toBeVisible({ timeout: 60_000 });
});

test('accept all: every other suggestion is saved, and the list is gone', async () => {
  const names = await suggestions()
    // The rows of its conditions are a list inside a suggestion, without a name.
    .locator('li[aria-label]')
    .evaluateAll((items) => items.map((item) => item.getAttribute('aria-label')));
  expect(names.length).toBeGreaterThan(1);
  await suggestions().getByRole('button', { name: 'Accept all' }).click();
  await expect(toastWith(page, `${names.length} rules saved and turned on`)).toBeVisible({ timeout: 120_000 });
  await expect(suggestions()).toHaveCount(0, { timeout: 60_000 });
  for (const name of names) expect(await stored(name ?? ''), `the fake's store has "${name}"`).toMatchObject({ status: 'active' });
  // Each click is one rule: no rule is made twice.
  expect((await fake.log()).filter((line) => line.startsWith('201 POST /v2/automations'))).toHaveLength(names.length + 1);
  await page.waitForLoadState('networkidle');
  await shot(page, 'accepted-all');
});
