import { type BrowserContext, expect, type Page } from '@playwright/test';

/**
 * Logging in with Google in the browser, for the specs of a hosted Madison (MADISON_MODE=cloud): Google's consent page, played here,
 * and the login page's own button. The people are made up. It knows nothing of the stack that serves the app: `lib/cloud.ts` starts
 * one on compose, and `cloud-chat/start.sh` one on the Workers.
 */
export type Person = { sub: string; email: string; email_verified: boolean; name: string };

/** Every address that Madison sent the browser to at Google, in order. */
export const authorizeUrls: URL[] = [];

/** Google's consent page: it sends the browser back to Madison with a code that the fake token endpoint turns into this person. */
export async function googleAnswers(page: Page, person: Person): Promise<void> {
  await page.unroute('https://accounts.google.com/**');
  await page.route('https://accounts.google.com/**', async (route) => {
    const asked = new URL(route.request().url());
    authorizeUrls.push(asked);
    const back = new URL(asked.searchParams.get('redirect_uri')!);
    back.searchParams.set('code', `person.${Buffer.from(JSON.stringify(person)).toString('base64url')}`);
    back.searchParams.set('state', asked.searchParams.get('state')!);
    await route.fulfill({ status: 302, headers: { location: back.toString() } });
  });
}

/** The button with Google's mark, or the words of the small line under Zernio's button. */
export const googleButton = (page: Page) => page.getByRole('button', { name: /^(Continue|Log in) with Google$/ });

/**
 * The login page, Turnstile passed (`fakeTurnstile`), and the button pressed. better-auth lets one address start
 * about three logins in ten seconds, and the specs start them faster: on its 429 this waits as it says (`x-retry-after`), passes
 * Turnstile again (a token works once) and presses again. A person sees "Too many tries".
 */
export async function signInWithGoogle(page: Page, person: Person, path = '/'): Promise<void> {
  await googleAnswers(page, person);
  await page.goto(path);
  for (let attempt = 0; attempt < 3; attempt++) {
    await expect(googleButton(page)).toBeEnabled({ timeout: 30_000 });
    const started = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/auth/sign-in/social' && response.request().method() === 'POST',
    );
    await googleButton(page).click();
    const answer = await started;
    if (answer.status() !== 429) return;
    await page.waitForTimeout((Number(answer.headers()['x-retry-after']) || 10) * 1000 + 500);
  }
  throw new Error('the login start was refused with 429 three times');
}

/**
 * Cloudflare's Turnstile widget, faked in the browser too: it passes at once with the dummy token of Cloudflare's test keys, which
 * .github/fake-google takes. The suites on a local stack load no real script: a test must not fail because Cloudflare did
 * not serve it. The smoke test of the live cloud (cloud-smoke) has the real one. Call it before the page opens the login page.
 */
export async function fakeTurnstile(browser: Page | BrowserContext): Promise<void> {
  await browser.route('https://challenges.cloudflare.com/**', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `window.turnstile = (() => {
        const widgets = new Map();
        const pass = (id) => setTimeout(() => widgets.get(id)?.callback('XXXX.DUMMY.TOKEN.XXXX'), 50);
        return {
          render: (element, options) => { const id = String(widgets.size + 1); widgets.set(id, options); pass(id); return id; },
          reset: pass,
          remove: (id) => widgets.delete(id),
        };
      })();`,
    }),
  );
}
