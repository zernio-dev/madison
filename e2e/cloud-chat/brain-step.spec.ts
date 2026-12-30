import { expect, type Page, test } from '@playwright/test';

import { inTheApp } from '../lib/account-menu';
import { fake, usual } from '../lib/fake';
import { readOnBrainMap, storyStep } from '../lib/flow';
import { fakeTurnstile, type Person } from '../lib/google';
import { expectNoSideScroll, shot } from '../lib/ui';
import { invite, openApp, setCaps, skipSetup, sql, walkToBrainStep, workspaceOf } from './people';

// The Brain step of the set-up in the hosted Madison, "From a website", as its people meet it: a new owner walks to it, Madison reads the
// site (the fake Internet's shop.example) with web_fetch in a sandbox, the files wait in the step, and one button publishes them.
// The fake model writes them only when the company-brain skill, Madison's guidelines and the cloud's note reached it, and only with what
// the page said (.github/fake-model/server.mjs, cloudBrainStep).
// A workspace builds more than once here: start.sh has what that needs.
test.describe.configure({ mode: 'serial' });

const IRIS: Person = { sub: 'g-iris', email: 'iris@example.org', email_verified: true, name: 'Iris Example' };
/** A member of Iris's workspace. */
const MILO: Person = { sub: 'g-milo', email: 'milo@example.org', email_verified: true, name: 'Milo Example' };
const VERA: Person = { sub: 'g-vera', email: 'vera@example.org', email_verified: true, name: 'Vera Example' };
const COMPANY_FILE = 'knowledge/business/company.md';
/** Only on the page of shop.example (.github/fake-internet). */
const ON_THE_SITE = 'The autumn sale ends on Sunday';
/** The run's chat, as the step links it. */
let chat = '';

const brainStep = (page: Page) => storyStep(page, 2);
/** Opens Madison's check of keywords that cost money and bring nothing: its limit is a share of the usual spend. */
async function openMoneyCheck(page: Page) {
  await page.goto('/rules');
  await page.getByRole('tab', { name: /Madison's checks/ }).click({ timeout: 60_000 });
  await page.getByRole('button', { name: /Keywords spending without conversions/ }).click({ timeout: 60_000 });
  return page.getByRole('region', { name: /Keywords spending without conversions/ });
}
const stagedList = (page: Page) => brainStep(page).getByRole('list', { name: 'Brain files to publish' });
const chatsOf = (person: Person) => Number(sql(`SELECT count(*) FROM madison_chat_sessions WHERE workspace_id = '${workspaceOf(person)}'`));
const brainFiles = async (page: Page) => {
  const answer = await page.request.get('/api/brain/files');
  expect(answer.status()).toBe(200);
  return answer.text();
};

/** Holds the page's POST to this path until the answer is called, so that every picture has the wait that a person sees. */
async function holdPost(page: Page, path: RegExp): Promise<() => void> {
  let release = () => {};
  const released = new Promise<void>((done) => (release = done));
  await page.route(path, async (route) => {
    if (route.request().method() === 'POST') await released;
    await route.continue();
  });
  return release;
}

/** A POST from the page itself, as its buttons send one. */
const postFrom = (page: Page, path: string, body: unknown, method = 'POST') =>
  page.evaluate(
    async ([to, json, how]) => {
      const response = await fetch(to!, { method: how!, headers: { 'content-type': 'application/json' }, body: json! });
      return { status: response.status, body: await response.text() };
    },
    [path, JSON.stringify(body), method],
  );

/** The brand and this address, and the button. */
async function build(page: Page, website: string): Promise<void> {
  const step = brainStep(page);
  await step.getByLabel('Brand name').fill('Example Shop');
  await step.getByLabel('Website').fill(website);
  await step.getByRole('button', { name: 'Build my brain' }).click();
}

/** The two published files on the Brain page's Files view: CLAUDE.md, then the company file, which stays open. */
async function openPublishedFiles(page: Page): Promise<void> {
  await page.getByRole('tab', { name: 'Files', exact: true }).click({ timeout: 60_000 });
  await page.getByTitle('CLAUDE.md', { exact: true }).click({ timeout: 60_000 });
  await expect(page.getByRole('article', { name: 'CLAUDE.md' })).toContainText(/Example Shop, \S*shop\.example/, { timeout: 60_000 });
  for (const folder of ['knowledge', 'knowledge/business']) {
    const row = page.getByTitle(folder, { exact: true });
    if ((await row.getAttribute('aria-expanded', { timeout: 60_000 })) !== 'true') await row.click();
  }
  await page.getByTitle(COMPANY_FILE, { exact: true }).click();
  await expect(page.getByRole('article', { name: COMPANY_FILE })).toContainText(ON_THE_SITE, { timeout: 60_000 });
}

test.beforeAll(async () => {
  await fake.reset();
  await fake.scenario(usual());
});

test.beforeEach(async ({ page }) => {
  await fakeTurnstile(page);
});

test('a new owner builds the brain from the website: Madison reads the site, and its files wait in the step', async ({ page }) => {
  test.setTimeout(6 * 60_000);
  await walkToBrainStep(page, IRIS);
  const step = brainStep(page);
  await expect(step.getByRole('radio', { name: 'From a website' })).toBeVisible({ timeout: 60_000 });
  await shot(page, 'brain-1-choices');

  // An address of a private network, or of this computer, is refused in the form: no chat starts.
  for (const address of ['http://10.0.0.5/', 'localhost:3000']) {
    await build(page, address);
    await expect(step).toContainText('Enter a web address, like yourbrand.com', { timeout: 30_000 });
  }
  await shot(page, 'brain-2-private-address-refused');
  expect(chatsOf(IRIS)).toBe(0);

  // The step before has the key. The address stayed.
  await expect(step.getByLabel('Anthropic API key')).toHaveCount(0);
  await expect(step.getByLabel('Website')).toHaveValue('localhost:3000');
  const start = await holdPost(page, /\/api\/setup\/brain$/);
  await build(page, 'shop.example');
  await expect(step.getByRole('button', { name: 'Starting…' })).toBeVisible();
  await shot(page, 'brain-3-starting');
  start();
  await expect(step.getByRole('status')).toHaveText('Madison is building your brain.', { timeout: 30_000 });
  // So the count above, which found none, does count them.
  expect(chatsOf(IRIS)).toBe(1);
  await shot(page, 'brain-4-building');

  const ended = /^Madison (wrote|has finished|needs you)/;
  await expect(step.getByRole('status')).toHaveText(ended, { timeout: 180_000 });
  await shot(page, 'brain-5-files');
  chat = (await step.getByRole('link', { name: 'Open the chat' }).getAttribute('href'))!;
  await expect(step.getByRole('status')).toHaveText('Madison wrote 2 brain files. Publish them to use them.');
  await expect(stagedList(page).getByRole('listitem').filter({ hasText: COMPANY_FILE })).toContainText('Added');
  await expect(stagedList(page)).toContainText('CLAUDE.md');
  // The person reads what they publish: the text of a file opens in its row.
  await expect(stagedList(page)).not.toContainText(ON_THE_SITE);
  await stagedList(page)
    .getByRole('button', { name: new RegExp(COMPANY_FILE) })
    .click();
  await expect(stagedList(page)).toContainText(ON_THE_SITE);
  await shot(page, 'brain-5a-file-open');
  // One main button while files wait; leaving them is a second one that says so.
  await expect(step.getByRole('button', { name: 'Continue', exact: true })).toHaveCount(0);
  await expect(step.getByRole('button', { name: 'Continue without publishing' })).toBeVisible();
  // Nothing is in the brain before a person publishes it.
  expect(await brainFiles(page)).not.toContain(COMPANY_FILE);
});

test('until the set-up is finished, the chat of the build is the one page of the app that opens, with the way back only', async ({
  page,
}) => {
  await openApp(page, IRIS, chat);
  await inTheApp(page, '/chat');
  await expect(page.getByRole('tablist', { name: 'Kinds of changes' })).toBeVisible({ timeout: 60_000 });
  for (const name of ['Monitoring', 'Chat', 'Rules', 'Brain', 'Settings', 'Set up'])
    await expect(page.getByRole('link', { name, exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New chat' })).toHaveCount(0);
  await shot(page, 'brain-5b-chat-in-the-set-up');
  // Another chat, a new one, and every other page lead to the set-up, and the server starts nothing.
  for (const path of ['/chat', `/chat?conversation=${'a'.repeat(24)}`, '/brain', '/rules', '/settings']) {
    await page.goto(path);
    await inTheApp(page, '/setup');
  }
  const before = chatsOf(IRIS);
  const waits = { status: 409, body: expect.stringContaining('Finish the set-up of Madison first.') };
  expect(await postFrom(page, '/api/chat/sessions', { title: 'Too early' })).toMatchObject(waits);
  expect(await postFrom(page, `/api/chat/sessions/${'a'.repeat(24)}/messages`, { text: 'Too early' })).toMatchObject(waits);
  expect(chatsOf(IRIS)).toBe(before);
  await page.goto(chat);
  await page.getByRole('link', { name: 'Back to the set-up' }).click();
  await expect(brainStep(page)).toBeVisible({ timeout: 60_000 });
});

test('many files are closed rows that open, a row says when its text is not all here, and with no text there is no Publish', async ({
  page,
}) => {
  const added = (path: string, lines: string[]) => ({
    path,
    status: 'added',
    additions: lines.length,
    deletions: 0,
    diff: [`--- /dev/null`, `+++ b/${path}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`)].join('\n'),
  });
  const names = ['products-and-pricing', 'icp', 'goals-and-targets', 'competitors', 'positioning-and-messaging', 'brand-voice', 'facts'];
  const company = added(COMPANY_FILE, [
    '---',
    'title: The company',
    '---',
    '',
    '# The company',
    '',
    'Example Shop sells garden chairs, tables and lamps. It ships to all of Europe from one warehouse, in two to four days, and takes a chair back for thirty days.',
    `https://shop.example/${'garden-chairs-'.repeat(20)}`,
  ]);
  const long = added('knowledge/products/garden-chair.md', ['# Garden chair', 'Oak, 49 EUR.']);
  const files = [
    {
      path: 'CLAUDE.md',
      status: 'modified',
      additions: 1,
      deletions: 1,
      diff: '--- a/CLAUDE.md\n+++ b/CLAUDE.md\n@@ -3,1 +3,1 @@\n-Not filled in yet.\n+Example Shop, https://shop.example',
    },
    company,
    ...names.map((name) => added(`knowledge/business/${name}.md`, [`# ${name}`, 'Open questions for staff'])),
    {
      path: 'knowledge/products/example-product.md',
      status: 'deleted',
      additions: 0,
      deletions: 1,
      diff: '--- a/x.md\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-# Example',
    },
    { ...long, additions: 900, diff: `${long.diff}\n… (truncated)` },
    {
      path: 'knowledge/products/price-list.md',
      status: 'added',
      additions: 0,
      deletions: 0,
      diff: 'File knowledge/products/price-list.md added: too big to show a diff',
    },
    added('assets/brand/colors.md', ['# Colours']),
    added('assets/copy/taglines-and-headlines.md', ['# Lines']),
  ];
  let diffs = true;
  await page.route(/\/api\/setup\/brain\/[0-9a-f]{24}$/, (route) =>
    route.fulfill({
      json: {
        status: 'idle',
        staged: diffs ? files : files.map((file) => ({ ...file, additions: 0, deletions: 0, diff: '' })),
        version: 'made-up',
        diffs,
        end: null,
      },
    }),
  );
  await openApp(page, IRIS);
  await page.goto('/setup');
  const step = brainStep(page);
  await expect(stagedList(page).getByRole('listitem')).toHaveCount(files.length, { timeout: 60_000 });
  await expect(stagedList(page).getByRole('listitem').filter({ hasText: 'garden-chair.md' })).toContainText('Only the first part');
  await expect(stagedList(page).getByRole('listitem').filter({ hasText: 'price-list.md' })).toContainText('too big, or not text');
  await shot(page, 'brain-5c-many-files', { show: step.getByRole('button', { name: 'Publish to the brain' }) });
  await shot(page, 'brain-5c-not-all-shown', { show: stagedList(page).getByRole('listitem').filter({ hasText: 'price-list.md' }) });
  await stagedList(page)
    .getByRole('button', { name: new RegExp(COMPANY_FILE) })
    .click();
  await expect(stagedList(page)).toContainText('takes a chair back for thirty days');
  await expectNoSideScroll(page);
  await shot(page, 'brain-5d-many-files-open', { show: step.getByRole('button', { name: 'Publish to the brain' }) });

  diffs = false;
  await page.reload();
  await expect(step).toContainText('The text of these files did not load.', { timeout: 60_000 });
  await expect(step.getByRole('button', { name: /^Publish/ })).toHaveCount(0);
  await expect(step.getByRole('link', { name: 'Open the chat' })).toBeVisible();
  await expect(step.getByRole('button', { name: 'Continue without publishing' })).toBeVisible();
  await shot(page, 'brain-5e-no-text');
  diffs = true;
  await step.getByRole('button', { name: 'Retry' }).click();
  await expect(step.getByRole('button', { name: 'Publish to the brain' })).toBeVisible();

  // On a phone the other ways on are under the main button: the person scrolls to them, and goes on without publishing.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(stagedList(page).getByRole('listitem')).toHaveCount(files.length, { timeout: 60_000 });
  const without = step.getByRole('button', { name: 'Continue without publishing' });
  const back = step.getByRole('button', { name: 'Back' });
  await expect(without).not.toBeInViewport();
  await step.getByRole('heading', { name: 'Teach Madison your company' }).hover();
  await page.mouse.wheel(0, 2_000);
  for (const button of [without, back]) await expect(button).toBeInViewport({ ratio: 1 });
  await shot(page, 'brain-5f-end-of-the-page', { only: 'mobile' });
  await without.click();
  await expect(storyStep(page, 3)).toBeVisible({ timeout: 60_000 });
  // And the files still wait on the step before.
  await storyStep(page, 3).getByRole('button', { name: 'Back' }).click();
  await expect(stagedList(page).getByRole('listitem')).toHaveCount(files.length, { timeout: 60_000 });
});

test('a member sees the files in the chat, and the set-up stays the owner’s', async ({ browser, page }) => {
  // The rest of this file is about the app after the set-up, whose steps an owner can open again.
  skipSetup(IRIS);
  await openApp(page, IRIS);
  const link = await invite(page, MILO);
  const context = await browser.newContext();
  const member = await context.newPage();
  await fakeTurnstile(member);
  await openApp(member, MILO, link);
  expect(workspaceOf(MILO)).toBe(workspaceOf(IRIS));

  await member.goto('/setup');
  await expect(member.getByRole('note').filter({ hasText: 'You are a member of this workspace' })).toBeVisible({ timeout: 60_000 });
  await expect(storyStep(member)).toHaveCount(0);
  await shot(member, 'brain-6-member-setup');
  const refused = await postFrom(member, '/api/setup/brain', { brand: 'Example Shop', website: 'shop.example' });
  expect(refused.status).toBe(403);
  expect(refused.body).toMatch(/owner/i);

  // As on a self-hosted Madison, any person of the workspace can publish what a chat wrote.
  await member.goto(chat);
  const kinds = member.getByRole('tablist', { name: 'Kinds of changes' });
  await kinds.getByRole('tab', { name: /^Knowledge/ }).click({ timeout: 60_000 });
  const staged = member.getByRole('complementary', { name: 'Changes', exact: true });
  await expect(staged).toContainText(COMPANY_FILE, { timeout: 60_000 });
  await expect(staged.getByRole('button', { name: 'Publish', exact: true })).toBeEnabled({ timeout: 60_000 });
  await shot(member, 'brain-7-member-chat');
  // On a phone they are in a drawer, in the same rows.
  await member.setViewportSize({ width: 390, height: 844 });
  await member.getByRole('region', { name: 'Waiting for approval' }).getByRole('button', { name: 'Review' }).click();
  const drawer = member.getByRole('dialog', { name: 'Changes' });
  await drawer.getByRole('tab', { name: /^Knowledge/ }).click();
  await expect(drawer).toContainText(COMPANY_FILE);
  await shot(member, 'brain-7b-member-chat-on-a-phone', { only: 'mobile' });
  // The server lets the member publish too: it answers 409, not 403, to a publish of another staged set than the one that waits, and
  // publishes nothing. So the files still wait for the owner, in the next check.
  const other = await postFrom(member, `/api/chat/sessions/${new URL(chat, member.url()).searchParams.get('conversation')}/staged`, {
    decision: 'approve',
    seen: { version: 'another-staged-set', files: {} },
  });
  expect(other).toMatchObject({ status: 409, body: expect.stringContaining('Madison changed these edits') });
  expect(await brainFiles(member)).not.toContain(COMPANY_FILE);
  await context.close();
});

test('the owner publishes the files inside the step, the step is done, and the Brain page has them after a reload', async ({ page }) => {
  await openApp(page, IRIS);
  // The step was left without publishing before: its address opens it.
  await page.goto('/setup?step=brain');
  const step = brainStep(page);
  await expect(stagedList(page)).toContainText(COMPANY_FILE, { timeout: 60_000 });
  const publish = await holdPost(page, /\/api\/chat\/sessions\/[^/]+\/staged$/);
  await step.getByRole('button', { name: 'Publish to the brain' }).click();
  await expect(step.getByRole('button', { name: 'Publishing…' })).toBeVisible();
  await shot(page, 'brain-8-publishing');
  publish();
  // The set-up goes on by itself.
  await expect(storyStep(page, 3)).toBeVisible({ timeout: 60_000 });
  await storyStep(page, 3).getByRole('button', { name: 'Back' }).click();
  await expect(step).toContainText('Madison knows your company.', { timeout: 60_000 });
  await shot(page, 'brain-9-step-done');

  await page.goto('/brain');
  await openPublishedFiles(page);
  await page.reload();
  await openPublishedFiles(page);
  await shot(page, 'brain-10-brain-page');
});

test('the member finds the published files on the Brain page', async ({ page }) => {
  await openApp(page, MILO);
  await page.goto('/brain');
  await openPublishedFiles(page);
  await shot(page, 'brain-11-member-brain-page');
});

test("Madison's own files are on the map beside the company's, and each can be read", async ({ page }) => {
  await openApp(page, MILO);
  await page.goto('/brain');
  const cards = page.locator('.react-flow__node');
  await expect(cards.filter({ hasText: 'Ad copy' }).first()).toBeVisible({ timeout: 60_000 });
  await shot(page, 'brain-own-1-map');
  const skill = await readOnBrainMap(page, 'Google Ads headlines');
  await expect(skill.getByRole('article', { name: 'skills/google-ads-headlines/SKILL.md' })).toContainText('headline', {
    ignoreCase: true,
  });
  await shot(page, 'brain-own-2-text');
  await skill.getByRole('tab', { name: 'Overview' }).click();
  await expect(skill.getByText('Madison', { exact: true })).toBeVisible();
  await expect(skill.getByRole('button', { name: /Delete|Edit/ })).toHaveCount(0);
  await shot(page, 'brain-own-3-overview');
  // They are not among the files of the workspace.
  expect(await brainFiles(page)).not.toContain('google-ads-headlines');
});

test('the owner sees the connections in Settings, and sets the times of the checks; the alerts in Zernio follow', async ({ page }) => {
  await openApp(page, IRIS);
  await page.goto('/settings');
  const connections = page.getByRole('region', { name: 'Connections' });
  await expect(connections.getByRole('group', { name: 'Google Ads' })).toContainText('Example Shop', { timeout: 60_000 });
  for (const name of ['Zernio', 'Google Ads'])
    await expect(connections.getByRole('group', { name, exact: true }).getByText('Connected', { exact: true })).toBeVisible();
  await expect(connections.getByRole('group', { name: 'Claude' }).getByText('Key saved')).toBeVisible();
  await connections.getByRole('button', { name: 'Check again' }).click();
  await expect(connections.getByRole('button', { name: 'Check again' })).toBeEnabled({ timeout: 60_000 });

  const changed = async () => (await fake.log()).filter((line) => /^200 PATCH \/api\/v1\/ads\/rules\//.test(line)).length;
  const before = await changed();
  const times = page.getByRole('region', { name: 'Times of the checks' });
  await times.getByRole('combobox', { name: 'Daily check' }).click();
  await page.getByRole('option', { name: '04:00' }).click();
  await times.getByRole('button', { name: 'Save' }).click();
  const question = page.getByRole('dialog');
  await expect(question).toContainText(/Save, and change \d+ alerts? in Zernio\?/, { timeout: 60_000 });
  // One alert on each line, and the buttons in view on a phone too.
  await expect(question.getByRole('listitem').filter({ hasText: /^Cost per click up yesterday$/ })).toBeVisible();
  await shot(page, 'checks-1-question');
  expect(await changed()).toBe(before);
  await question.getByRole('button', { name: 'Save' }).click();
  await expect(times.getByRole('status')).toHaveText('Saved.', { timeout: 60_000 });
  expect(await changed()).toBeGreaterThan(before);

  await page.reload();
  await expect(times.getByRole('combobox', { name: 'Daily check' })).toHaveText('04:00', { timeout: 60_000 });
  // Madison works out the usual spend, and the words are in the brain: nobody types them here.
  await expect(page.getByRole('region', { name: 'What the checks compare with' })).toHaveCount(0);
  await shot(page, 'checks-2-saved', { whole: true });
});

test('the usual spend that the checks use is on Rules: a new account has the default, and the owner clears a number that a person set', async ({
  page,
}) => {
  await openApp(page, IRIS);
  await expect(await openMoneyCheck(page)).toContainText('for a spend of 100 USD a day, until it knows your usual spend.', {
    timeout: 60_000,
  });
  await shot(page, 'spend-1-new-account');

  // As a person set it in Settings, before Madison worked it out itself.
  sql(
    `UPDATE madison_workspace_settings SET settings = jsonb_set(settings, '{accounts,0,dailySpend}', '400') WHERE workspace_id = '${workspaceOf(IRIS)}'`,
  );
  const alerts = async () => (await fake.log()).filter((line) => / PATCH \/api\/v1\/ads\/rules\//.test(line)).length;
  const before = await alerts();
  const check = await openMoneyCheck(page);
  await expect(check).toContainText('for a spend of 400 USD a day, set by hand.', { timeout: 60_000 });
  await shot(page, 'spend-2-set-by-hand');
  await check.getByRole('button', { name: 'Clear' }).click();
  await expect(check.getByRole('button', { name: 'Clear' })).toHaveCount(0, { timeout: 60_000 });
  await expect(await openMoneyCheck(page)).toContainText('for your usual spend: 400 USD a day.', { timeout: 60_000 });
  // The number is Madison's now, and no alert changed from the click.
  await expect(page.getByText('set by hand')).toHaveCount(0);
  expect(await alerts()).toBe(before);
});

test('the member reads the settings of the checks, and the server refuses their change', async ({ page }) => {
  await openApp(page, MILO);
  await page.goto('/settings');
  const times = page.getByRole('region', { name: 'Times of the checks' });
  await expect(times).toContainText('04:00', { timeout: 60_000 });
  await expect(times.getByRole('button')).toHaveCount(0);
  const zernio = page.getByRole('group', { name: 'Zernio connection' });
  await expect(zernio.getByText('API key', { exact: true })).toBeVisible();
  await expect(zernio.getByText('Connected', { exact: true })).toBeVisible();
  expect((await postFrom(page, '/api/settings/checks/preview', { times: { dailyHour: 9 } })).status).toBe(403);
  await shot(page, 'checks-3-member', { whole: true });
  // The number is there to read, with nothing to change.
  const check = await openMoneyCheck(page);
  await expect(check).toContainText('for your usual spend: 400 USD a day.', { timeout: 60_000 });
  await expect(check.getByRole('button', { name: 'Clear' })).toHaveCount(0);
  expect((await postFrom(page, '/api/settings/checks/spend', { customerId: '1234567890' }, 'DELETE')).status).toBe(403);
  await shot(page, 'spend-3-member');
});

test('a site whose name points to a private address: Madison says so, and the step offers the choices again', async ({ page }) => {
  test.setTimeout(6 * 60_000);
  await walkToBrainStep(page, VERA);
  await build(page, 'inside.example');
  const step = brainStep(page);
  await expect(step.getByRole('status')).toHaveText('Madison has finished, with no brain file to publish.', { timeout: 180_000 });
  // The reason is in the step.
  await expect(step).toContainText('The page could not be fetched: the name points to this computer or a private network.');
  await shot(page, 'brain-12-nothing-written');
  await step.getByRole('link', { name: 'Open the chat' }).click();
  await expect(page.locator('#app-content')).toContainText(
    'The page could not be fetched: the name points to this computer or a private network.',
    { timeout: 60_000 },
  );
  await shot(page, 'brain-13-private-site-chat');
  await page.goto('/setup');
  // The choices show at once, also when the server did not forget the run: so a reload tells.
  const forgotten = page.waitForResponse((answer) => /\/api\/setup\/story$/.test(answer.url()));
  await step.getByRole('button', { name: 'Start over' }).click({ timeout: 60_000 });
  expect((await forgotten).status()).toBe(200);
  await page.reload();
  await expect(step.getByLabel('Website')).toHaveValue('inside.example', { timeout: 60_000 });
});

const NOT_FINISHED = 'Madison could not finish your brain.';
const NO_CREDIT = /Your Anthropic account has no credit left\./;
const PAUSED = /Madison is paused for this workspace because of unusually high use/;
const NO_FEATURE = /Your Anthropic organization does not allow a feature that Madison needs\./;
const REFUSED_KEY = /Anthropic refused your key\./;
/** The gateway of the model reads the caps of a workspace again after this time (ROW_FRESH_MS, infra/worker/src/run-limits.ts). */
const CAPS_ARE_READ = 31_000;

test('a build that the provider refuses: the step says why, and it can be skipped', async ({ page }) => {
  test.setTimeout(6 * 60_000);
  await openApp(page, VERA);
  await page.goto('/setup');
  const step = brainStep(page);
  await build(page, 'shop.example/refused-key');
  await expect(step.getByRole('status')).toHaveText(NOT_FINISHED, { timeout: 180_000 });
  await expect(step.getByText(REFUSED_KEY)).toBeVisible();
  await expect(step.getByRole('button', { name: 'Try again' })).toBeVisible();
  await expect(step.getByRole('button', { name: 'Continue', exact: true })).toHaveCount(0);
  await shot(page, 'brain-14-refused-key');

  await step.getByRole('button', { name: 'Start over' }).click();
  await build(page, 'shop.example/no-credit-then-feature');
  await expect(step.getByText(NO_CREDIT)).toBeVisible({ timeout: 180_000 });
  await expect(step.getByRole('status')).toHaveText(NOT_FINISHED);
  await shot(page, 'brain-15-no-credit');
  await step.getByRole('button', { name: 'Skip', exact: true }).click();
  await expect(storyStep(page, 3)).toBeVisible({ timeout: 60_000 });
});

test('after the set-up, the Brain page says why the build failed, and starts it again', async ({ page }) => {
  test.setTimeout(8 * 60_000);
  skipSetup(VERA);
  await openApp(page, VERA);
  await page.goto('/brain');
  await expect(page.getByText(NOT_FINISHED)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(NO_CREDIT)).toBeVisible();
  await shot(page, 'brain-16-no-credit-brain-page');
  // The chat of that build has the same way on, under the message that failed.
  const failedChat = sql(
    `SELECT id FROM madison_chat_sessions WHERE workspace_id = '${workspaceOf(VERA)}' ORDER BY created_at DESC LIMIT 1`,
  );
  await page.goto(`/chat?conversation=${failedChat}`);
  await expect(page.getByText(NO_CREDIT)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'Try again', exact: true })).toBeVisible();
  await shot(page, 'chat-again-1-failed-answer');
  await page.goto('/brain');
  await expect(page.getByText(NO_CREDIT)).toBeVisible({ timeout: 60_000 });

  // Madison refuses to start: the page says it, and the bar keeps the reason of the build.
  setCaps(workspaceOf(VERA), { modelTokensPerDay: 1 });
  await page.waitForTimeout(CAPS_ARE_READ);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText(PAUSED)).toBeVisible({ timeout: 180_000 });
  await expect(page.getByText(NO_CREDIT)).toBeVisible();
  await shot(page, 'brain-17-daily-limit-brain-page');

  // It fails again, for another reason: the new one comes to the bar by itself.
  setCaps(workspaceOf(VERA), {});
  await page.waitForTimeout(CAPS_ARE_READ);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText(NO_FEATURE)).toBeVisible({ timeout: 180_000 });
  await expect(page.getByText(NO_CREDIT)).toHaveCount(0);
  await shot(page, 'brain-21-other-reason-brain-page');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText(NOT_FINISHED)).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByText('2 brain files wait to be published.')).toBeVisible({ timeout: 180_000 });
  await shot(page, 'brain-18-files-wait-brain-page');
});

test('a build that fails after its first file: the step says it beside the files, and Try again writes the rest', async ({ page }) => {
  test.setTimeout(8 * 60_000);
  await openApp(page, VERA);
  // The step was skipped before.
  await page.goto('/setup?step=brain');
  const step = brainStep(page);
  await step.getByRole('button', { name: 'Start over' }).click({ timeout: 60_000 });
  await build(page, 'shop.example/no-credit-later');
  await expect(step.getByText(NO_CREDIT)).toBeVisible({ timeout: 180_000 });
  await expect(step.getByRole('status')).toHaveText(NOT_FINISHED);
  await expect(stagedList(page)).toContainText(COMPANY_FILE);
  await expect(step.getByRole('button', { name: 'Publish to the brain' })).toBeVisible();
  await expect(step.getByRole('button', { name: 'Continue without publishing' })).toBeVisible();
  await shot(page, 'brain-19-no-credit-with-files');

  setCaps(workspaceOf(VERA), { modelTokensPerDay: 1 });
  await page.waitForTimeout(CAPS_ARE_READ);
  await step.getByRole('button', { name: 'Try again' }).click();
  await expect(step.getByText(PAUSED)).toBeVisible({ timeout: 180_000 });
  await shot(page, 'brain-20-daily-limit-with-files');

  setCaps(workspaceOf(VERA), {});
  await page.waitForTimeout(CAPS_ARE_READ);
  await step.getByRole('button', { name: 'Try again' }).click();
  await expect(step.getByRole('status')).toHaveText('Madison wrote 2 brain files. Publish them to use them.', { timeout: 180_000 });
  await expect(step.getByText(PAUSED)).toHaveCount(0);
  await expect(stagedList(page)).toContainText('CLAUDE.md');
});

/** What the map shows of its files: how many there are, how many are not whole inside its frame, and how many the legend lies over. */
const mapOf = (page: Page) =>
  page.locator('.react-flow').evaluate((map) => {
    const frame = map.getBoundingClientRect();
    const legend = map.querySelector('.react-flow__panel.bottom.right')!.getBoundingClientRect();
    const files = [...map.querySelectorAll('.react-flow__node')].map((file) => file.getBoundingClientRect());
    const whole = (file: DOMRect) =>
      file.left >= frame.left && file.right <= frame.right && file.top >= frame.top && file.bottom <= frame.bottom;
    const under = (file: DOMRect) =>
      file.right > legend.left && file.left < legend.right && file.bottom > legend.top && file.top < legend.bottom;
    const buttons = [...map.querySelectorAll('.react-flow__controls button')].filter((button) => {
      const { left, right, top, bottom } = button.getBoundingClientRect();
      return right > legend.left && left < legend.right && bottom > legend.top && top < legend.bottom;
    });
    return {
      some: files.length > 20,
      outside: files.filter((file) => !whole(file)).length,
      underLegend: files.filter(under).length,
      buttonsUnderLegend: buttons.length,
    };
  });

test('on a phone the Brain map opens with all its files in view, and the legend lies over none of them', async ({ page }) => {
  // This size from the start: no window that gets narrow later.
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, MILO);
  await page.goto('/brain');
  await expect(page.locator('.react-flow__node').filter({ hasText: 'Ad copy' }).first()).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(1000);
  await shot(page, 'brain-map-on-a-phone', { only: 'mobile', show: page.locator('.react-flow') });
  await expect.poll(() => mapOf(page)).toEqual({ some: true, outside: 0, underLegend: 0, buttonsUnderLegend: 0 });
});

test('the Brain map fits again when a phone is turned', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await openApp(page, MILO);
  await page.goto('/brain');
  await expect(page.locator('.react-flow__node').filter({ hasText: 'Ad copy' }).first()).toBeVisible({ timeout: 60_000 });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => mapOf(page)).toEqual({ some: true, outside: 0, underLegend: 0, buttonsUnderLegend: 0 });
});

test('the Brain map opens with all its files in view, also after a link in the panel opened a file', async ({ page }) => {
  await openApp(page, MILO);
  await page.goto('/brain');
  await page.locator('.react-flow__node').getByText('Google Ads headlines', { exact: true }).click({ timeout: 60_000 });
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('listitem').getByRole('button').first().click();
  await expect(sheet.getByRole('heading', { name: 'Google Ads headlines' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await page.getByRole('tab', { name: 'Assets' }).click();
  await expect(page.locator('.react-flow')).toHaveCount(0);
  await page.getByRole('tab', { name: 'Map' }).click();
  await expect.poll(() => mapOf(page), { timeout: 30_000 }).toMatchObject({ some: true, outside: 0 });
});
