import { type BrowserContext, expect, type Page, type Request } from '@playwright/test';

import { fake } from './fake';

/**
 * "Log in with Zernio" in the browser, for the specs of a hosted Madison. Zernio's page is the fake's (.github/fake-zernio/oauth.mjs),
 * which says yes at once as the person that `scenario.login` names. It knows nothing of the stack that serves the app.
 */

/** Where the fake answers this computer. */
const FAKE = 'http://127.0.0.1:4010';
/** For the browser of a spec: the fake's name in the compose network is this computer. */
export const FAKE_ZERNIO_BY_NAME = '--host-resolver-rules=MAP fake-zernio 127.0.0.1';
/** The rights that each way to Zernio's page asked for, in order. */
export const askedRights: string[][] = [];

/**
 * Madison sends the browser to Zernio's page at `zernio`, a name that this browser cannot reach: the fake's page opens in its place.
 * Playwright does not hand over a request that a redirect of Madison's server made: for that the browser itself must find the name
 * (`FAKE_ZERNIO_BY_NAME`).
 */
export async function zernioAnswers(browser: Page | BrowserContext, zernio: string): Promise<void> {
  // Also a request of a redirect comes by here.
  const note = (request: Request) => {
    const url = new URL(request.url());
    if (url.origin === zernio && url.pathname === '/oauth/authorize')
      askedRights.push((url.searchParams.get('scope') ?? '').split(' ').sort());
  };
  const context = 'newPage' in browser ? browser : browser.context();
  context.on('request', note);
  await browser.route(`${zernio}/oauth/authorize**`, (route) => {
    const url = new URL(route.request().url());
    return route.fulfill({ status: 302, headers: { location: `${FAKE}${url.pathname}${url.search}` } });
  });
}

export const zernioButton = (page: Page) => page.getByRole('button', { name: 'Log in with Zernio' });

/** What the person does at Zernio. `accessSeconds`: how long an access token lives there (an hour, when not set). */
type AtZernio = { refuse?: boolean; readOnly?: boolean; accessSeconds?: number };

/** The login page and the button. better-auth lets one address start about three logins in ten seconds: this waits as it says. */
export async function continueWithZernio(page: Page, person: string, does: AtZernio = {}): Promise<void> {
  await fake.scenario({ login: { person, ...does } });
  await page.goto('/');
  for (let attempt = 0; attempt < 3; attempt++) {
    await expect(zernioButton(page)).toBeEnabled({ timeout: 30_000 });
    const started = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/auth/sign-in/social');
    await zernioButton(page).click();
    const answer = await started;
    if (answer.status() !== 429) return;
    await page.waitForTimeout((Number(answer.headers()['x-retry-after']) || 10) * 1000 + 500);
  }
  throw new Error('the login start was refused with 429 three times');
}
