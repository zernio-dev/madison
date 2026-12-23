import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { expect, type Page, test } from '@playwright/test';

import { usual } from '../lib/fake';
import { keepEnv } from '../lib/onboarding';
import { seedNewestRelease, seedSetupDone } from '../lib/seed';
import { freshMadison, ROOT, waitHealthy } from '../lib/stack';
import { expectNoSideScroll, shot, signedIn } from '../lib/ui';

// The owner of a self-hosted Madison learns that there is a newer release: the button in the side menu, the side panel with the command
// of this install, and the switch in Settings. The database has the answer of GitHub already, so no request leaves.
test.describe.configure({ mode: 'serial' });
let putEnvBack: () => void;
test.beforeAll(async () => {
  putEnvBack = keepEnv();
  await freshMadison(usual());
  seedSetupDone();
  seedNewestRelease('9.8.7');
});
test.afterAll(() => {
  putEnvBack();
  waitHealthy();
});

const button = (page: Page) => page.getByRole('button', { name: 'Update to 9.8.7' });
const panel = (page: Page) => page.getByRole('dialog', { name: 'Update to 9.8.7' });
const toggle = (page: Page) => page.getByRole('switch', { name: 'Check for new versions' });

test('the button opens the command of this install, which is a clone, and copies it', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await signedIn(page);
  await expect(button(page)).toBeVisible({ timeout: 30_000 });
  await shot(page, 'button', { only: 'desktop' });
  await button(page).click();
  const command = `cd ${ROOT} && scripts/backup && git describe --tags --always && git fetch --tags && git checkout v9.8.7 && scripts/setup`;
  await expect(panel(page)).toContainText(command);
  await expect(panel(page).getByRole('link', { name: 'What is new' })).toHaveAttribute(
    'href',
    'https://github.com/zernio-dev/madison/releases/tag/v9.8.7',
  );
  await shot(page, 'panel-clone');
  await panel(page).getByRole('button', { name: 'Copy' }).click();
  await expect(panel(page).getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(command);
});

test('an install with npx has one short command', async ({ page }) => {
  await page.route('**/api/updates', async (route) => {
    const answer = await route.fetch();
    const seen = await answer.json();
    await route.fulfill({
      response: answer,
      json: {
        ...seen,
        update: {
          ...seen.update,
          command: 'npx @zernio/madison@latest update',
        },
      },
    });
  });
  await signedIn(page);
  await button(page).click();
  await expect(panel(page)).toContainText('npx @zernio/madison@latest update');
  await shot(page, 'panel-npx');
});

test('on a phone the button is in the menu, and the panel opens over the page', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signedIn(page);
  await expect(async () => {
    if (!(await button(page).isVisible())) await page.getByRole('button', { name: 'Toggle sidebar' }).first().click({ timeout: 2_000 });
    await expect(button(page)).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await shot(page, 'button-phone', { only: 'mobile' });
  await button(page).click();
  await expect(panel(page)).toBeVisible();
  await expectNoSideScroll(page);
});

test('the switch in Settings takes the button away, also after a reload, and brings it back', async ({ page }) => {
  await signedIn(page);
  await page.goto('/settings');
  await expect(toggle(page)).toBeChecked({ timeout: 60_000 });
  await shot(page, 'settings', { show: toggle(page) });
  await toggle(page).click();
  await expect(button(page)).toHaveCount(0);
  await page.reload();
  await expect(toggle(page)).not.toBeChecked({ timeout: 60_000 });
  await expect(button(page)).toHaveCount(0);
  await shot(page, 'settings-off', { show: toggle(page) });
  await toggle(page).click();
  await expect(button(page)).toBeVisible();
});

test('an install that says no command shows the guide', async ({ page }) => {
  const env = resolve(ROOT, '.env');
  writeFileSync(env, readFileSync(env, 'utf8').replace(/^MADISON_UPDATE_COMMAND=.*\n/m, ''));
  waitHealthy();
  await signedIn(page);
  await expect(button(page)).toBeVisible({ timeout: 30_000 });
  await button(page).click();
  await expect(panel(page).getByRole('link', { name: 'How to update' })).toBeVisible();
  await expect(panel(page).getByRole('button', { name: 'Copy' })).toHaveCount(0);
  await shot(page, 'panel-guide');
});
