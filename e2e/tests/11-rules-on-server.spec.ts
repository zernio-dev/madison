import { expect, test } from '@playwright/test';

import { fake, usual } from '../lib/fake';
import { adsRow, chooseAdAccount } from '../lib/flow';
import { freshMadison, sql } from '../lib/stack';
import { shot, signedIn } from '../lib/ui';

// Madison's own rules are made by the server when an ad account is chosen, and the scheduler tries again after a failure: the page
// only shows how it goes. e2e/compose.yaml makes the wait before a new try 30 seconds. Only the fake Zernio is used: no ad account is changed.
test.describe.configure({ mode: 'serial' });

const rulesMade = async () => (await fake.log()).filter((line) => line.startsWith('201 POST /api/v1/ads/rules')).length;
const stored = () => sql("select state || ' ' || failures from madison_rules_setup");

test('choose an ad account and close the page at once: the server makes the rules all the same', async ({ browser }) => {
  await freshMadison(usual());
  const context = await browser.newContext();
  const page = await context.newPage();
  await signedIn(page);
  await chooseAdAccount(page, 'Google Ads', /Example Shop/);
  await context.close();
  await expect.poll(rulesMade, { timeout: 120_000 }).toBeGreaterThan(0);
  await expect.poll(stored, { timeout: 120_000 }).toBe('ready 0');
});

test('Zernio refuses the first rule: the row says when Madison tries again, and the scheduler makes them then', async ({ page }) => {
  await freshMadison({ ...usual(), refuseRuleCreates: 1 });
  await signedIn(page);
  await chooseAdAccount(page, 'Google Ads', /Example Shop/);
  const line = adsRow(page, 'Google Ads').getByRole('status', { name: 'Alert rules of Google Ads' });
  await expect(line).toContainText('Alert rules not made yet.', { timeout: 120_000 });
  await expect(line).toContainText(/Madison tries again (?:tomorrow )?at \d\d:\d\d/);
  await shot(page, 'setup-rules-retry');
  expect(await rulesMade()).toBe(0);
  expect(stored()).toBe('failed 1');
  await expect.poll(rulesMade, { timeout: 180_000 }).toBeGreaterThan(0);
  await expect.poll(stored, { timeout: 120_000 }).toBe('ready 0');
  await expect(line).toHaveText('Alert rules ready.', { timeout: 120_000 });
});
