import { expect, test } from '@playwright/test';

import { usual } from '../lib/fake';
import { adsRow, chooseAdAccount, finishSetup } from '../lib/flow';
import { askAboutAlert } from '../lib/ask-madison';
import { seedMonitoring } from '../lib/seed';
import { freshMadison, waitHealthy } from '../lib/stack';
import { shot, signInWith } from '../lib/ui';

/**
 * "Ask Madison" on an alert of Monitoring: the chat opens with the alert's reference, the person asks why, and Madison reads that alert
 * from the app before she answers. The fake model calls the tool that the note under the message names, and says what it answered.
 */
test('a person asks about an alert, and Madison reads that alert', async ({ page }) => {
  waitHealthy();
  await freshMadison(usual());
  await signInWith(page);
  await expect(page.getByRole('button', { name: /Choose ad account/ }).first()).toBeVisible({ timeout: 60_000 });
  await chooseAdAccount(page, 'Google Ads', /Example Shop/);
  await expect(adsRow(page, 'Google Ads')).toContainText('1234567890', { timeout: 60_000 });
  await finishSetup(page);
  seedMonitoring();
  await askAboutAlert(page);
  await shot(page, 'ask-madison-alert');
});
