import { expect, type Page } from '@playwright/test';

/** The first alert of `seedMonitoring` (seed.ts): its title, and words that are only in its text and in the finding behind it. */
const ALERT = 'Click price on Example Brand Search is 3.1 times its usual';
const IN_THE_ALERT = 'A new competitor bids on the brand name, so each click costs more.';
/** The fake model says the answer as JSON in JSON, so a quote may have a backslash. */
const IN_THE_FINDING = /usualCpc\\*"\s*:\s*1\.5/;

/** From Monitoring: presses "Ask Madison" on the alert, asks why, and waits for the answer with the text of that alert in it. */
export async function askAboutAlert(page: Page): Promise<void> {
  await page.goto('/');
  // By its own name: the daily brief quotes the alert.
  const alert = page.getByRole('article', { name: ALERT, exact: true });
  await alert.getByRole('button', { name: 'Ask Madison', exact: true }).click({ timeout: 60_000 });
  await page.waitForURL((url) => url.pathname === '/chat', { timeout: 60_000 });
  const box = page.getByRole('textbox', { name: 'Message Madison' });
  // The reference shows as a name, not as `@alert/<id>`.
  await expect(box).toContainText(/Alert/, { timeout: 60_000 });
  // As a person: the cursor is after the reference, and the question follows it.
  await box.press('End');
  await box.pressSequentially('Why did this fire?');
  await page.getByRole('button', { name: 'Send' }).click();
  await page.waitForURL(/conversation=/, { timeout: 60_000 });
  const chat = page.locator('#app-content');
  const answer = chat.getByText(/The tool said: /);
  await expect(answer.or(chat.getByText(/\(Error ID: |Madison stopped before the answer was complete/)).first()).toBeVisible({
    timeout: 150_000,
  });
  await expect(chat).toContainText("Madison's records.");
  await expect(chat).toContainText(IN_THE_ALERT);
  await expect(chat).toContainText(IN_THE_FINDING);
}
