import { expect, test, type Page } from '@playwright/test';

import { fake, GOOGLE_CONNECTION, usual } from '../lib/fake';
import { adsRow, chooseAdAccount, finishSetup, step, storyStep, toastWith } from '../lib/flow';
import { seedMonitoring, seedOwnChecks } from '../lib/seed';
import { freshMadison, waitHealthy } from '../lib/stack';
import { shot, signInWith } from '../lib/ui';

/**
 * A rule in plain words, at the starter alerts of the set-up (step 4) and on the Rules page. madison-agentd asks the fake model, which
 * answers one fixed rule (.github/fake-model/server.mjs, `ruleDraftStep`) on the account of the data; the form of the same side panel
 * shows it, and only Create rule saves it, in the fake Zernio's store. No real ad account and no real model is touched.
 */
test.describe.configure({ mode: 'serial' });

const CUSTOMER = '1234567890';
const WORDS = 'Tell me when a campaign spends twice its usual in a day';
const RULE = 'Spend twice the usual';
const PAUSES = 'Pause at twice the usual';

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
  // Madison makes its own checks after the choice; the suggestions wait until it knows them.
  await expect
    .poll(async () => (await fake.log()).some((line) => line.startsWith('201 POST /api/v1/ads/rules')), { timeout: 120_000 })
    .toBe(true);
  seedOwnChecks({});
  seedMonitoring();
});
test.afterAll(async () => {
  await page.context().close();
});

/** The side panel of a new rule: the words, or the form. */
const panel = () => page.getByRole('dialog', { name: 'New rule' });
const words = () => panel().getByRole('textbox', { name: /^The rule, in your words/ });
const nameField = () => panel().getByRole('textbox', { name: 'Name', exact: true });
async function openPanel(scope: Page | ReturnType<typeof storyStep>): Promise<void> {
  const button = scope.getByRole('button', { name: 'New rule' });
  await expect(button).toBeVisible({ timeout: 60_000 });
  await button.click();
  await expect(panel()).toBeVisible({ timeout: 60_000 });
}
async function writeRule(text: string): Promise<void> {
  await words().fill(text);
  await panel().getByRole('button', { name: 'Write the rule' }).click();
}
const stored = async () => (await fake.automations()).find((rule) => rule.name === RULE) as Record<string, unknown> | undefined;

/** Walks the set-up from where it is to the starter alerts: Continue on a required step, Skip on an optional one. */
async function toStarterAlerts(): Promise<void> {
  for (let pass = 0; pass < 6; pass++) {
    const shown = storyStep(page);
    await expect(shown).toBeVisible({ timeout: 60_000 });
    if (/^Step 4 of /.test((await shown.getAttribute('aria-label')) ?? '')) return;
    const skip = shown.getByRole('button', { name: 'Skip', exact: true });
    const go = (await skip.isVisible()) ? skip : shown.getByRole('button', { name: 'Continue', exact: true });
    await expect(go).toBeEnabled({ timeout: 120_000 });
    await go.click();
    await page.waitForTimeout(500);
  }
  throw new Error('The set-up did not reach the starter alerts');
}

test('set-up step 4: the starter alerts by ad account, and a rule in the words of the person, saved only on Create rule', async () => {
  await toStarterAlerts();
  const at = storyStep(page, 4);
  // The suggestions come in a group titled with the ad account's name.
  await expect(at.getByRole('group', { name: /Example Shop/ })).toBeVisible({ timeout: 60_000 });
  await expect(at.getByRole('button', { name: 'New rule' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await shot(page, 'setup-step-4');

  await openPanel(at);
  await expect(panel().getByRole('radio', { name: 'Describe it' })).toBeChecked();
  await expect(words()).toBeFocused();
  await shot(page, 'setup-describe-it');
  await writeRule(WORDS);
  await expect(nameField()).toHaveValue(RULE, { timeout: 120_000 });
  await expect(panel().getByRole('radio', { name: 'Set it up manually' })).toBeChecked();
  await expect(panel().getByText('Alerts when a campaign spends twice what it usually spends in a day.')).toBeVisible();
  // A rule in the form is not saved.
  expect(await stored()).toBeUndefined();
  await shot(page, 'setup-filled-form');

  await panel().getByRole('button', { name: 'Create rule' }).click();
  await expect(toastWith(page, 'Rule created')).toBeVisible({ timeout: 60_000 });
  await expect(panel()).toHaveCount(0);
  expect(await stored()).toMatchObject({
    kind: 'ad_rule',
    status: 'active',
    trigger: { type: 'schedule', every: '1h' },
    subjects: { each: 'campaign', adAccounts: [{ accountId: GOOGLE_CONNECTION, adAccountId: CUSTOMER }] },
    conditions: { all: [{ metric: 'spend', window: 'yesterday', op: '>', value: 2, compareTo: 'usual' }] },
    steps: [{ type: 'notify.send' }],
  });
});

test('words that make no rule say why in one line, keep the words, and save nothing', async () => {
  const before = (await fake.automations()).length;
  await openPanel(storyStep(page, 4));
  await writeRule('Tell me when the reach drops');
  await expect(panel().getByRole('alert')).toHaveText('Madison cannot watch reach in a rule on this platform.', { timeout: 120_000 });
  await expect(words()).toHaveValue('Tell me when the reach drops');
  await shot(page, 'words-make-no-rule');
  expect((await fake.automations()).length).toBe(before);
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: 'Discard changes?' }).getByRole('button', { name: 'Discard' }).click();
  await expect(panel()).toHaveCount(0);
});

test('the Rules page: the choice loses nothing, a changed form is not written over without a question, and Escape asks', async () => {
  await finishSetup(page);
  await page.goto('/rules');
  await openPanel(page);
  await words().fill(WORDS);
  await panel().getByRole('radio', { name: 'Set it up manually' }).click();
  await expect(nameField()).toHaveValue('');
  await shot(page, 'set-it-up-manually');
  await nameField().fill('Set up by hand');
  await panel().getByRole('radio', { name: 'Describe it' }).click();
  await expect(words()).toHaveValue(WORDS);

  const before = (await fake.automations()).length;
  const replace = page.getByRole('dialog', { name: 'Replace the rule in the form?' });
  await panel().getByRole('button', { name: 'Write the rule' }).click();
  await expect(replace).toBeVisible();
  await shot(page, 'replace-question');
  await replace.getByRole('button', { name: 'Keep it' }).click();
  await panel().getByRole('radio', { name: 'Set it up manually' }).click();
  await expect(nameField()).toHaveValue('Set up by hand');
  await panel().getByRole('radio', { name: 'Describe it' }).click();
  await panel().getByRole('button', { name: 'Write the rule' }).click();
  await replace.getByRole('button', { name: 'Replace it' }).click();
  await expect(nameField()).toHaveValue(RULE, { timeout: 120_000 });

  await page.keyboard.press('Escape');
  const discard = page.getByRole('dialog', { name: 'Discard changes?' });
  await discard.getByRole('button', { name: 'Keep editing' }).click();
  await expect(nameField()).toHaveValue(RULE);
  await page.keyboard.press('Escape');
  await discard.getByRole('button', { name: 'Discard' }).click();
  await expect(panel()).toHaveCount(0, { timeout: 30_000 });
  expect((await fake.automations()).length).toBe(before);
});

test('a described rule that pauses campaigns asks before each change, and is saved paused', async () => {
  await openPanel(page);
  await writeRule('Pause a campaign that spends twice its usual in a day');
  await expect(nameField()).toHaveValue(PAUSES, { timeout: 120_000 });
  await expect(panel().getByRole('combobox', { name: 'Before each change' })).toHaveText('Ask me before each change');
  await expect(panel().getByRole('switch', { name: /Turn on after saving/ })).toHaveCount(0);
  await panel().getByRole('button', { name: 'Create rule' }).click();
  await expect(panel()).toHaveCount(0, { timeout: 60_000 });
  expect((await fake.automations()).find((rule) => rule.name === PAUSES)).toMatchObject({ status: 'paused' });
  await expect(page.getByRole('button', { name: new RegExp(PAUSES) })).toContainText('Paused');
  await page.waitForLoadState('networkidle');
  await shot(page, 'saved-paused');
});

test('the review of a rule that pauses campaigns is a side panel, and "Keep it paused" changes nothing', async () => {
  // The fake Zernio has no preview and no replay, so the browser gets a made-up review of the saved rule.
  await page.route('**/api/rules/*/review*', async (route) => {
    const { items } = (await (await page.request.get('/api/rules')).json()) as { items: Array<{ name: string }> };
    await route.fulfill({
      json: {
        rule: items.find(({ name }) => name === PAUSES),
        now: { evaluated: 4, matched: 1, names: ['Example campaign'] },
        past: {
          from: '2026-12-01',
          to: '2026-12-14',
          total: 1,
          unknown: 0,
          blind: false,
          currency: 'USD',
          changes: [{ date: '2026-12-08', name: 'Example campaign', type: 'ads.pause', from: null, to: null }],
          notes: [],
        },
      },
    });
  });
  await page.getByRole('button', { name: new RegExp(PAUSES) }).click();
  await page.getByRole('switch', { name: `${PAUSES}: on` }).click();
  const review = page.getByRole('dialog', { name: `Turn on "${PAUSES}"?` });
  await expect(review.getByText('It asks before each change')).toBeVisible({ timeout: 60_000 });
  await expect(review.getByRole('button', { name: 'Turn on', exact: true })).toBeEnabled();
  await shot(page, 'review-panel');
  await review.getByRole('button', { name: 'Keep it paused' }).click();
  await expect(review).toHaveCount(0);
  expect((await fake.automations()).find((rule) => rule.name === PAUSES)).toMatchObject({ status: 'paused' });
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});
