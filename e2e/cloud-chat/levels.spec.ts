import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

import { type Browser, type BrowserContext, expect, type Locator, type Page, test } from '@playwright/test';

import { fake, usual } from '../lib/fake';
import { fakeTurnstile, type Person } from '../lib/google';
import { answerMedia, MEDIA_HOST } from '../lib/media-host';
import { ask, callTool } from './chat';
import { invite, type Level, newOwner, openApp } from './people';

/**
 * One owner and three teammates, each with a level: Vito views, Cora chats, Alma chats and approves. Cora has an ad staged, Vito reads it,
 * and Alma confirms it. The people are made up, and no other spec has them. Each step has two pictures, `screens/levels-<number>-<what>.png`
 * and the same at 360 px.
 */
const LUZ: Person = { sub: 'g-luz', email: 'luz@example.org', email_verified: true, name: 'Luz Example' };
const VITO: Person = { sub: 'g-vito', email: 'vito@example.org', email_verified: true, name: 'Vito Example' };
const CORA: Person = { sub: 'g-cora', email: 'cora@example.org', email_verified: true, name: 'Cora Example' };
const ALMA: Person = { sub: 'g-alma', email: 'alma@example.org', email_verified: true, name: 'Alma Example' };

const SCREENS = resolve(import.meta.dirname, '../screens');
const AD = 'Spring video';
const MESSAGE = `Stage this video as a new ad: ${MEDIA_HOST}/one.webm\n\n${callTool('mcp__zernio__call_operation', {
  operation_id: 'createAdAccountAd',
  arguments: {
    stage: 'true',
    body: { name: AD, headline: 'Receipts, sorted', body: 'You lose one receipt in ten.', videoUrl: `${MEDIA_HOST}/one.webm` },
  },
})}`;
const LATER = { timeout: 60_000 };
const WIDE = { width: 1440, height: 900 };

const box = (page: Page) => page.getByRole('textbox', { name: 'Message Madison' });
const changes = (page: Page) => page.getByRole('complementary', { name: 'Changes', exact: true });
const members = (page: Page) => page.getByRole('region', { name: 'Members' });
const askLuz = (page: Page, to: string) => page.getByText(`Ask Luz Example (luz@example.org), the owner of the workspace, to ${to}.`);
const statuses = async () => (await fake.adChanges()).map(({ status }) => status);

let count = 0;
/** `drawer`: on a phone the changes are behind this button, and the picture shows them. */
async function picture(page: Page, what: string, { show, drawer }: { show?: Locator; drawer?: 'Review' | 'View' } = {}): Promise<void> {
  count += 1;
  mkdirSync(SCREENS, { recursive: true });
  const name = `levels-${String(count).padStart(2, '0')}-${what}`;
  await show?.scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  await page.screenshot({ path: resolve(SCREENS, `${name}.png`) });
  await page.setViewportSize({ width: 360, height: 780 });
  await page.waitForTimeout(500);
  await show?.scrollIntoViewIfNeeded();
  if (drawer) {
    await page.getByRole('button', { name: drawer, exact: true }).click(LATER);
    await expect(page.getByRole('dialog', { name: 'Changes' })).toBeVisible();
    await page.waitForTimeout(500);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth), `${name} fits a narrow phone`).toBeLessThanOrEqual(360);
  await page.screenshot({ path: resolve(SCREENS, `${name}--360.png`) });
  if (drawer) {
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Changes' })).toHaveCount(0);
  }
  await page.setViewportSize(WIDE);
}

/** The status of a write that the page of this person sends. */
const sends = (page: Page, method: string, path: string, body: object = {}) =>
  page.evaluate(
    async (request) =>
      (
        await fetch(request.path, {
          method: request.method,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(request.body),
        })
      ).status,
    { method, path, body },
  );

async function setLevel(owner: Page, person: Person, level: Level): Promise<void> {
  await owner.goto('/settings');
  const choice = members(owner).getByRole('combobox', { name: `Access level of ${person.email}` });
  await choice.click(LATER);
  await owner.getByRole('option', { name: level, exact: true }).click();
  await expect(choice).toHaveText(level);
  await expect(choice).toBeEnabled(LATER);
}

async function join(browser: Browser, opened: BrowserContext[], person: Person, link: string): Promise<Page> {
  const context = await browser.newContext({ viewport: WIDE });
  opened.push(context);
  await fakeTurnstile(context);
  const page = await context.newPage();
  await openApp(page, person, link);
  // After the login: it stops every request to a host that it does not know, also the check on the login page.
  await answerMedia(page);
  return page;
}

test.describe.configure({ timeout: 12 * 60_000 });
test.beforeEach(async () => {
  await fake.reset();
  await fake.scenario(usual());
});

test('a teammate views, chats, or chats and approves, as the owner chose', async ({ page, browser }) => {
  const opened: BrowserContext[] = [];
  try {
    await page.setViewportSize(WIDE);
    await fakeTurnstile(page.context());
    await newOwner(page, LUZ);

    await page.goto('/settings');
    // An invite starts on the level with which a teammate can do the daily work.
    await expect(members(page).getByRole('combobox', { name: 'Access level', exact: true })).toHaveText('Chat and approve', LATER);
    const vito = await join(browser, opened, VITO, await invite(page, VITO, 'View'));
    const cora = await join(browser, opened, CORA, await invite(page, CORA, 'Chat'));
    const alma = await join(browser, opened, ALMA, await invite(page, ALMA));
    await page.goto('/settings');
    await expect(members(page).getByRole('combobox', { name: `Access level of ${VITO.email}` })).toHaveText('View', LATER);
    await expect(members(page).getByRole('combobox', { name: `Access level of ${ALMA.email}` })).toHaveText('Chat and approve');
    await picture(page, 'the-owner-sets-the-levels', { show: members(page) });

    // Cora has the ad staged. She sees it wait, with nothing to confirm it.
    await ask(cora, MESSAGE, /The tool said: /);
    const chat = cora.url();
    const sessionId = new URL(chat).searchParams.get('conversation')!;
    await changes(cora).getByRole('tab', { name: /^Ads/ }).click(LATER);
    await expect(changes(cora).getByText(AD).first()).toBeVisible(LATER);
    await expect(askLuz(cora, 'let you approve ad changes').first()).toBeVisible();
    await expect(cora.getByRole('button', { name: /^(?:Confirm|Discard) / })).toHaveCount(0);
    await picture(cora, 'a-person-who-chats-cannot-confirm', { drawer: 'View' });
    const [change] = await fake.adChanges();
    const approval = { sessionId, changes: [{ changeId: change!.id, seen: '1' }] };
    expect(await sends(cora, 'POST', '/api/ad-changes/confirmations', approval)).toBe(403);

    // Vito reads the same chat and the same change, with no message box.
    await vito.goto(chat);
    await expect(vito.locator('#app-content').getByText('The tool said: ').first()).toBeVisible(LATER);
    await expect(askLuz(vito, 'let you send messages').first()).toBeVisible();
    await expect(box(vito)).toHaveCount(0);
    await changes(vito).getByRole('tab', { name: /^Ads/ }).click(LATER);
    await expect(changes(vito).getByText(AD).first()).toBeVisible(LATER);
    await expect(vito.getByRole('button', { name: /^(?:Confirm|Discard|New chat|New routine)/ })).toHaveCount(0);
    await picture(vito, 'a-person-who-views-reads-the-chat');
    await picture(vito, 'a-person-who-views-sees-the-change', { drawer: 'View' });
    expect(await sends(vito, 'POST', `/api/chat/sessions/${sessionId}/messages`, { text: 'Hello' })).toBe(403);
    expect(await sends(vito, 'POST', '/api/chat/sessions')).toBe(403);
    expect(await sends(vito, 'POST', '/api/ad-changes/confirmations', approval)).toBe(403);
    for (const [path, name] of [
      ['/', 'monitoring'],
      ['/rules', 'rules'],
      ['/brain', 'brain'],
      ['/settings', 'settings'],
    ] as const) {
      await vito.goto(path);
      await expect(vito.locator('#app-content')).not.toBeEmpty(LATER);
      await vito.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
      await expect(vito.getByRole('button', { name: /^(?:Ask Madison|Run check|New rule|Import|Build my brain|Invite)/ })).toHaveCount(0);
      await picture(vito, `a-person-who-views-${name}`);
    }

    // The owner lowers the level of Alma while she has the question open. Her answer is refused, and says why.
    await alma.goto(chat);
    await changes(alma).getByRole('tab', { name: /^Ads/ }).click(LATER);
    const confirm = changes(alma).getByRole('button', { name: 'Confirm 1 change', exact: true });
    await expect(confirm).toBeEnabled(LATER);
    const yes = alma.getByRole('dialog', { name: 'Confirm 1 change?' }).getByRole('button', { name: 'Confirm 1 change', exact: true });
    await confirm.click();
    await expect(yes).toBeVisible();
    await setLevel(page, ALMA, 'Chat');
    await yes.click();
    await expect(alma.getByText(/You cannot approve ad changes in this workspace\./).first()).toBeVisible(LATER);
    expect(await statuses()).toEqual(['staged']);
    await picture(alma, 'a-level-went-down-while-the-page-was-open', { drawer: 'View' });

    // With her level back, she confirms the ad that Cora had staged.
    await setLevel(page, ALMA, 'Chat and approve');
    await alma.goto(chat);
    await changes(alma).getByRole('tab', { name: /^Ads/ }).click(LATER);
    await picture(alma, 'a-person-who-approves-can-confirm', { drawer: 'Review' });
    await confirm.click(LATER);
    await yes.click();
    await expect.poll(statuses, LATER).toEqual(['confirmed']);
    await fake.endAdJob();
    await changes(alma).getByRole('button', { name: 'Pushed', exact: true }).click(LATER);
    await expect(changes(alma).getByRole('list', { name: 'Pushed ad changes' })).toContainText(AD, LATER);
    await picture(alma, 'the-ad-is-pushed', { drawer: 'View' });
  } finally {
    for (const context of opened) await context.close();
  }
});
