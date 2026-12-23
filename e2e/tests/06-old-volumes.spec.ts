import { execFileSync } from 'node:child_process';

import { expect, test } from '@playwright/test';

import { inTheApp } from '../lib/account-menu';
import { KEY, usual } from '../lib/fake';
import { freshMadison, ROOT, sql, waitHealthy } from '../lib/stack';
import { shot, signInWith, textOf } from '../lib/ui';

// The browser side of an update with the volumes of an older version: the database has an owner from before, and no stored key.
test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
  await freshMadison(usual());
  sql(
    "insert into madison_auth_users (id, name, email, email_verified, created_at, updated_at) values ('old-owner', 'Owner', 'local-owner', true, now(), now())",
  );
});

test('an owner from an older version and no key on file: nobody gets in, and the page says what to do', async ({ page }) => {
  await signInWith(page, KEY);
  await expect(page.locator('#sign-in-problem')).toContainText('no key on file');
  await expect(page.locator('#sign-in-problem')).toContainText('ZERNIO_API_KEY');
  await expect(page).toHaveURL(/\/$/);
  expect(await textOf(page)).not.toContain(KEY);
  await shot(page, 'sign-in-old-volume');
});

test('with the key in .env, as the older version had it, the same owner gets in', async ({ page }) => {
  execFileSync('docker', ['compose', 'up', '-d', '--wait', '--wait-timeout', '240', 'web'], {
    cwd: ROOT,
    env: { ...process.env, ZERNIO_API_KEY: KEY },
    stdio: 'ignore',
  });
  try {
    await signInWith(page, KEY);
    await inTheApp(page);
    await expect(page.getByRole('button', { name: /Account of/ })).toBeVisible();
  } finally {
    waitHealthy();
  }
});
