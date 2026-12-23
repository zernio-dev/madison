import { expect, test } from '@playwright/test';

import { inTheApp, onTheLoginPage, openAccountMenu } from '../lib/account-menu';
import { KEY, usual } from '../lib/fake';
import { ACCOUNTS_PAGE, adsRow, chooseAdAccount, finishSetup, openPicker, picker, step, storyStep } from '../lib/flow';
import { seedSetupDone } from '../lib/seed';
import { freshMadison, sql, waitHealthy } from '../lib/stack';
import { shot, signedIn, signOut, textOf } from '../lib/ui';

test.describe.configure({ mode: 'serial' });
test.beforeEach(async () => {
  await freshMadison(usual());
});

test('two tabs: a logout in one sends the other to the login page', async ({ context }) => {
  const first = await context.newPage();
  await signedIn(first);
  seedSetupDone();
  const second = await context.newPage();
  await second.goto('/settings');
  await expect(step(second, 1)).toBeVisible({ timeout: 60_000 });
  await signOut(first);
  await onTheLoginPage(first);
  // The second tab has no session now. The next thing it asks for sends it away, with no broken page.
  await second.getByRole('button', { name: 'Check again' }).click();
  await expect(second).toHaveURL(/\/($|\?)/, { timeout: 30_000 });
  await expect(second.getByRole('heading', { name: 'Log in to Madison' })).toBeVisible();
});

test('two tabs at once on the same set-up: both end with the same ad account', async ({ context }) => {
  const first = await context.newPage();
  await signedIn(first);
  const second = await context.newPage();
  await second.goto('/setup');
  await chooseAdAccount(first, 'Google Ads', /Example Shop/);
  await expect(step(first, 2)).toContainText('1234567890', { timeout: 60_000 });
  await second.reload();
  await expect(adsRow(second, 'Google Ads')).toContainText('1234567890', { timeout: 60_000 });
});

test('a reload in the middle of the set-up keeps what was saved, and nothing half done', async ({ page }) => {
  await signedIn(page);
  await expect(step(page, 2)).toBeVisible({ timeout: 60_000 });
  await openPicker(page);
  await page.reload();
  await expect(step(page, 2)).toBeVisible({ timeout: 60_000 });
  await expect(picker(page)).toHaveCount(0);
  await chooseAdAccount(page, 'Google Ads', /Example Shop/);
  await expect(step(page, 2)).toContainText('1234567890', { timeout: 60_000 });
  await page.reload();
  await expect(adsRow(page, 'Google Ads')).toContainText('1234567890', { timeout: 60_000 });
});

test('the back button never shows the app to a logged-out visitor', async ({ page }) => {
  await signedIn(page);
  seedSetupDone();
  await page.goto('/settings');
  await expect(step(page, 1)).toBeVisible({ timeout: 60_000 });
  await page.goBack();
  await expect(page).toHaveURL(/:\d+\/(setup(\?step=connect)?)?$/);
  await page.goForward();
  await expect(page).toHaveURL(/\/settings/);
  await signOut(page);
  await onTheLoginPage(page);
  await page.goBack();
  // Whatever page the history shows, it holds nothing of the owner.
  await page.waitForLoadState('networkidle');
  await expect(page).toHaveURL(/:\d+\/(setup(\?step=connect)?|\?.*)?$/);
  expect(await textOf(page), 'the page of the history shows the owner to a logged-out visitor').not.toContain('Example Person');
  await page.reload();
  await onTheLoginPage(page);
  expect(await textOf(page)).not.toContain('Example Person');
});

test('the logged-in owner who opens the login page is not stuck there', async ({ page }) => {
  await signedIn(page);
  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: 'Log in to Madison' }).or(page.getByRole('heading', { name: 'Set up Madison' })),
  ).toBeVisible();
});

test('until the set-up is finished every page leads to it, and nothing starts; the end opens the page first asked for', async ({
  page,
}) => {
  // Zernio knows this person, and has no ad account of theirs.
  await freshMadison({ ...usual(), connections: [], adAccounts: {} });
  await signedIn(page);
  await expect(step(page, 2)).toBeVisible({ timeout: 60_000 });
  const setUp = page.getByRole('heading', { name: 'Set up Madison' });
  // Typed addresses, old ones and a page that a chat or a mail links to.
  for (const path of ['/', '/chat', '/brain', '/settings', ACCOUNTS_PAGE, '/app/settings', '/rules?from=a-mail']) {
    await page.goto(path);
    await expect(setUp, path).toBeVisible({ timeout: 60_000 });
    await expect(page, path).toHaveURL(/:\d+\/setup(\?|$)/);
  }
  await page.goBack();
  await expect(setUp).toBeVisible({ timeout: 60_000 });
  await page.goForward();
  await expect(page).toHaveURL(/next=%2Frules/);
  // No way to another page, but the menu of the person.
  for (const name of ['Monitoring', 'Chat', 'Rules', 'Brain', 'Ad accounts', 'Settings'])
    await expect(page.getByRole('link', { name, exact: true })).toHaveCount(0);
  const { menu } = await openAccountMenu(page);
  await expect(menu.getByRole('menuitem', { name: 'Log out' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Settings' })).toHaveCount(0);
  await expect(menu.getByRole('menuitem', { name: 'Contact support' })).toBeVisible();
  await shot(page, 'setup-first-menu');
  await page.keyboard.press('Escape');
  // The server refuses what the page does not offer.
  const ask = (path: string, body: object) =>
    page.evaluate(
      async ({ path, body }) => {
        const init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
        const response = await fetch(path, init);
        return { status: response.status, error: ((await response.json()) as { error?: string }).error };
      },
      { path, body },
    );
  expect(await ask('/api/chat/sessions', { title: 'Too early' })).toEqual({ status: 409, error: 'Finish the set-up of Madison first.' });
  expect((await ask('/api/setup/story', { step: 'connect', outcome: 'skipped' })).status).toBe(409);
  expect((await ask('/api/setup/done', {})).status).toBe(409);
  expect(sql('select count(*) from madison_chat_sessions')).toBe('0');

  // With no ad account anywhere there is one way on, and it is not a skip of the step.
  await expect(storyStep(page, 1).getByRole('button', { name: 'Continue', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: /^Skip/ })).toHaveCount(0);
  await shot(page, 'setup-no-ad-account');
  await storyStep(page, 1).getByRole('button', { name: 'Continue without an ad account' }).click();
  await expect(storyStep(page, 1)).toHaveCount(0, { timeout: 60_000 });
  await finishSetup(page);
  await expect(page).toHaveURL(/:\d+\/rules\?from=a-mail$/, { timeout: 60_000 });

  // Each page that needs an ad account says it in one sentence, with the button to connect one.
  await expect(page.getByText('No ad account is connected yet')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('link', { name: 'Connect an ad account' })).toBeVisible();
  await shot(page, 'rules-no-ad-account');
  await page.goto('/');
  await expect(page.getByText('No ad account is chosen yet.')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('link', { name: 'Open Ad accounts' })).toBeVisible();
  await shot(page, 'monitoring-no-ad-account');
  await page.goto(ACCOUNTS_PAGE);
  await expect(adsRow(page, 'Google Ads').getByRole('button', { name: 'Connect Google Ads' })).toBeVisible({ timeout: 60_000 });
  await shot(page, 'ad-accounts-none');

  // A new browser session does not land on the set-up again.
  await page.context().clearCookies();
  await signedIn(page);
  await page.goto('/settings');
  await inTheApp(page, '/settings');
});

test('with no Claude login, Madison stays up, and Settings asks for an Anthropic API key only: no field for a subscription token', async ({
  page,
}) => {
  await signedIn(page);
  // As compose-check/chat.mjs does: the agent starts again without the token.
  const { execFileSync } = await import('node:child_process');
  execFileSync('docker', ['compose', 'up', '-d', '--wait', '--wait-timeout', '120', 'agent'], {
    cwd: new URL('../..', import.meta.url).pathname,
    env: { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: '' },
    stdio: 'ignore',
  });
  try {
    seedSetupDone();
    await page.goto('/settings');
    const row = page.getByRole('group', { name: 'Claude login', exact: true });
    // One open field, for an Anthropic API key. The subscription has no field: only the button that opens Anthropic's login.
    await expect(row.locator('input#anthropic-key')).toBeVisible({ timeout: 60_000 });
    await expect(row.getByRole('button', { name: 'Use your Claude subscription' })).toBeVisible();
    await expect(row.locator('code')).toHaveCount(0);
    await expect(row.locator('input')).toHaveCount(1);
    await expect(page.getByLabel('Claude token')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /token/i })).toHaveCount(0);
    await shot(page, 'settings-claude-signin-needed');
    expect(await textOf(page)).not.toContain(KEY);
  } finally {
    execFileSync('docker', ['compose', 'up', '-d', '--wait', '--wait-timeout', '120', 'agent'], {
      cwd: new URL('../..', import.meta.url).pathname,
      stdio: 'ignore',
    });
    waitHealthy();
  }
});
