import { expect, test, type Locator, type Page } from '@playwright/test';

import { fake, GOOGLE_CONNECTION, usual } from '../lib/fake';
import { adsRow, chooseAdAccount, finishSetup, step } from '../lib/flow';
import { seedOwnChecks } from '../lib/seed';
import { freshMadison, waitHealthy } from '../lib/stack';
import { shot, signInWith } from '../lib/ui';

/**
 * The rule editor of the Rules page, against the fake Zernio API (its store of `/v2/automations`): make a rule, change it with the choice of
 * campaigns and quiet hours, pause and turn it on, copy it, delete it after the question, see one refusal of Zernio at its field, and change one
 * rule of Madison's own in place. Each test reads the fake's store (`fake.automations()`), so it checks what Madison sent to Zernio and not only
 * what the page shows. No ad account and no rule of Zernio is touched. The screens are saved in the four looks (`shot`).
 */
test.describe.configure({ mode: 'serial' });

/** The Google ad account of the walk, as Madison knows it (`usual()` of e2e/lib/fake.ts writes it `123-456-7890`). */
const CUSTOMER = '1234567890';
const CAMPAIGNS = [
  { id: '7001', name: 'Example Brand Search' },
  { id: '7002', name: 'Example Shopping' },
  { id: '7003', name: 'Example Retargeting' },
];

const NEW_NAME = 'Example spend alert';
const COPY_NAME = `${NEW_NAME} (copy)`;
const MADISON_NAME = '5 - (Google) Cost per click spiked in the last hour';
const MADISON_ID = 'd'.repeat(24);
const RENAMED = `${NEW_NAME} renamed`;

/** A rule of Madison's own, as Zernio lists it. It fits the form: one check an hour, all conditions, only an alert. */
const MADISON_RULE = {
  id: MADISON_ID,
  name: MADISON_NAME,
  version: 'v1',
  status: 'active',
  lastCheckAt: '2026-12-16T09:00:00.000Z',
  trigger: { type: 'schedule', every: '1h' },
  subjects: { each: 'campaign', adAccounts: [{ accountId: GOOGLE_CONNECTION, adAccountId: CUSTOMER }] },
  conditions: { all: [{ metric: 'cpc', window: 'last_3d', op: '>', value: 3 }] },
  alert: { confirmChecks: 2 },
  steps: [{ type: 'notify.send' }],
};

/** A rule of two ad accounts. The page lists it, but it is not deleted here: it is also a rule of the other ad account. */
const TWO_NAME = 'Example rule of two ad accounts';
const TWO_ACCOUNTS = {
  ...MADISON_RULE,
  id: 'e'.repeat(24),
  name: TWO_NAME,
  subjects: {
    each: 'campaign',
    adAccounts: [
      { accountId: GOOGLE_CONNECTION, adAccountId: CUSTOMER },
      { accountId: GOOGLE_CONNECTION, adAccountId: '9876543210' },
    ],
  },
};

let page: Page;
test.beforeAll(async ({ browser }) => {
  // 09-setup-side ends with `docker compose down -v`: the stack starts again here, with an empty database.
  waitHealthy();
  await freshMadison(usual());
  page = await (await browser.newContext()).newPage();
  await signInWith(page);
  await expect(step(page, 2)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: /Choose ad account/ }).first()).toBeVisible({ timeout: 60_000 });
  await chooseAdAccount(page, 'Google Ads', /Example Shop/);
  await expect(adsRow(page, 'Google Ads')).toContainText(CUSTOMER, { timeout: 60_000 });
  await finishSetup(page);
  // Madison makes its own checks in Zernio after the choice. The page lists rules only then.
  await expect
    .poll(async () => (await fake.log()).some((line) => line.startsWith('201 POST /api/v1/ads/rules')), { timeout: 120_000 })
    .toBe(true);
  seedOwnChecks({ [MADISON_ID]: 'cpc-blowout' });
  await fake.scenario({
    userRules: [MADISON_RULE, TWO_ACCOUNTS],
    adObjects: { [CUSTOMER]: { campaigns: CAMPAIGNS } },
  });
});
test.afterAll(async () => {
  await page.context().close();
});

const ruleNamed = async (name: string) => (await fake.automations()).find((rule) => rule.name === name);
const mustHave = async (name: string) => {
  const rule = await ruleNamed(name);
  expect(rule, `the fake's store has "${name}"`).toBeDefined();
  return rule as Record<string, unknown>;
};

/** Opens a rule by its id, as a reload of the page does. */
async function openRule(name: string): Promise<void> {
  const { id } = await mustHave(name);
  await page.goto(`/rules?rule=${id}`);
  await expect(page.getByRole('region', { name })).toBeVisible({ timeout: 60_000 });
}

/** The form, as a sheet with the title of the form. */
const sheet = (title: 'New rule' | 'Edit rule'): Locator => page.getByRole('dialog', { name: title });

/** A toast of the page. */
const toast = (text: string | RegExp) => page.getByText(text).first();

test('create a rule', async () => {
  await page.goto('/rules');
  await expect(page.getByRole('button', { name: 'New rule' })).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'New rule' }).click();
  const form = sheet('New rule');
  await expect(form).toBeVisible();
  await form.getByRole('radio', { name: 'Set it up manually' }).click();
  await form.getByRole('textbox', { name: 'Name', exact: true }).fill(NEW_NAME);
  await form.getByLabel('Condition 1: value', { exact: true }).fill('50');
  await shot(page, 'create');
  await form.getByRole('button', { name: 'Create rule' }).click();
  await expect(toast('Rule created')).toBeVisible({ timeout: 60_000 });
  await expect(form).toHaveCount(0);
  await expect(page.getByText(NEW_NAME).first()).toBeVisible({ timeout: 60_000 });
  const made = await mustHave(NEW_NAME);
  expect(made).toMatchObject({
    kind: 'ad_rule',
    status: 'active',
    trigger: { type: 'schedule', every: '1h' },
    subjects: { each: 'campaign', adAccounts: [{ accountId: GOOGLE_CONNECTION, adAccountId: CUSTOMER }] },
    conditions: { all: [{ metric: 'spend', window: 'last_3d', op: '>', value: 50 }] },
    steps: [{ type: 'notify.send' }],
  });
  const lines = await fake.log();
  expect(lines.filter((line) => line.startsWith('201 POST /v2/automations'))).toHaveLength(1);
  await page.waitForLoadState('networkidle');
  await shot(page, 'list');
});

test("closing a form with edits asks first, in the app's dialog, not the browser's", async () => {
  await page.goto('/rules');
  await page.getByRole('button', { name: 'New rule' }).click();
  const form = sheet('New rule');
  await expect(form).toBeVisible({ timeout: 60_000 });
  await form.getByRole('radio', { name: 'Set it up manually' }).click();
  await form.getByRole('textbox', { name: 'Name', exact: true }).fill('Never saved');
  await page.keyboard.press('Escape');
  const question = page.getByRole('dialog', { name: 'Discard changes?' });
  await expect(question).toBeVisible();
  await shot(page, 'discard-question');
  await question.getByRole('button', { name: 'Keep editing' }).click();
  await expect(question).toHaveCount(0);
  await expect(form.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Never saved');
  await page.keyboard.press('Escape');
  await question.getByRole('button', { name: 'Discard' }).click();
  await expect(form).toHaveCount(0);
});

test('edit a rule: the campaign picker and quiet hours', async () => {
  await openRule(NEW_NAME);
  await page.getByRole('button', { name: `Edit ${NEW_NAME}` }).click();
  const form = sheet('Edit rule');
  await expect(form).toBeVisible();
  // The names come from the v1 lists of the fake: "All campaigns" is the empty choice.
  await form.getByRole('button', { name: 'All campaigns' }).click();
  await page.getByRole('menu').getByText('Example Brand Search', { exact: true }).click();
  await shot(page, 'picker-open');
  await page.keyboard.press('Escape');
  await expect(form).toBeVisible();
  // One pick shows its name on the button; the group says what the picks are for.
  await expect(form.getByRole('group', { name: 'Only these campaigns' })).toContainText('Example Brand Search');
  await form.getByRole('switch', { name: 'Do not check at night' }).click();
  await expect(form.getByLabel('Quiet from', { exact: true })).toHaveValue('22:00');
  await expect(form.getByLabel('Quiet until', { exact: true })).toHaveValue('06:00');
  await form.getByLabel('Condition 1: value', { exact: true }).fill('75');
  await shot(page, 'edit-filled');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(toast('Rule saved')).toBeVisible({ timeout: 60_000 });
  await expect(form).toHaveCount(0);
  const saved = await mustHave(NEW_NAME);
  expect(saved.subjects).toMatchObject({ campaignIds: ['7001'] });
  expect(saved.trigger).toMatchObject({ every: '1h', quietHours: { from: '22:00', to: '06:00' } });
  expect(saved.conditions).toMatchObject({ all: [{ metric: 'spend', value: 75 }] });
  expect(saved.version).toBe('v2');
  // One change: a PATCH with the version that the page looked at.
  expect((await fake.log()).filter((line) => line.includes('PATCH /v2/automations'))).toHaveLength(1);
});

test('pause a rule and turn it on again', async () => {
  await openRule(NEW_NAME);
  const power = page.getByRole('switch', { name: `${NEW_NAME}: on` });
  await expect(power).toBeChecked();
  await shot(page, 'detail-on');
  await power.click();
  await expect(toast('Rule paused')).toBeVisible({ timeout: 60_000 });
  await expect.poll(async () => (await mustHave(NEW_NAME)).status).toBe('paused');
  await expect(power).not.toBeChecked({ timeout: 60_000 });
  await shot(page, 'detail-paused');
  await power.click();
  await expect(toast('Rule turned on')).toBeVisible({ timeout: 60_000 });
  await expect.poll(async () => (await mustHave(NEW_NAME)).status).toBe('active');
  await expect(power).toBeChecked({ timeout: 60_000 });
});

test('duplicate a rule', async () => {
  await openRule(NEW_NAME);
  await page.getByRole('button', { name: `Duplicate ${NEW_NAME}` }).click();
  const form = sheet('New rule');
  await expect(form).toBeVisible();
  // The copy keeps what the form holds: the choice of campaigns, quiet hours and the condition.
  await expect(form.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(COPY_NAME);
  await expect(form.getByLabel('Condition 1: value', { exact: true })).toHaveValue('75');
  await expect(form.getByLabel('Quiet from', { exact: true })).toHaveValue('22:00');
  await shot(page, 'duplicate');
  await form.getByRole('button', { name: 'Create rule' }).click();
  await expect(toast(/Rule (created|saved)/)).toBeVisible({ timeout: 60_000 });
  await expect(form).toHaveCount(0);
  const copy = await mustHave(COPY_NAME);
  const original = await mustHave(NEW_NAME);
  expect(copy.id).not.toBe(original.id);
  expect(copy.subjects).toMatchObject({ campaignIds: ['7001'] });
  expect(copy.trigger).toMatchObject({ quietHours: { from: '22:00', to: '06:00' } });
  expect(copy.conditions).toEqual(original.conditions);
});

test('delete a rule: the question first, then the rule is gone', async () => {
  await openRule(COPY_NAME);
  await page.getByRole('button', { name: `Delete ${COPY_NAME}` }).click();
  await expect(page.getByRole('button', { name: 'Delete rule', exact: true })).toBeVisible();
  await shot(page, 'delete-question');
  // "Keep it" closes the question and the rule stays.
  await page.getByRole('button', { name: 'Keep it' }).click();
  await expect(page.getByRole('button', { name: 'Keep it' })).toHaveCount(0);
  expect(await ruleNamed(COPY_NAME)).toBeDefined();
  await page.getByRole('button', { name: `Delete ${COPY_NAME}` }).click();
  await page.getByRole('button', { name: 'Delete rule', exact: true }).click();
  await expect(toast('Rule deleted')).toBeVisible({ timeout: 60_000 });
  await expect.poll(() => ruleNamed(COPY_NAME)).toBeUndefined();
  // The page goes back to the list, and the other rule is still there.
  await expect(page.getByText(NEW_NAME).first()).toBeVisible({ timeout: 60_000 });
  expect(await ruleNamed(NEW_NAME)).toBeDefined();
  expect((await fake.log()).filter((line) => line.startsWith('200 DELETE /v2/automations'))).toHaveLength(1);
});

test('a refusal of Zernio is shown at its field, and the next save works', async () => {
  await openRule(NEW_NAME);
  await page.getByRole('button', { name: `Edit ${NEW_NAME}` }).click();
  const form = sheet('Edit rule');
  await expect(form).toBeVisible();
  const reason = 'Zernio does not take this name. Use letters and numbers only.';
  await fake.scenario({
    refuseNextWrite: { message: reason, code: 'invalid_field_value', param: 'name', issues: [{ path: 'name', message: reason }] },
  });
  await form.getByRole('textbox', { name: 'Name', exact: true }).fill(RENAMED);
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByText(reason)).toBeVisible({ timeout: 60_000 });
  await expect(form).toBeVisible();
  expect(await ruleNamed(RENAMED)).toBeUndefined();
  await shot(page, 'zernio-refusal');
  // The refusal was used once: the same save goes through now. The field error stays until the field changes, so the name is typed again.
  const name = form.getByRole('textbox', { name: 'Name', exact: true });
  await name.fill('');
  await name.fill(RENAMED);
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(toast('Rule saved')).toBeVisible({ timeout: 60_000 });
  await expect(form).toHaveCount(0);
  const saved = await mustHave(RENAMED);
  expect(saved.version).toMatch(/^v\d+$/);
});

test('a rule of two ad accounts is not deleted here, and the page says why', async () => {
  await openRule(TWO_NAME);
  await page.getByRole('button', { name: `Delete ${TWO_NAME}` }).click();
  await page.getByRole('button', { name: 'Delete rule', exact: true }).click();
  const reason = 'This rule covers more than one ad account. Delete it in Zernio.';
  await expect(page.getByRole('alert').filter({ hasText: reason })).toBeVisible({ timeout: 60_000 });
  await shot(page, 'delete-two-accounts');
  expect(await ruleNamed(TWO_NAME)).toBeDefined();
  expect((await fake.log()).filter((line) => line.includes('DELETE /v2/automations/' + 'e'.repeat(24)))).toHaveLength(0);
  await page.getByRole('button', { name: 'Keep it' }).click();
  await expect(page.getByRole('button', { name: 'Keep it' })).toHaveCount(0);
});

test("a rule of Madison's own is changed in place", async () => {
  const before = await fake.automations();
  await page.goto('/rules');
  const checks = page.getByRole('tab', { name: /Madison.s checks/ });
  await expect(checks).toBeVisible({ timeout: 60_000 });
  await checks.click();
  await page.waitForLoadState('networkidle');
  await shot(page, 'madison-checks');
  await page.goto(`/rules?rule=${MADISON_ID}`);
  await expect(page.getByRole('region', { name: MADISON_NAME })).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: `Edit ${MADISON_NAME}` }).click();
  const form = sheet('Edit rule');
  await expect(form).toBeVisible();
  await expect(form.getByText('Madison made this rule.')).toBeVisible();
  // A check of Madison reads the id of an object by its level: the level stays as it is.
  await expect(form.getByRole('combobox', { name: 'Watch', exact: true })).toBeDisabled();
  await expect(form.getByLabel('Condition 1: value', { exact: true })).toHaveValue('3');
  await form.getByLabel('Condition 1: value', { exact: true }).fill('4');
  await shot(page, 'madison-edit');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(toast('Rule saved')).toBeVisible({ timeout: 60_000 });
  await expect(form).toHaveCount(0);
  const after = await fake.automations();
  // The same rule, with the same id and name, one new version, and no second rule.
  expect(after.map(({ id }) => id).sort()).toEqual(before.map(({ id }) => id).sort());
  const own = after.find(({ id }) => id === MADISON_ID);
  expect(own).toMatchObject({
    name: MADISON_NAME,
    version: 'v2',
    conditions: { all: [{ metric: 'cpc', window: 'last_3d', op: '>', value: 4 }] },
  });
  expect(own?.alert).toMatchObject({ confirmChecks: 2 });
});

/** A rule made in Zernio's own builder with what its conditions can hold: groups, a rank, a usual value, a comparison and custom days. */
const GROUPED_NAME = 'Example grouped rule';
const GROUPED_CONDITIONS = {
  any: [
    {
      all: [
        { metric: 'spend', window: '14_to_8_days_ago', op: '>', value: 200 },
        { metric: 'cpc', window: 'yesterday', op: '>=', value: 1.5, compareTo: 'usual' },
      ],
    },
    { metric: 'ctr', window: 'last_7d', op: 'bottom', value: 5 },
    { metric: 'impressions', window: 'last_7d', op: '>=', value: 50, of: 'usual' },
  ],
};
const GROUPED = {
  ...MADISON_RULE,
  id: 'f'.repeat(24),
  name: GROUPED_NAME,
  status: 'paused',
  conditions: GROUPED_CONDITIONS,
  alert: { confirmChecks: 1 },
};
const NEW_GROUPED = 'Example rule with a group';

/** Rules that are hard to read when their conditions are not: two and three groups, the deepest nesting of Zernio, and what Madison does not know. */
const leaf = (metric: string, window: string, op: string, value: number, more: object = {}) => ({ metric, window, op, value, ...more });
const HARD_TO_READ = {
  'Two groups': {
    any: [
      { all: [leaf('impressions', 'last_3h', '<=', 0), leaf('impressions', 'last_3h', '>=', 50, { of: 'usual' })] },
      {
        all: [
          leaf('spend', 'yesterday', '>=', 40),
          leaf('conversions', 'last_3d', '<=', 0),
          leaf('cpc', 'yesterday', '>', 1.5, { compareTo: 'last_7d' }),
        ],
      },
    ],
  },
  'Three groups': {
    all: [
      { any: [leaf('spend', 'today_so_far', '>', 100), leaf('clicks', 'today_so_far', '>', 500)] },
      { any: [leaf('ctr', 'last_7d', '<', 0.5), leaf('cpm', 'last_7d', '>', 20)] },
      { any: [leaf('day_of_month', 'today', '>=', 15), leaf('budget_used', 'today', '>=', 90)] },
    ],
  },
  'Deepest groups': {
    all: [
      leaf('spend', 'yesterday', '>', 100),
      {
        any: [
          leaf('search_budget_lost_impression_share', 'last_7d', '>', 20),
          { all: [leaf('cpc', '14_to_8_days_ago', '>=', 2, { compareTo: 'usual' }), leaf('conversions', 'last_7d', '<=', 0)] },
        ],
      },
    ],
  },
  'Not known yet': { all: [leaf('spend', 'today', '!=', 5), leaf('new_metric', 'today', '>', 5, { model: 'first_touch' })] },
};

/** Picks an option of a select of the form. */
async function choose(form: Locator, label: string, option: string): Promise<void> {
  await form.getByRole('combobox', { name: label, exact: true }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

test('create a rule with a group of conditions, a rank, a comparison and custom days', async () => {
  await page.goto('/rules');
  await page.getByRole('button', { name: 'New rule' }).click();
  const form = sheet('New rule');
  await expect(form).toBeVisible();
  await form.getByRole('radio', { name: 'Set it up manually' }).click();
  await form.getByRole('textbox', { name: 'Name', exact: true }).fill(NEW_GROUPED);
  await form.getByLabel('Condition 1: value', { exact: true }).fill('50');
  await choose(form, 'Condition 1: days', 'Custom days');
  await form.getByLabel('Condition 1: days: from days ago', { exact: true }).fill('21');
  await form.getByRole('button', { name: 'Add a group', exact: true }).click();
  const group = form.getByRole('group', { name: 'Group 1', exact: true });
  await expect(group.getByText('One of these is enough')).toBeVisible();
  await choose(form, 'Condition 2: metric', 'CPC');
  await choose(form, 'Condition 2: days', 'Yesterday');
  await group.getByRole('button', { name: 'Compare with…' }).first().click();
  await choose(form, 'Condition 2: compared to', '× its usual');
  await form.getByLabel('Condition 2: value', { exact: true }).fill('1.5');
  await choose(form, 'Condition 3: comparison', 'In the bottom');
  await form.getByLabel('Condition 3: value', { exact: true }).fill('5');
  await group.scrollIntoViewIfNeeded();
  await shot(page, 'rulesmatch-new-group');
  // A phone is turned, and turned back, while the form is open: the diagram draws its boxes again each time, and the page goes on.
  const { width, height } = page.viewportSize()!;
  const diagram = form.getByRole('application', { name: `${NEW_GROUPED}: diagram` });
  for (let turn = 0; turn < 3; turn++) {
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(diagram).toBeAttached();
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(diagram).toBeAttached();
  }
  await page.setViewportSize({ width, height });
  await form.getByRole('button', { name: 'Create rule' }).click();
  await expect(toast('Rule created')).toBeVisible({ timeout: 60_000 });
  const made = await mustHave(NEW_GROUPED);
  expect(made.conditions).toEqual({
    all: [
      { metric: 'spend', window: '21_to_8_days_ago', op: '>', value: 50 },
      {
        any: [
          { metric: 'cpc', window: 'yesterday', op: '>', value: 1.5, compareTo: 'usual' },
          { metric: 'spend', window: 'last_3d', op: 'bottom', value: 5 },
        ],
      },
    ],
  });
  await openRule(NEW_GROUPED);
  await shot(page, 'rulesmatch-new-flow');
});

test('the conditions of a rule show as rows, with one box for each group, and nothing is wider than the page', async () => {
  const names = Object.keys(HARD_TO_READ);
  const rules = Object.entries(HARD_TO_READ).map(([name, conditions], index) => ({
    ...GROUPED,
    id: String(index + 1).repeat(24),
    name,
    conditions,
  }));
  await fake.scenario({ userRules: [...(await fake.automations()), ...rules] });
  const says: Record<string, { bars: string[]; rows: string[] }> = {
    'Two groups': { bars: ['AND', 'OR', 'AND'], rows: ['Impressions = 0', 'Usual impressions ≥ 50', 'Spend ≥ 40 USD', 'Conversions = 0'] },
    'Three groups': { bars: ['OR', 'AND', 'OR', 'AND', 'OR'], rows: ['CTR < 0.5%', 'Day of the month ≥ 15', 'Budget used ≥ 90%'] },
    'Deepest groups': { bars: ['AND', 'OR', 'AND'], rows: ['Search share lost to budget > 20%', 'CPC ≥ 2 × usual'] },
    'Not known yet': { bars: ['AND'], rows: ['spend != 5, window today', 'new metric > 5'] },
  };
  for (const name of names) {
    await openRule(name);
    const rule = page.getByRole('region', { name });
    await expect(rule.getByText(/^(AND|OR)$/)).toHaveText(says[name].bars);
    for (const row of says[name].rows) await expect(rule.getByText(row, { exact: true })).toBeVisible();
    await shot(page, `conditions-${name.toLowerCase().replaceAll(' ', '-')}`, { whole: true });
    await page.setViewportSize({ width: 390, height: 844 });
    const card = rule.getByLabel(/^If: /);
    await expect.poll(async () => (await card.boundingBox())?.width ?? 999).toBeLessThanOrEqual(390);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.setViewportSize({ width: 1440, height: 900 });
  }
});

test('a rule made in Zernio with groups opens, edits and saves with every condition kept', async () => {
  await fake.scenario({ userRules: [...(await fake.automations()), GROUPED] });
  await openRule(GROUPED_NAME);
  // The flow view: the rule's own list and the group inside are a box each.
  await expect(page.getByRole('list', { name: 'All of these must be true' }).getByText('CPC ≥ 1.5 × usual', { exact: true })).toBeVisible();
  await expect(page.getByRole('list', { name: 'One of these is enough' }).getByText('CTR in the bottom 5', { exact: true })).toBeVisible();
  await shot(page, 'rulesmatch-zernio-flow');
  await page.getByRole('button', { name: `Edit ${GROUPED_NAME}` }).click();
  const form = sheet('Edit rule');
  await expect(form).toBeVisible();
  await expect(form.getByLabel('Condition 1: days: from days ago', { exact: true })).toHaveValue('14');
  await expect(form.getByRole('combobox', { name: 'Condition 2: compared to', exact: true })).toContainText('× its usual');
  await expect(form.getByRole('combobox', { name: 'Condition 3: comparison', exact: true })).toContainText('In the bottom');
  await expect(form.getByRole('combobox', { name: 'Condition 4: reads', exact: true })).toContainText('Usually');
  await shot(page, 'rulesmatch-zernio-edit');
  await form.getByLabel('Condition 1: value', { exact: true }).fill('250');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(toast('Rule saved')).toBeVisible({ timeout: 60_000 });
  const saved = await mustHave(GROUPED_NAME);
  const [first, ...rest] = GROUPED_CONDITIONS.any;
  const group = first as { all: Array<Record<string, unknown>> };
  expect(saved.conditions).toEqual({ any: [{ all: [{ ...group.all[0], value: 250 }, group.all[1]] }, ...rest] });
  expect(saved.version).toBe('v2');
});
