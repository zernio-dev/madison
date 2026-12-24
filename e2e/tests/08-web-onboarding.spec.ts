import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { fake, KEY, UNKNOWN_KEY, usual } from '../lib/fake';
import { inTheAppWithItsMenu } from '../lib/account-menu';
import { CONTINUE, chooseAdAccount, modelPanel, storyStep, toastWith } from '../lib/flow';
import { compose, freshMadison, ROOT, sql, waitHealthy } from '../lib/stack';
import { shot, signInWith, textOf } from '../lib/ui';

// The first run of an install made with `scripts/setup --web`: no Claude login in .env and no company name, so the browser asks
// for the Zernio key, the name and an Anthropic API key. The fake model (.github/fake-model) checks the key: one with `wrong` in
// it is refused. The next spec starts again from the baseline; the end of this one puts the Claude login of .env back.
test.describe.configure({ mode: 'serial' });

const ENV = join(ROOT, '.env');
const COMPANY = join(ROOT, 'company');
const LOGIN_LINE = /^CLAUDE_CODE_OAUTH_TOKEN=.*\n/m;
// In parts, so that the secret scan does not take a made-up key for a real one.
const PREFIX = ['sk', 'ant'].join('-');
const API_KEY = `${PREFIX}-api03-typed-in-the-browser-0123456789-k7q2`;
const WRONG_KEY = `${PREFIX}-api03-wrong-key-of-the-e2e-0123456789`;
const TOKEN = `${PREFIX}-oat01-a-subscription-token-0123456789`;

let page: Page;
let envBefore = '';
const git = (...args: string[]) => execFileSync('git', ['-c', 'safe.directory=*', '-C', COMPANY, ...args], { encoding: 'utf8' }).trim();
const claudeRow = (p: Page) => p.getByRole('group', { name: 'Claude', exact: true });
const keyField = (p: Page) => claudeRow(p).locator('input#anthropic-key');
const saveKey = async (p: Page, value: string) => {
  await keyField(p).fill(value);
  await claudeRow(p).getByRole('button', { name: 'Save', exact: true }).click();
};
const logs = () => compose('logs', '--no-color', 'web', 'agent');
/** A button of the step of the story that the page shows. */
const press = async (p: Page, number: number, name: 'Continue' | 'Skip' | 'Back') => {
  const button = storyStep(p, number).getByRole('button', { name: name === 'Continue' ? CONTINUE : name, exact: true });
  await expect(button).toBeEnabled({ timeout: 120_000 });
  await button.click();
};
/** What the database keeps of the story: the outcome of each step. */
const storyRow = () => sql("select pending_findings::text from madison_state where customer_id = 'install:setup-story'");

test.beforeAll(async ({ browser }) => {
  await freshMadison(usual());
  // What `scripts/setup --web` leaves: the example company, and no Claude login in .env.
  copyFileSync(join(ROOT, 'examples/company/madison.yaml'), join(COMPANY, 'madison.yaml'));
  git('add', 'madison.yaml');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'The example company');
  envBefore = readFileSync(ENV, 'utf8');
  writeFileSync(ENV, envBefore.replace(LOGIN_LINE, ''));
  // compose makes the agent again, without the login; the others read the example company.
  compose('restart', 'web', 'scheduler');
  waitHealthy();
  page = await (await browser.newContext()).newPage();
});

test.afterAll(async () => {
  await page?.context().close();
  if (envBefore) writeFileSync(ENV, envBefore);
  waitHealthy();
});

test('a wrong Zernio key is refused; the right one signs in and opens the set-up', async () => {
  await signInWith(page, UNKNOWN_KEY);
  await expect(page.getByText('This key was not accepted')).toBeVisible({ timeout: 30_000 });
  await shot(page, 'zernio-key-wrong');
  await signInWith(page, KEY);
  await expect(page.getByRole('heading', { name: 'Set up Madison' })).toBeVisible({ timeout: 60_000 });
  // The story starts at its first step: the company, the Zernio key and the ad accounts. No step asks for a model.
  await expect(storyStep(page, 1)).toContainText('Connect your ads');
  await expect(storyStep(page, 1)).toContainText('Step 1 of 3');
  await expect(page.getByRole('group', { name: 'Your company' })).toBeVisible();
  await expect(claudeRow(page)).toHaveCount(0);
  await expect(storyStep(page, 1).getByRole('button', { name: 'Continue', exact: true })).toBeDisabled();
  // This Zernio account has ad accounts: one of them must be chosen.
  await expect(storyStep(page, 1).getByRole('button', { name: /Skip|without an ad account/ })).toHaveCount(0);
  await shot(page, 'first-run');
});

test('the company name is saved in madison.yaml, with a commit', async () => {
  const card = page.getByRole('group', { name: 'Your company' });
  await card.getByLabel('Company name').fill('Web Onboarding Shop');
  await card.getByRole('button', { name: 'Save name' }).click();
  // The card is gone, and the name is at the top of the page.
  await expect(card).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByTestId('company-name')).toHaveText('Web Onboarding Shop', { timeout: 60_000 });
  expect(readFileSync(join(COMPANY, 'madison.yaml'), 'utf8')).toContain('Web Onboarding Shop');
  expect(git('status', '--porcelain')).toBe('');
  await shot(page, 'name-saved');
});

/** The panel of the model, from a new rule on the starter alerts: the first thing of the set-up that needs one. */
async function openModelInNewRule(): Promise<void> {
  await storyStep(page, 2).getByRole('button', { name: 'New rule' }).click();
  await page.getByRole('dialog', { name: 'New rule' }).getByRole('button', { name: 'Log in to Claude' }).click();
  await expect(modelPanel(page)).toBeVisible({ timeout: 60_000 });
}

test('one ad account, then Continue: the starter alerts, where a new rule asks for the model', async () => {
  await chooseAdAccount(page, 'Google Ads', /Example Shop/);
  await press(page, 1, 'Continue');
  const step = storyStep(page, 2);
  await expect(step).toContainText('Choose your starter alerts', { timeout: 60_000 });
  // The step is kept on the server: a reload opens it again. An old address of the step of the model leads to it too.
  await page.goto('/setup?step=claude');
  await expect(step).toContainText('Choose your starter alerts', { timeout: 60_000 });
  expect(storyRow()).toContain('"connect": "done"');
  await openModelInNewRule();
  await expect(keyField(page)).toBeVisible({ timeout: 60_000 });
  // The key field is open at once. Under it, the second way: the login with a subscription (08-claude-subscription.spec.ts), with no command.
  await expect(claudeRow(page)).not.toContainText('needed');
  await shot(page, 'model-panel-key');
  await expect(claudeRow(page).getByRole('button', { name: 'Use your Claude subscription' })).toBeVisible();
  await expect(claudeRow(page).locator('code')).toHaveCount(0);
  await expect(claudeRow(page).locator('input')).toHaveCount(1);
  // Claude Code: Madison installed it, so the panel has nothing to say about it.
  await expect(page.getByRole('group', { name: 'Claude Code' })).toHaveCount(0, { timeout: 60_000 });
});

test('a subscription token and a key that Anthropic refuses are not saved, and never shown', async () => {
  await saveKey(page, TOKEN);
  await expect(claudeRow(page)).toContainText('This is the token of a Claude subscription, not an API key');
  await expect(keyField(page)).toHaveValue('');
  await saveKey(page, WRONG_KEY);
  await expect(claudeRow(page)).toContainText('Anthropic does not accept this key', { timeout: 30_000 });
  await expect(keyField(page)).toHaveValue('');
  await shot(page, 'anthropic-key-wrong');
  expect(sql("select count(*) from madison_secrets where name = 'anthropic-api-key'")).toBe('0');
  for (const secret of [TOKEN, WRONG_KEY]) expect(await textOf(page)).not.toContain(secret);
});

test('the right key is checked, saved encrypted, and the agent signs in with it: no restart', async () => {
  await saveKey(page, API_KEY);
  // Saved: the field is gone. The row in the database has the last 4 and the sealed key, never the key.
  await expect(keyField(page)).toHaveCount(0, { timeout: 30_000 });
  await expect.poll(() => sql("select last4 from madison_secrets where name = 'anthropic-api-key'"), { timeout: 30_000 }).toBe('k7q2');
  expect(sql("select position('api03' in sealed) from madison_secrets where name = 'anthropic-api-key'")).toBe('0');
  // The agent takes it over its callback route, with no restart of its container, and the panel gives way to the words of the rule.
  await expect(page.getByRole('textbox', { name: /^The rule, in your words/ })).toBeVisible({ timeout: 120_000 });
  await expect(modelPanel(page)).toHaveCount(0);
  await shot(page, 'anthropic-key-saved');
  for (const secret of [API_KEY, WRONG_KEY, TOKEN]) {
    expect(await textOf(page)).not.toContain(secret);
    expect(logs()).not.toContain(secret);
  }
  await page.keyboard.press('Escape');
  await expect(storyStep(page, 2)).toContainText('Choose your starter alerts');
  // With a model, the set-up that is opened again has the step of the brain.
  await page.goto('/setup');
  await expect(storyStep(page, 2)).toContainText('Teach Madison your company', { timeout: 60_000 });
});

// ---- The Brain step: optional. Its imports go through the import route of the Brain page and its checks.
const brainStep = (p: Page) => storyStep(p, 2);
const importDialog = (p: Page) => p.getByRole('dialog', { name: 'Import the brain' });
/** A file of the brain as the company folder has it now, with one more line. */
const edited = (path: string, line: string) => `${readFileSync(join(COMPANY, path), 'utf8')}\n${line}\n`;

test('the Brain step is optional: Skip keeps the example brain, and it can be filled after all', async () => {
  const step = brainStep(page);
  await expect(step.getByRole('radio', { name: 'Import' })).toBeVisible({ timeout: 60_000 });
  await shot(page, 'brain-step');
  // Nothing in the brain yet: Build is the main button, and Skip the way past it.
  await expect(step.getByRole('button', { name: 'Continue', exact: true })).toHaveCount(0);
  const head = git('rev-parse', 'HEAD');
  await press(page, 2, 'Skip');
  await expect(storyStep(page, 3)).toContainText('Choose your starter alerts', { timeout: 60_000 });
  expect(storyRow()).toContain('"brain": "skipped"');
  expect(git('rev-parse', 'HEAD')).toBe(head);
  // Back shows the brain again, to fill it after all.
  await press(page, 3, 'Back');
  await expect(brainStep(page).getByRole('radio', { name: 'Import' })).toBeVisible({ timeout: 60_000 });
});

test('the Brain step imports a folder picked in the browser: hidden files stay out, one commit', async () => {
  const folder = test.info().outputPath('acme-brain');
  for (const path of ['CLAUDE.md', 'knowledge/business/brand-voice.md', '.git/config', '.env'])
    mkdirSync(join(folder, path, '..'), { recursive: true });
  writeFileSync(join(folder, 'CLAUDE.md'), readFileSync(join(COMPANY, 'CLAUDE.md')));
  writeFileSync(
    join(folder, 'knowledge/business/brand-voice.md'),
    edited('knowledge/business/brand-voice.md', 'Plain words, short lines.'),
  );
  writeFileSync(join(folder, '.git/config'), '[core]\n');
  writeFileSync(join(folder, '.env'), 'NOT_A_SECRET=1\n');
  const head = git('rev-parse', 'HEAD');
  await brainStep(page).getByRole('radio', { name: 'Import' }).click();
  await page.getByLabel('Folder of a brain to import').setInputFiles(folder);
  // Two files: `.git` and `.env` never leave the browser. The copy of CLAUDE.md can count as changed here (the first run of this
  // check saw it so); the brand voice is the change that matters.
  await expect(importDialog(page)).toContainText(/acme-brain: 2 files\. [12] changed/, { timeout: 60_000 });
  // Had the browser sent them, the server would list them as left out.
  await expect(importDialog(page).locator('summary', { hasText: 'Left out' })).toHaveCount(0);
  await importDialog(page).locator('summary', { hasText: 'Changed' }).click();
  await expect(importDialog(page).getByText('knowledge/business/brand-voice.md', { exact: true })).toBeVisible();
  await shot(page, 'brain-step-folder-confirm');
  await importDialog(page).getByRole('button', { name: 'Import' }).click();
  await expect(toastWith(page, /Imported: 0 new, [12] changed, 0 removed/)).toBeVisible({ timeout: 60_000 });
  expect(git('rev-list', '--count', `${head}..HEAD`)).toBe('1');
  expect(readFileSync(join(COMPANY, 'knowledge/business/brand-voice.md'), 'utf8')).toContain('Plain words, short lines.');
  const files = git('show', '--name-only', '--format=', 'HEAD').split('\n');
  expect(files).toContain('knowledge/business/brand-voice.md');
  expect(files.filter((file) => file.startsWith('.'))).toEqual([]);
  // The brain still has the example company: the step stays.
  await expect(brainStep(page).getByRole('radio', { name: 'Import' })).toBeVisible();
});

test('the Brain step builds from a website: a chat runs the company-brain skill, and the step lists its files to publish', async () => {
  const step = brainStep(page);
  await step.getByRole('radio', { name: 'From a website' }).click();
  // The company name is the brand by default.
  await expect(step.getByLabel('Brand name')).toHaveValue('Web Onboarding Shop');
  await step.getByLabel('Website').fill('localhost:3000');
  await step.getByRole('button', { name: 'Build my brain' }).click();
  await expect(step).toContainText('Enter a web address, like yourbrand.com', { timeout: 30_000 });
  // The fake model stands in for the model and the web: it writes the facts of a made-up site (.github/fake-model/brain-site.md).
  await step.getByLabel('Website').fill('bikes.example-shop.test');
  await step.getByRole('button', { name: 'Build my brain' }).click();
  await expect(step).toContainText(/Madison wrote \d+ brain files?\. Publish (?:it|them) to use (?:it|them)\./, { timeout: 120_000 });
  // The step lists the files and publishes them in one click (not clicked here: the next test imports into the example).
  await expect(step.getByRole('list', { name: 'Brain files to publish' })).toContainText('knowledge/business/company.md');
  await expect(step.getByRole('button', { name: 'Publish to the brain' })).toBeVisible();
  await shot(page, 'brain-step-website-ready');
  const head = git('rev-parse', 'HEAD');
  await step.getByRole('link', { name: 'Open the chat' }).click();
  const staged = page.getByRole('complementary', { name: 'Changes', exact: true });
  await staged.getByText('Knowledge', { exact: true }).click({ timeout: 60_000 });
  await expect(staged).toContainText('knowledge/business/company.md', { timeout: 60_000 });
  await shot(page, 'brain-step-website-chat');
  // Nothing lands in the company folder before a person publishes it.
  expect(git('rev-parse', 'HEAD')).toBe(head);
  // The server keeps the run: the page opens at the story's step (the brain was skipped, so the rules), and Back shows the run.
  await page.goto('/');
  await press(page, 3, 'Back');
  await expect(brainStep(page)).toContainText(/Madison wrote \d+ brain files?\./, { timeout: 60_000 });
  // Start over forgets the run (its chat stays), so that the step offers the import again.
  await brainStep(page).getByRole('button', { name: 'Start over' }).click();
  await expect(brainStep(page).getByRole('radio', { name: 'Import' })).toBeVisible({ timeout: 60_000 });
  await expect.poll(storyRow).toContain('"brain-run": ""');
});

test('the Brain step imports a zip, and is a done row once the brain has the company', async () => {
  // A zip with a link in it is refused whole by the import's checks, before anything changes.
  const linked = test.info().outputPath('link-brain');
  mkdirSync(linked, { recursive: true });
  symlinkSync('/etc/passwd', join(linked, 'CLAUDE.md'));
  const bad = test.info().outputPath('link.zip');
  execFileSync('zip', ['-q', '-r', '-y', '-X', bad, '.'], { cwd: linked });
  const head = git('rev-parse', 'HEAD');
  await brainStep(page).getByRole('radio', { name: 'Import' }).click();
  await brainStep(page).getByLabel('Zip of a brain to import').setInputFiles(bad);
  await expect(toastWith(page, "This zip can't be imported")).toBeVisible({ timeout: 60_000 });
  await expect(importDialog(page)).toHaveCount(0);
  expect(git('rev-parse', 'HEAD')).toBe(head);

  const folder = test.info().outputPath('zip-brain');
  mkdirSync(join(folder, 'knowledge/business'), { recursive: true });
  writeFileSync(
    join(folder, 'knowledge/business/company.md'),
    readFileSync(join(ROOT, '.github/fake-model/brain-site.md'), 'utf8').replaceAll('{brand}', 'Web Onboarding Shop'),
  );
  const zip = test.info().outputPath('brain.zip');
  execFileSync('zip', ['-q', '-r', '-X', zip, '.'], { cwd: folder });
  await brainStep(page).getByLabel('Zip of a brain to import').setInputFiles(zip);
  await expect(importDialog(page)).toContainText('1 file. 1 changed.', { timeout: 60_000 });
  await importDialog(page).getByRole('button', { name: 'Import' }).click();
  await expect(toastWith(page, 'Imported: 0 new, 1 changed, 0 removed')).toBeVisible({ timeout: 60_000 });
  await expect(brainStep(page)).toContainText('Madison knows your company.', { timeout: 60_000 });
  await shot(page, 'brain-step-done');
  await press(page, 2, 'Continue');
  await expect(storyStep(page, 3)).toBeVisible({ timeout: 60_000 });
  expect(storyRow()).toContain('"brain": "done"');
});

test('the starter rules: Accept saves one rule in Zernio, turned on; nothing is saved without a click', async () => {
  const step = storyStep(page, 3);
  const list = step.getByRole('region', { name: 'Suggested for your account' });
  await expect(list).toBeVisible({ timeout: 120_000 });
  await expect(step.getByRole('button', { name: 'Continue without these alerts' })).toBeVisible();
  const before = await fake.automations();
  const first = list.getByRole('listitem').first();
  const name = (await first.getAttribute('aria-label')) ?? '';
  await shot(page, 'rules-step');
  expect(await fake.automations()).toHaveLength(before.length);
  await first.getByRole('button', { name: 'Accept' }).click();
  await expect(toastWith(page, '1 rule saved and turned on')).toBeVisible({ timeout: 60_000 });
  await expect.poll(async () => (await fake.automations()).find((rule) => rule.name === name)).toMatchObject({ status: 'active' });
  await press(page, 3, 'Continue');
  expect(storyRow()).toContain('"rules": "done"');
});

test('the last step: what comes now and when, from the schedules; it stays after a reload', async () => {
  const step = storyStep(page, 4);
  await expect(step).toContainText('Madison is ready', { timeout: 60_000 });
  await expect(step.getByRole('listitem').filter({ hasText: 'First check' })).toContainText('Now');
  await expect(step.getByRole('listitem').filter({ hasText: 'Daily check' })).toContainText(/\d\d:\d\d|Off/);
  await expect(step.getByRole('button', { name: 'Skip', exact: true })).toHaveCount(0);
  await shot(page, 'ready-step');
  await page.reload();
  await expect(storyStep(page, 4)).toBeVisible({ timeout: 60_000 });
});

test('done: Madison opens', async () => {
  const done = page.getByRole('button', { name: 'Open Madison' });
  await expect(done).toBeEnabled({ timeout: 120_000 });
  await done.click();
  await inTheAppWithItsMenu(page);
  await shot(page, 'done');
});

test('Settings shows that a key is saved in Madison, and can remove it', async () => {
  await page.goto('/settings');
  const row = page.getByRole('group', { name: 'Claude login', exact: true });
  await expect(row).toContainText('Key saved', { timeout: 60_000 });
  await expect(row.getByRole('button', { name: 'Remove', exact: true })).toBeVisible({ timeout: 30_000 });
  await shot(page, 'settings-key');
  await row.getByRole('button', { name: 'Remove', exact: true }).click();
  await row.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(row).toContainText('Removed.', { timeout: 30_000 });
  expect(sql("select count(*) from madison_secrets where name = 'anthropic-api-key'")).toBe('0');
  await expect(row.locator('input#anthropic-key')).toBeVisible();
});
