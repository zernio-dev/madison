import { expect, test, type Page } from '@playwright/test';

import { inTheAppWithItsMenu } from '../lib/account-menu';
import { CLOUD_URL, cloudSql, fakeTurnstile, type Person, signInWithGoogle, startCloud, stopCloud, workspaceOf } from '../lib/cloud';
import { fake, GOOGLE_CONNECTION, KEY, usual } from '../lib/fake';
import { CONTINUE, adsRow, chooseAdAccount, modelPanel, step, storyStep, toastWith, typeModelKey } from '../lib/flow';
import { KEYS } from '../lib/provider-keys';
import { seedMonitoring, seedOwnChecks, type SeedTarget } from '../lib/seed';
import { shot } from '../lib/ui';

/**
 * A person who uses Zernio already (a Zernio API key, and ad accounts connected in Zernio) opens the hosted Madison
 * (MADISON_MODE=cloud, `web-cloud`) for the first time, with Log in with Google, against the fake Zernio API and the fake model.
 *
 * (b) No rules in Zernio yet: the set-up takes the key, finds the ad accounts in Zernio, takes the model's key, and suggests starter
 * rules with limits from the account's numbers. One is accepted, one denied; Monitoring and Rules show the accepted one.
 * (c) Rules in Zernio already: they show as the person's own, with Madison's follow switch; no suggestion repeats one of them; a
 * rule of Madison's own is not in the person's list; an accept and a deny hold after a reload.
 *
 * Each case has a workspace of its own on a new cloud (the cloud makes one new workspace a day). The numbers that the limits come
 * from are made-up scorecards (`seedMonitoring`): the cloud's hourly sweeps do not run here. Every rule is written to the fake.
 */
// Each case is a walk of its own, in order, on a stack of its own (`startCloud` in its beforeAll): a failure in (b) does not stop (c).
test.use({ baseURL: CLOUD_URL });

const CUSTOMER = '1234567890';
const SUGGESTED = 'Suggested for your account';
const DORA: Person = { sub: 'g-dora', email: 'dora@example.org', email_verified: true, name: 'Dora Example' };
const ELI: Person = { sub: 'g-eli', email: 'eli@example.org', email_verified: true, name: 'Eli Example' };

/** A rule of the person in Zernio, in v2's shape, on the walk's Google ad account: once a day, only an alert. */
const personRule = (id: string, name: string, conditions: unknown[]) => ({
  id,
  name,
  version: 'v1',
  status: 'active',
  lastCheckAt: '2026-12-20T09:00:00.000Z',
  trigger: { type: 'schedule', every: '1d' },
  subjects: { each: 'campaign', adAccounts: [{ accountId: GOOGLE_CONNECTION, adAccountId: CUSTOMER }] },
  conditions: { all: conditions },
  alert: { confirmChecks: 1 },
  steps: [{ type: 'notify.send' }],
});
/** The same as the starter rule "Delivery stopped", under the person's own name: that suggestion must not come. */
const OUR_DELIVERY = personRule('f'.repeat(24), 'Our delivery check', [
  { metric: 'impressions', window: 'yesterday', op: '<=', value: 0 },
  { metric: 'impressions', window: 'last_7d', op: '>=', value: 1 },
]);
/** A rule that no starter rule is. */
const WEEKEND_CAP = personRule('a1'.repeat(12), 'Weekend spend cap', [{ metric: 'spend', window: 'today', op: '>=', value: 500 }]);
/** A rule with one of Madison's names, which Madison knows as its own: the person's list must not have it. */
const MADISON_ID = 'd'.repeat(24);
const MADISON_RULE = {
  ...personRule(MADISON_ID, '5 - (Google) Cost per click spiked in the last hour', [
    { metric: 'cpc', window: 'last_3d', op: '>', value: 3 },
  ]),
  trigger: { type: 'schedule', every: '1h' },
};

let page: Page;
const target = (email: string): SeedTarget => ({ run: cloudSql, workspace: workspaceOf(email) });
const suggestions = () => page.getByRole('region', { name: SUGGESTED });
const suggestion = (name: string) => suggestions().getByRole('listitem', { name });
/** On the Rules page the suggestions start folded under one line ("6 suggestions"): open it. */
const openSuggestions = async () => {
  const fold = suggestions().getByRole('button', { name: /^\d+ suggestions?$/ });
  await expect(fold).toBeVisible({ timeout: 60_000 });
  if ((await fold.getAttribute('aria-expanded')) !== 'true') await fold.click();
  await expect(fold).toHaveAttribute('aria-expanded', 'true');
};
const stored = async (name: string) => (await fake.automations()).find((rule) => rule.name === name) as Record<string, unknown> | undefined;

/** The step of the set-up with this number, shown, with its title. */
async function atStep(number: number, title: string | RegExp): Promise<void> {
  await expect(storyStep(page, number)).toBeVisible({ timeout: 60_000 });
  await expect(storyStep(page, number).getByRole('heading', { name: title })).toBeVisible();
}

async function press(name: 'Continue' | 'Skip', number: number): Promise<void> {
  const button = storyStep(page, number).getByRole('button', { name: name === 'Continue' ? CONTINUE : name, exact: true });
  await expect(button).toBeEnabled({ timeout: 60_000 });
  await button.click();
  await expect(storyStep(page, number)).toHaveCount(0, { timeout: 60_000 });
}

/** Types a key into the field of Settings that the step shows, and waits for Madison's check. */
async function saveKey(label: 'Zernio API key', key: string): Promise<void> {
  const field = page.getByRole('group', { name: label });
  // The field's group has the label's name too: its one input is the key.
  await field.locator('input').fill(key);
  await field.getByRole('button', { name: 'Save key' }).click();
  // The check mark, or the field is gone and step 1 shows the ad accounts.
  const saved = field.getByRole('img', { name: 'Saved' });
  const adAccounts = step(page, 2);
  // `first()`: both can be there for a moment.
  await expect((label === 'Zernio API key' ? saved.or(adAccounts) : saved).first()).toBeVisible({ timeout: 60_000 });
}

/**
 * Step 1, as a Zernio user does it: the key, then the Google ad account from the list that Zernio gives. Madison then takes or
 * makes its own rules on it, in the request of the choice (the cloud has no other try), and stores them as its own.
 */
async function connectZernio(person: Person): Promise<void> {
  await atStep(1, 'Connect your ads');
  await saveKey('Zernio API key', KEY);
  await expect(step(page, 2)).toBeVisible({ timeout: 60_000 });
  await expect(adsRow(page, 'Google Ads').getByRole('button', { name: 'Choose ad account' })).toBeVisible({ timeout: 60_000 });
  await shot(page, `${person.sub}-key-saved`);
  await chooseAdAccount(page, 'Google Ads', /Example Shop/);
  await expect(adsRow(page, 'Google Ads')).toContainText(CUSTOMER, { timeout: 60_000 });
  const workspace = workspaceOf(person.email);
  await expect
    .poll(() => cloudSql(`SELECT count(*) FROM madison_own_rules WHERE workspace_id = '${workspace}' AND customer_id = '${CUSTOMER}'`), {
      timeout: 120_000,
      message: 'Madison stores its own rules of the chosen ad account',
    })
    .toBe('1');
  // The numbers that the limits of the suggestions come from.
  seedMonitoring(target(person.email));
  await shot(page, `${person.sub}-account-chosen`);
}

/** Step 2 is the rules: with no model there is no step for the brain. */
async function toTheRules(): Promise<void> {
  await press('Continue', 1);
  await atStep(2, 'Choose your starter alerts');
}

/** The last step opens Monitoring. `number`: the one of the rules. */
async function finish(number = 2): Promise<void> {
  await press('Continue', number);
  const done = storyStep(page, number + 1).getByRole('button', { name: 'Open Madison' });
  await expect(done).toBeEnabled({ timeout: 120_000 });
  await done.click();
  await inTheAppWithItsMenu(page);
}

test.afterAll(async () => {
  await page?.context().close();
  stopCloud();
});

test.describe('(b) a Zernio user with ad accounts and no rules', () => {
  test.describe.configure({ mode: 'serial' });
  test.beforeAll(async ({ browser }) => {
    startCloud();
    await fake.reset();
    await fake.scenario(usual());
    page = await (await browser.newContext()).newPage();
    await fakeTurnstile(page);
  });

  test('logs in with Google and the set-up opens at the Zernio key', async () => {
    await signInWithGoogle(page, DORA);
    await page.waitForURL((url) => url.pathname === '/setup');
    await atStep(1, 'Connect your ads');
    await shot(page, 'b-set-up-opens');
  });

  test('the key finds the ad accounts in Zernio, and one is chosen', async () => {
    await connectZernio(DORA);
  });

  test("the starter rules come next, with the account's numbers", async () => {
    await toTheRules();
    await expect(suggestions()).toBeVisible({ timeout: 60_000 });
    await expect(suggestion('Cost per conversion too high')).toContainText(/Cost per conversion was [\d.,]+ USD from \d+ \w+ to \d+ \w+\./);
    // Madison's own checks are in Zernio's list too, and they hide none of these: a check that needs a minimum of spend or clicks can
    // stay silent on a small account.
    await expect(suggestion('Spend spike')).toContainText(/a day \(median\)/);
    await expect(suggestion('Cost per click too high')).toBeVisible();
    await page.waitForLoadState('networkidle');
    await shot(page, 'b-suggestions');
  });

  test('a new rule in the set-up: in words, with the key of the model that its panel asks for, or in the form', async () => {
    await storyStep(page, 2).getByRole('button', { name: 'New rule' }).click();
    const panel = page.getByRole('dialog', { name: 'New rule' });
    await expect(panel.getByText('Madison needs your Anthropic API key to write a rule.')).toBeVisible({ timeout: 60_000 });
    await panel.getByRole('button', { name: 'Add the key' }).click();
    await expect(modelPanel(page).getByLabel('Anthropic API key')).toBeVisible({ timeout: 60_000 });
    await shot(page, 'b-model-in-new-rule');
    await typeModelKey(page, KEYS.anthropic);
    // Back in the rule, on the same step: the model is there now.
    await expect(panel.getByRole('textbox', { name: /^The rule, in your words/ })).toBeVisible({ timeout: 60_000 });
    await expect(panel.getByText(/API key/)).toHaveCount(0);
    await panel.getByRole('radio', { name: 'Set it up manually' }).click();
    await expect(panel.getByRole('textbox', { name: 'Name', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
  });

  test('deny one and accept one: both hold after a reload', async () => {
    await suggestion('ROAS under break-even').getByRole('button', { name: 'Deny' }).click();
    await expect(toastWith(page, '1 rule hidden')).toBeVisible({ timeout: 60_000 });
    await suggestion('Cost per conversion too high').getByRole('button', { name: 'Accept' }).click();
    await expect(toastWith(page, '1 rule saved and turned on')).toBeVisible({ timeout: 60_000 });
    expect(await stored('Cost per conversion too high')).toMatchObject({
      status: 'active',
      subjects: { each: 'campaign', adAccounts: [{ accountId: GOOGLE_CONNECTION, adAccountId: CUSTOMER }] },
      steps: [{ type: 'notify.send' }],
    });
    expect(await stored('ROAS under break-even')).toBeUndefined();
    await page.reload();
    // With a model there is a step for the brain, before this one.
    await atStep(2, 'Teach Madison your company');
    await press('Skip', 2);
    await atStep(3, 'Choose your starter alerts');
    await expect(suggestion('Spend spike')).toBeVisible({ timeout: 60_000 });
    await expect(suggestion('ROAS under break-even')).toHaveCount(0);
    await expect(suggestion('Cost per conversion too high')).toHaveCount(0);
    await shot(page, 'b-decided');
  });

  test('Done opens Monitoring, and Rules shows the accepted rule as the person’s', async () => {
    await finish(3);
    await page.waitForLoadState('networkidle');
    await shot(page, 'b-monitoring');
    await page.goto('/rules');
    await expect(page.getByRole('button', { name: /Cost per conversion too high/ })).toBeVisible({ timeout: 60_000 });
    // The rest of the suggestions stay on the Rules page, folded; the denied one does not come back.
    await openSuggestions();
    await expect(suggestion('Spend spike')).toBeVisible();
    await expect(suggestion('ROAS under break-even')).toHaveCount(0);
    await page.waitForLoadState('networkidle');
    await shot(page, 'b-rules');
  });
});

test.describe('(c) a Zernio user whose rules are in Zernio already', () => {
  test.describe.configure({ mode: 'serial' });
  test.beforeAll(async ({ browser }) => {
    await page?.context().close();
    startCloud();
    await fake.reset();
    await fake.scenario({ ...usual(), userRules: [OUR_DELIVERY, WEEKEND_CAP, MADISON_RULE] });
    page = await (await browser.newContext()).newPage();
    await fakeTurnstile(page);
  });

  test('the set-up suggests no rule that the person has already', async () => {
    await signInWithGoogle(page, ELI);
    await page.waitForURL((url) => url.pathname === '/setup');
    await connectZernio(ELI);
    seedOwnChecks({ [MADISON_ID]: 'cpc-blowout' }, CUSTOMER, target(ELI.email));
    await toTheRules();
    await expect(suggestions()).toBeVisible({ timeout: 60_000 });
    await expect(suggestion('Cost per conversion too high')).toBeVisible();
    // The person's "Our delivery check" watches the same as "Delivery stopped".
    await expect(suggestion('Delivery stopped')).toHaveCount(0);
    await page.waitForLoadState('networkidle');
    await shot(page, 'c-suggestions');
  });

  test('accept and deny hold after a reload, and the set-up ends', async () => {
    await suggestion('Spend spike').getByRole('button', { name: 'Accept' }).click();
    await expect(toastWith(page, '1 rule saved and turned on')).toBeVisible({ timeout: 60_000 });
    await suggestion('Low click rate').getByRole('button', { name: 'Deny' }).click();
    await expect(toastWith(page, '1 rule hidden')).toBeVisible({ timeout: 60_000 });
    await page.reload();
    await atStep(2, 'Choose your starter alerts');
    await expect(suggestion('Cost per conversion too high')).toBeVisible({ timeout: 60_000 });
    await expect(suggestion('Spend spike')).toHaveCount(0);
    await expect(suggestion('Low click rate')).toHaveCount(0);
    expect(await stored('Spend spike')).toMatchObject({ status: 'active' });
    expect(await stored('Low click rate')).toBeUndefined();
    await finish();
  });

  test("Rules: the person's rules are theirs, with the follow switch; Madison's own is not among them", async () => {
    await page.goto('/rules');
    for (const name of ['Our delivery check', 'Weekend spend cap', 'Spend spike'])
      await expect(page.getByRole('button', { name: new RegExp(name) })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('button', { name: /Cost per click spiked/ })).toHaveCount(0);
    await openSuggestions();
    await expect(suggestion('Cost per conversion too high')).toBeVisible();
    await expect(suggestion('Delivery stopped')).toHaveCount(0);
    await page.waitForLoadState('networkidle');
    await shot(page, 'c-rules');
    // Madison's checks are a tab of their own.
    await page.getByRole('tab', { name: /Madison's checks/ }).click();
    await expect(page.getByRole('button', { name: /Cost per click spiked/ })).toBeVisible({ timeout: 60_000 });
    await shot(page, 'c-madison-checks');
  });

  test('the follow switch of a person’s rule turns off and holds after a reload', async () => {
    await page.goto(`/rules?rule=${OUR_DELIVERY.id}`);
    const rule = page.getByRole('region', { name: 'Our delivery check' });
    await expect(rule).toBeVisible({ timeout: 60_000 });
    const follows = rule.getByRole('switch', { name: 'Madison follows this rule' });
    await expect(follows).toBeChecked({ timeout: 60_000 });
    await shot(page, 'c-rule-follows');
    await follows.click();
    await expect(follows).not.toBeChecked({ timeout: 60_000 });
    await page.reload();
    await expect(
      page.getByRole('region', { name: 'Our delivery check' }).getByRole('switch', { name: 'Madison follows this rule' }),
    ).not.toBeChecked({
      timeout: 60_000,
    });
    // Only Madison's data changed: the rule in Zernio is on as before.
    expect(await stored('Our delivery check')).toMatchObject({ status: 'active' });
    await shot(page, 'c-rule-not-followed');
  });
});
