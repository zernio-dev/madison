import { resolve } from 'node:path';

import { expect, type Page, test } from '@playwright/test';

import { fakeTurnstile, type Person, signInWithGoogle } from '../lib/google';
import { shot } from '../lib/ui';
import { ask } from './chat';
import { newOwner, setCaps, sql, workspaceOf } from './people';

// The safety caps of a workspace are for staff alone: no page of the app names one, a person whose message did not run reads why with no
// number, and the staff page has the alert. The people are made up, and no other spec has them. Stella is the staff (configs.mjs).
const HANA: Person = { sub: 'g-hana', email: 'hana@example.org', email_verified: true, name: 'Hana Example' };
const STELLA: Person = { sub: 'g-stella', email: 'stella@example.org', email_verified: true, name: 'Stella Example' };

/** The caps of a workspace are read again after this time (ROW_FRESH_MS, infra/worker/src/run-limits.ts). */
const CAPS_ARE_READ = 31_000;
/** A cap, a meter or a share of one, in the words that the app had for them. */
const A_LIMIT = /agent time|used today|near the limit|\blimits?\b|\d+% (?:full|used)|\d\S* of \d\S* ?(?:MB|GB|files|tokens|messages)/i;

/** No limit on the page, which fits a narrow phone; the picture of it there. */
async function noLimit(page: Page, name: string): Promise<void> {
  await expect(page.locator('#app-content')).not.toContainText(A_LIMIT);
  await shot(page, name);
  const before = page.viewportSize()!;
  await page.setViewportSize({ width: 360, height: 780 });
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await page.screenshot({ path: resolve(import.meta.dirname, `../screens/no-limits-${name}--360.png`) });
  await page.setViewportSize(before);
}

test('no page shows a limit; a paused workspace says so with no number; staff see the alert', async ({ page, browser }) => {
  await fakeTurnstile(page.context());
  await newOwner(page, HANA);
  const workspaceId = workspaceOf(HANA);
  const alerts = () =>
    sql(`SELECT action FROM madison_audit WHERE workspace_id = '${workspaceId}' AND action LIKE 'limits.%' ORDER BY action`)
      .split('\n')
      .filter(Boolean);

  // One message of ten: a tenth of the cap, so staff hear of it, and the person sees nothing.
  setCaps(workspaceId, { turnsPerDay: 10 });
  await page.waitForTimeout(CAPS_ARE_READ);
  await ask(page, 'Hello, Madison.', 'Hello from the fake model.');
  await expect.poll(alerts, { timeout: 30_000 }).toEqual(['limits.high_use']);
  await noLimit(page, 'chat-works');

  await page.goto('/settings');
  await expect(page.getByRole('region', { name: 'Members' })).toBeVisible({ timeout: 60_000 });
  await noLimit(page, 'settings');

  await page.goto('/brain');
  const largest = page.getByRole('tab', { name: 'Largest files' }).or(page.getByRole('button', { name: 'Largest files' }));
  await expect(largest.first()).toBeVisible({ timeout: 60_000 });
  await noLimit(page, 'brain');
  await largest.first().click();
  await noLimit(page, 'brain-largest-files');

  const staffContext = await browser.newContext();
  try {
    await fakeTurnstile(staffContext);
    const staff = await staffContext.newPage();
    await signInWithGoogle(staff, STELLA);
    await staff.waitForURL((url) => url.pathname === '/setup', { timeout: 60_000 });
    const openStaffPage = async () => {
      await staff.goto(`/admin?q=${workspaceId}`);
      await expect(staff.getByRole('heading', { name: 'Admin', exact: true })).toBeVisible({ timeout: 60_000 });
    };
    const picture = (name: string) =>
      staff.screenshot({ path: resolve(import.meta.dirname, `../screens/no-limits-${name}.png`), fullPage: true });
    await staff.setViewportSize({ width: 1440, height: 900 });
    await openStaffPage();
    await expect(staff.getByText(/^High use .*: 1 of 10 messages in a day/)).toBeVisible();
    await picture('staff-high-use');

    // The cap itself: the message did not run, and the person reads that, with the way to support.
    setCaps(workspaceId, { turnsPerDay: 1 });
    await page.waitForTimeout(CAPS_ARE_READ);
    await ask(
      page,
      'And how is my spend?',
      /Your message did not run\. Madison is paused for this workspace because of unusually high use\./,
    );
    const chat = page.locator('#app-content');
    await expect(
      chat
        .getByRole('link', { name: 'Contact support' })
        .or(chat.getByRole('button', { name: 'Contact support' }))
        .first(),
    ).toBeVisible();
    await noLimit(page, 'chat-paused');
    await expect.poll(alerts, { timeout: 30_000 }).toEqual(['limits.cap_reached', 'limits.high_use']);

    await openStaffPage();
    await expect(staff.getByText(/^Safety cap reached .*: 1 of 1 messages in a day/)).toBeVisible();
    await picture('staff-cap-reached');
    await staff.setViewportSize({ width: 360, height: 780 });
    await picture('staff-cap-reached--360');
  } finally {
    await staffContext.close();
  }
});
