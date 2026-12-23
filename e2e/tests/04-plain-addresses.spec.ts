import { expect, type Page, test } from '@playwright/test';

import { inTheApp, onTheLoginPage } from '../lib/account-menu';
import { KEY, usual } from '../lib/fake';
import { seedSetupDone } from '../lib/seed';
import { freshMadison } from '../lib/stack';
import { shot, signedIn, signOut, textOf } from '../lib/ui';

// The addresses of a self-hosted Madison, as its owner lives them. e2e/cloud-chat/addresses.spec.ts is the same for the hosted one.
test.describe.configure({ mode: 'serial' });
let page: Page;
test.beforeAll(async ({ browser }) => {
  await freshMadison(usual());
  page = await (await browser.newContext()).newPage();
});
test.afterAll(async () => {
  await page.context().close();
});

/** Opens an address and says how the browser got there: the status, and whether a redirect led to it. */
const visit = async (path: string) => {
  const response = await page.goto(path);
  return { status: response!.status(), redirected: response!.request().redirectedFrom() !== null };
};

test('the first visit: the login page at /, with no redirect, and after the login the set-up', async () => {
  expect(await visit('/')).toEqual({ status: 200, redirected: false });
  await onTheLoginPage(page);
  await signedIn(page);
  await inTheApp(page, '/setup');
});

test('the second visit: Monitoring at /, with no redirect', async () => {
  seedSetupDone();
  expect(await visit('/')).toEqual({ status: 200, redirected: false });
  await inTheApp(page, '/');
  await expect(page).toHaveTitle(/Monitoring/);
  expect(new URL(page.url()).href).toMatch(/:\d+\/$/);
  await shot(page, 'monitoring-at-root');
  await page.reload();
  await inTheApp(page, '/');
  // The pages of the navigation have the short addresses, and its first one comes back here.
  await page.getByRole('link', { name: 'Rules', exact: true }).first().click();
  await expect(page).toHaveURL(/:\d+\/rules$/);
  await page.getByRole('link', { name: 'Monitoring', exact: true }).first().click();
  await inTheApp(page, '/');
  await expect(page).toHaveTitle(/Monitoring/);
});

test('an address from before still works, with its query', async () => {
  await page.goto('/app/settings?from=a-chat');
  await inTheApp(page, '/settings');
  expect(new URL(page.url()).search).toBe('?from=a-chat');
  await page.goto('/app');
  await inTheApp(page, '/');
  await page.goto('/app/https://other.site');
  await inTheApp(page, '/');
});

test('after the logout, / is the login page, and Back shows nothing of the owner', async () => {
  await page.goto('/rules');
  await inTheApp(page, '/rules');
  await page.goto('/');
  await inTheApp(page, '/');
  await signOut(page);
  await onTheLoginPage(page);
  await shot(page, 'login-at-root');
  for (let back = 0; back < 2; back++) {
    await page.goBack();
    await expect(page.locator('#app-content')).toHaveCount(0, { timeout: 30_000 });
    expect(await textOf(page)).not.toContain('Example Person');
  }
  await page.goto('/');
  await onTheLoginPage(page);
});

test('a page without a session leads to the login, which comes back to it', async () => {
  await page.goto('/settings?from=a-mail');
  await onTheLoginPage(page);
  await expect(page.getByRole('button', { name: 'Log in with Zernio' })).toBeVisible();
  await shot(page, 'login-with-way-back');
  await page.getByRole('button', { name: 'Use an API key' }).click();
  await page.getByLabel('Zernio API key').fill(KEY);
  await page.getByRole('button', { name: 'Open Madison' }).click();
  await inTheApp(page, '/settings');
  expect(new URL(page.url()).search).toBe('?from=a-mail');
});
