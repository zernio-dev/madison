import { expect, test } from '@playwright/test';

import { inTheApp, onTheLoginPage } from '../lib/account-menu';
import { fakeTurnstile, type Person, signInWithGoogle } from '../lib/google';
import { shot, signOut } from '../lib/ui';
import { skipSetup } from './people';

// The addresses of the hosted Madison on its Workers, for two people one after the other in the same browser: `/` is Monitoring for a
// person with a session and the login page for a visitor, and nobody sees the page of the other.
// No other spec uses these two: the specs share one database, and here each gets a workspace of their own.

const FAYE: Person = { sub: 'g-faye', email: 'faye@example.org', email_verified: true, name: 'Faye Example' };
const UMAR: Person = { sub: 'g-umar', email: 'umar@example.org', email_verified: true, name: 'Umar Example' };

test('two people, one browser: first login, second visit, an old link, logout, Back, and the way back to a page', async ({ page }) => {
  await fakeTurnstile(page);
  const account = (person: Person) => page.getByRole('button', { name: new RegExp(`^Account of ${person.name}`) });
  /** Opens / and says whether a redirect led there. */
  const first = async () => {
    const response = await page.goto('/');
    expect(response!.headers()['cache-control']).toContain('no-store');
    return { status: response!.status(), redirected: response!.request().redirectedFrom() !== null };
  };
  const HERE = { status: 200, redirected: false };

  // The first login of a new person ends at the set-up.
  expect(await first()).toEqual(HERE);
  await onTheLoginPage(page);
  await signInWithGoogle(page, FAYE);
  await inTheApp(page, '/setup');
  skipSetup(FAYE);

  // The second visit, and a link from before.
  expect(await first()).toEqual(HERE);
  await inTheApp(page, '/');
  await expect(page).toHaveTitle(/Monitoring/);
  await expect(account(FAYE)).toBeVisible();
  await shot(page, 'monitoring-at-root');
  await page.goto('/app/chat?conversation=652f1c2e9b1e8a0012345678');
  await inTheApp(page, '/chat');
  await page.goto('/app/settings?from=a-chat');
  await inTheApp(page, '/settings');
  expect(new URL(page.url()).search).toBe('?from=a-chat');
  await page.getByRole('link', { name: 'Monitoring', exact: true }).first().click();
  await inTheApp(page, '/');

  // The logout: the login page at the same address, and Back shows nothing of that person.
  await signOut(page);
  await onTheLoginPage(page);
  await page.goBack();
  await expect(page.locator('#app-content')).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByText(FAYE.email)).toHaveCount(0);
  expect(await first()).toEqual(HERE);
  await onTheLoginPage(page);
  await shot(page, 'login-at-root');

  // The next person at the same address.
  await signInWithGoogle(page, UMAR);
  await inTheApp(page, '/setup');
  skipSetup(UMAR);
  expect(await first()).toEqual(HERE);
  await inTheApp(page, '/');
  await expect(account(UMAR)).toBeVisible();
  await expect(page.getByText(FAYE.name)).toHaveCount(0);
  await signOut(page);
  await onTheLoginPage(page);

  // A page without a session: the login, and then that page with its query.
  await signInWithGoogle(page, FAYE, '/settings?from=a-mail');
  await inTheApp(page, '/settings');
  expect(new URL(page.url()).search).toBe('?from=a-mail');
  await expect(account(FAYE)).toBeVisible();
});
