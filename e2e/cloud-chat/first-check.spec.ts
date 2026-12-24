import { expect, type Page, test } from '@playwright/test';

import { fake, usual } from '../lib/fake';
import { adsRow, chooseAdAccount, toLastStep, toastWith } from '../lib/flow';
import { fakeTurnstile, type Person } from '../lib/google';
import { shot } from '../lib/ui';
import { newOwner, openApp, sql, workspaceOf } from './people';

// The first check of a new person, from the last page of the set-up to Monitoring: it waits, runs, ends well and fails. The app puts the
// real order on its queue. The scheduler of this suite runs no check (configs.mjs), so this file writes the runs that it would. The person
// is made up.
test.describe.configure({ mode: 'serial' });

const NOOR: Person = { sub: 'g-noor', email: 'noor@example.org', email_verified: true, name: 'Noor Example' };
const GOOGLE = '1234567890';
const RUN = '00000000000000000000fc01';
const FIRST = 'Your first check is running';
/** The checks that an hourly run does on an ad account of Google. */
const RAN = JSON.stringify(
  Object.fromEntries(['spend-pace', 'zero-delivery', 'status-flip', 'cpc-blowout', 'user-rule'].map((check) => [check, 'ran'])),
);
const FOUND = (opened: number) =>
  `'{"checks":${RAN},"sources":{},"counts":{"opened":${opened},"escalated":0,"resolved":0,"refreshed":0}}'::jsonb`;

const headline = (page: Page, name: string) => page.getByRole('heading', { level: 1, name, exact: true });
const button = (page: Page, kind = 'hourly') => page.getByRole('button', { name: `Run the ${kind} checks now` });
const runs = () => sql(`SELECT count(*) FROM madison_sweeps WHERE workspace_id = '${workspaceOf(NOOR)}'`);
const orders = () =>
  sql(`SELECT pending_findings FROM madison_state WHERE workspace_id = '${workspaceOf(NOOR)}' AND customer_id = 'install:check-orders'`);
const change = (set: string) => sql(`UPDATE madison_sweeps SET ${set} WHERE id = '${RUN}'`);
const starts = () =>
  sql(
    `INSERT INTO madison_sweeps (id, kind, trigger, customer_id, started_at, status, created_at, updated_at, workspace_id) VALUES ('${RUN}', 'hourly', 'cron', '${GOOGLE}', now(), 'running', now(), now(), '${workspaceOf(NOOR)}')`,
  );
const openRuns = async (page: Page) => {
  await page.goto('/');
  await page.getByRole('tab', { name: 'Runs', exact: true }).click({ timeout: 60_000 });
};
/** These tests need one hour of the clock: the start of the next one opens the next check. */
const awayFromTheHour = async (page: Page) => {
  const left = 3_600_000 - (Date.now() % 3_600_000);
  if (left < 90_000) await page.waitForTimeout(left + 1_000);
};

test.beforeAll(async () => {
  await fake.reset();
  await fake.scenario(usual());
});
test.beforeEach(({ context }) => fakeTurnstile(context));

test('from the last page of the set-up: the first check waits, runs, and brings its result by itself', async ({ page }) => {
  await newOwner(page, NOOR);
  await page.goto('/setup');
  await chooseAdAccount(page, 'Google Ads', /Example Shop/);
  await expect(adsRow(page, 'Google Ads')).toContainText(GOOGLE, { timeout: 60_000 });
  // `newOwner` marked the set-up done, to get to Settings. This person ends it now.
  sql(`DELETE FROM madison_state WHERE customer_id = 'install:setup-done' AND workspace_id = '${workspaceOf(NOOR)}'`);
  await page.goto('/setup');
  const open = await toLastStep(page);
  await awayFromTheHour(page);
  await expect(page.getByRole('listitem').filter({ hasText: 'First check' })).toContainText('Now');
  await expect(open).toBeEnabled({ timeout: 60_000 });
  await open.click();

  // It waits on the queue: there is an order and no run.
  await expect(headline(page, FIRST)).toBeVisible({ timeout: 60_000 });
  expect(orders()).toContain(`hourly:${GOOGLE}`);
  expect(runs()).toBe('0');
  await expect(page.getByText(/^Nothing to fix (right now|so far)\.$/)).toHaveCount(0);
  await shot(page, 'first-check-waits');

  starts();
  await openRuns(page);
  await expect(page.getByText(FIRST)).toHaveCount(2);
  await expect(button(page)).toHaveCount(0);
  await expect(button(page, 'daily')).toBeEnabled();
  await shot(page, 'first-check-runs');

  // The scheduler makes the alerts of the chosen ad account by itself, the daily ones too. The words below depend on them.
  const own = `madison_own_rules WHERE workspace_id = '${workspaceOf(NOOR)}' AND customer_id = '${GOOGLE}'`;
  const setUp = `SELECT state FROM madison_rules_setup WHERE workspace_id = '${workspaceOf(NOOR)}' AND customer_id = '${GOOGLE}'`;
  await expect.poll(() => sql(setUp), { timeout: 60_000 }).toBe('ready');
  expect(sql(`SELECT count(*) FROM ${own} AND rule_checks::text LIKE '%cpc-drift%'`)).toBe('1');

  change(`status = 'ok', finished_at = now(), summary = ${FOUND(2)}`);
  // No press and no new load. No daily check has judged the daily alerts: nothing says that all is fine.
  await expect(headline(page, 'No open problems so far')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Not every daily check has run yet.')).toHaveCount(1);
  await expect(page.getByText('Nothing to fix so far.')).toBeVisible();
  await expect(button(page)).toBeEnabled();
  await expect(page.getByText(FIRST)).toHaveCount(0);
  await expect(page.getByText(/checks? did not run/)).toHaveCount(0);
  await shot(page, 'first-check-ended');
  await page.goto('/');
  await expect(headline(page, 'No open problems so far')).toBeVisible({ timeout: 60_000 });
  await shot(page, 'no-problems-so-far');
  await page.getByRole('tab', { name: 'Signals', exact: true }).click();
  await expect(page.getByText('No open problems so far.', { exact: true })).toBeVisible();
  await shot(page, 'no-problems-so-far-signals');

  // With no alert of Madison on the ad account, no daily one waits.
  sql(`DELETE FROM ${own}`);
  await page.goto('/');
  await expect(headline(page, 'No open problems')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('Nothing to fix right now.')).toBeVisible();
  await expect(page.getByText(/so far|Not every daily check/)).toHaveCount(0);
  await shot(page, 'no-problems');
  await openRuns(page);

  // A press just after: that check, with its time and what it found, and no second one.
  await awayFromTheHour(page);
  change('started_at = now(), finished_at = now()');
  const before = [runs(), orders()];
  await button(page).click();
  await expect(toastWith(page, /^The hourly check ran already\. It ended at \d\d:\d\d\./)).toContainText('2 new problems', {
    timeout: 30_000,
  });
  // Next has an empty alert on each page, for screen readers.
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(0);
  await shot(page, 'pressed-just-after-the-end', { only: 'desktop' });
  expect([runs(), orders()]).toEqual(before);
});

test('the first check fails: the page says so, with the next time', async ({ page }) => {
  change(`status = 'failed', summary = NULL, error = 'The check did not run.'`);
  await openApp(page, NOOR);
  await page.goto('/');
  await expect(headline(page, 'Your first check did not finish')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/^Madison tries again at \d\d:\d\d\.$/)).toBeVisible();
  await expect(page.getByText(/^Nothing to fix (right now|so far)\.$/)).toHaveCount(0);
  await shot(page, 'first-check-failed');
});

test('a later check runs, dies and starts again; the other ad account is free meanwhile', async ({ page }) => {
  // The first one ended well three hours ago.
  change(
    `status = 'ok', error = NULL, summary = ${FOUND(0)}, started_at = now() - interval '3 hours', finished_at = now() - interval '3 hours'`,
  );
  sql(
    `INSERT INTO madison_sweeps (id, kind, trigger, customer_id, started_at, status, created_at, updated_at, workspace_id) VALUES ('00000000000000000000fc02', 'hourly', 'cron', '${GOOGLE}', now(), 'running', now(), now(), '${workspaceOf(NOOR)}')`,
  );
  await openApp(page, NOOR);
  // The set-up is done, so without its step the page shows the last one.
  await page.goto('/setup?step=connect');
  await chooseAdAccount(page, 'Meta Ads', /Example Meta Shop/);
  await expect(adsRow(page, 'Meta Ads')).toContainText('5550001', { timeout: 60_000 });
  await awayFromTheHour(page);
  await openRuns(page);
  const platform = page.getByRole('group', { name: 'Ad platform' });
  await platform.getByRole('button', { name: 'Google Ads' }).click();
  await expect(page.getByText('The check is running')).toBeVisible();
  await expect(button(page)).toHaveCount(0);
  await shot(page, 'later-check-runs', { only: 'desktop' });
  await platform.getByRole('button', { name: 'Meta Ads' }).click();
  await expect(button(page)).toBeEnabled();
  await platform.getByRole('button', { name: 'Google Ads' }).click();
  sql(
    `UPDATE madison_sweeps SET status = 'failed', finished_at = now(), error = 'abandoned: closed by this test' WHERE id = '00000000000000000000fc02'`,
  );
  await expect(button(page)).toBeEnabled({ timeout: 30_000 });
  const before = orders();
  await button(page).click();
  await expect(page.getByText('The check is running')).toBeVisible();
  await expect.poll(orders).not.toBe(before);
});
