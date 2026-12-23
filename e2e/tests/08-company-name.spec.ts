import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { both } from '../lib/fake';
import { compose, freshMadison, restartStack, ROOT, waitHealthy } from '../lib/stack';
import { signedIn } from '../lib/ui';

// The company name on the first-run page, for an install that was started with `scripts/setup --browser` and no name: the file of the
// company is still the example (examples/company), as that install leaves it. The next spec starts again from the baseline.
test.describe.configure({ mode: 'serial' });

const COMPANY = join(ROOT, 'company');
const file = () => readFileSync(join(COMPANY, 'madison.yaml'), 'utf8');
const git = (...args: string[]) => execFileSync('git', ['-c', 'safe.directory=*', '-C', COMPANY, ...args], { encoding: 'utf8' }).trim();
const card = (page: import('@playwright/test').Page) => page.getByRole('group', { name: 'Your company' });

test.beforeAll(async () => {
  await freshMadison(both());
  // The company folder of an install that did not get a name, and the services that read its id when they start.
  copyFileSync(join(ROOT, 'examples/company/madison.yaml'), join(COMPANY, 'madison.yaml'));
  git('add', 'madison.yaml');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'The example company');
  compose('restart', 'web', 'scheduler', 'agent');
  waitHealthy();
});

test('the first-run page asks for the company name, and writes it with no change of the id', async ({ page }) => {
  await signedIn(page);
  await expect(page.getByRole('heading', { name: 'Set up Madison' })).toBeVisible();
  await expect(card(page)).toBeVisible();
  // The sidebar shows no name while the file has the example's.
  await expect(page.getByTestId('company-name')).toHaveCount(0);
  await card(page).getByLabel('Company name').fill('  Dani’s Bikes: "the best"  ');
  await card(page).getByRole('button', { name: 'Save name' }).click();
  // The card stays as a done row with the name, and no field.
  await expect(card(page).getByLabel('Company name')).toHaveCount(0, { timeout: 60_000 });
  await expect(card(page)).toContainText('Dani’s Bikes: "the best"');
  // The file has the name as a text, and the id as it was. It is committed on main of company/ by Madison, with nothing left over.
  expect(file()).toMatch(/^ {2}id: acme\b/m);
  expect(file()).toContain('Dani’s Bikes');
  expect(git('log', '-1', '--format=%an|%s')).toMatch(/^Madison.*\|settings: the company is called Dani/);
  expect(git('status', '--porcelain')).toBe('');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Set up Madison' })).toBeVisible();
  await expect(card(page).getByLabel('Company name')).toHaveCount(0);
  // Under the Madison name in the sidebar, as it was typed, without the spaces around it.
  await expect(page.getByTestId('company-name')).toHaveText('Dani’s Bikes: "the best"');
});

test('after a restart the owner still logs in with the key, and the page does not ask for the name again', async ({ page }) => {
  restartStack();
  await signedIn(page);
  await expect(page.getByRole('heading', { name: 'Set up Madison' })).toBeVisible();
  await expect(card(page)).toContainText('Dani’s Bikes');
  await expect(card(page).getByLabel('Company name')).toHaveCount(0);
  expect(file()).toMatch(/^ {2}id: acme\b/m);
});
