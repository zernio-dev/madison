import { expect, test } from '@playwright/test';

import { inTheAppWithItsMenu } from '../lib/account-menu';
import { fake, usual } from '../lib/fake';
import { finishSetup } from '../lib/flow';
import { fakeTurnstile, type Person } from '../lib/google';
import { shot } from '../lib/ui';
import { walkToBrainStep } from './people';

// The end of the first set-up in the hosted Madison: "Open Madison" opens the app with its menu, with no reload. Its router is not the one
// of the self-hosted app (e2e/tests), so the walk is here too. Each person is new, and nothing in the database is changed for them.

const LARA: Person = { sub: 'g-lara', email: 'lara@example.org', email_verified: true, name: 'Lara Example' };
const PAUL: Person = { sub: 'g-paul', email: 'paul@example.org', email_verified: true, name: 'Paul Example' };

test.beforeAll(async () => {
  await fake.reset();
  await fake.scenario(usual());
});
test.beforeEach(({ page }) => fakeTurnstile(page));

test('"Open Madison" opens Monitoring with the menu', async ({ page }) => {
  await walkToBrainStep(page, LARA);
  await finishSetup(page);
  await inTheAppWithItsMenu(page);
  await shot(page, 'monitoring-with-its-menu');
});

test('"Open Madison" opens the page that the person asked for, with the menu', async ({ page }) => {
  await walkToBrainStep(page, PAUL, '/rules?from=a-mail');
  await finishSetup(page);
  await inTheAppWithItsMenu(page, '/rules');
  expect(new URL(page.url()).search).toBe('?from=a-mail');
});
