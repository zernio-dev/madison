import { expect, type Page, test } from '@playwright/test';

import { fakeTurnstile, type Person } from '../lib/google';
import { shot } from '../lib/ui';
import { openApp, sql, workspaceOf } from './people';

// What a paste puts in the message field, with the browser's own clipboard. No message is sent: no key and no sandbox is needed.

const IDA: Person = { sub: 'g-ida', email: 'ida@example.org', email_verified: true, name: 'Ida Example' };
/** A real 1x1 PNG. */
const PICTURE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/** Puts one thing on the clipboard: a picture, and its text when there is one, as a sheet copies cells. */
const copy = (page: Page, text?: string) =>
  page.evaluate(
    async ({ picture, text }) => {
      const bytes = Uint8Array.from(atob(picture), (char) => char.charCodeAt(0));
      const parts: Record<string, Blob> = { 'image/png': new Blob([bytes], { type: 'image/png' }) };
      if (text !== undefined) parts['text/plain'] = new Blob([text], { type: 'text/plain' });
      await navigator.clipboard.write([new ClipboardItem(parts)]);
    },
    { picture: PICTURE, text },
  );

test('cells of a sheet are pasted as their text, and a picture with no text as a picture', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await fakeTurnstile(page);
  await openApp(page, IDA);
  sql(
    `INSERT INTO madison_state (customer_id, created_at, updated_at, workspace_id) VALUES ('install:setup-done', now(), now(), '${workspaceOf(IDA)}')`,
  );
  await page.goto('/chat');
  const box = page.getByRole('textbox', { name: 'Message Madison' });
  await expect(box).toBeVisible({ timeout: 60_000 });
  const pictures = page.getByRole('group', { name: 'Assets' });

  await copy(page, 'Campaign\tSpend\nSummer Sale\t340');
  await box.click();
  await page.keyboard.press('ControlOrMeta+V');
  await expect(box).toContainText('Campaign');
  await expect(box).toContainText('340');
  await expect(pictures).toHaveCount(0);
  await shot(page, 'paste-cells');

  await copy(page);
  await box.click();
  await page.keyboard.press('ControlOrMeta+V');
  await expect(pictures).toBeVisible();
  await expect(pictures.getByRole('button', { name: /^Remove / })).toHaveCount(1);
  await expect(box).toContainText('340');
  await shot(page, 'paste-picture');
});
