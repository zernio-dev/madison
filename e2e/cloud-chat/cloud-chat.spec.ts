import { execFileSync } from 'node:child_process';

import { expect, type Page, test } from '@playwright/test';

import { inTheApp } from '../lib/account-menu';
import { askAboutAlert } from '../lib/ask-madison';
import { fake, GOOGLE_CONNECTION, usual } from '../lib/fake';
import { adsRow, chooseAdAccount, modelPanel } from '../lib/flow';
import { fakeTurnstile, type Person, signInWithGoogle } from '../lib/google';
import { ANSWERS, KEYS } from '../lib/provider-keys';
import { seedMonitoringRows } from '../lib/seed-rows';
import { shot } from '../lib/ui';
import { ask, callTool, saveKey, TURN_FAILED } from './chat';
import { dataPanel, deleteInSettings, expectZernioUntouched, rowsOf, sessionsIn, zernioNow } from './exit';
import { invite, KEY_MISSING, newOwner, openApp, skipSetup, sql, storeKeyThatDoesNotOpen, takeKeyAway, workspaceOf } from './people';
import { containersNow, sandboxesSince } from './sandboxes';

// Chats of the hosted Madison (MADISON_MODE=cloud), on the Workers as the cloud runs them (start.sh): the app Worker, the workspace's
// Durable Object, and a sandbox container that runs the real Claude Code against a fake model. The people are made up.
//
// One sandbox a workspace: Madison stops the sandbox after each turn, and the next turn starts a new one. In the cloud an intercept of a
// container ends with it; the local runtime (workerd 1.20261210.1) keeps it, so the refusal of every other host would also take the brain
// mount of the second sandbox. So each test that needs an answer of the agent has an owner, and a workspace, of its own.
// The turns that work for minutes, or next to each other, are in turns.spec.ts: a job of its own (../parts.mjs).
test.describe.configure({ mode: 'serial' });

const NINA: Person = { sub: 'g-nina', email: 'nina@example.org', email_verified: true, name: 'Nina Example' };
const RUTH: Person = { sub: 'g-ruth', email: 'ruth@example.org', email_verified: true, name: 'Ruth Example' };
/** A member of Ruth's workspace. */
const OMAR: Person = { sub: 'g-omar', email: 'omar@example.org', email_verified: true, name: 'Omar Example' };
const CLEO: Person = { sub: 'g-cleo', email: 'cleo@example.org', email_verified: true, name: 'Cleo Example' };
/** A member of Cleo's workspace. */
const TOBY: Person = { sub: 'g-toby', email: 'toby@example.org', email_verified: true, name: 'Toby Example' };
const IVY: Person = { sub: 'g-ivy', email: 'ivy@example.org', email_verified: true, name: 'Ivy Example' };
/** A member of Ivy's workspace. */
const LEO: Person = { sub: 'g-leo', email: 'leo@example.org', email_verified: true, name: 'Leo Example' };
const TESS: Person = { sub: 'g-tess', email: 'tess@example.org', email_verified: true, name: 'Tess Example' };
/** A member of Tess's workspace. */
const HUGO: Person = { sub: 'g-hugo', email: 'hugo@example.org', email_verified: true, name: 'Hugo Example' };
const EDDA: Person = { sub: 'g-edda', email: 'edda@example.org', email_verified: true, name: 'Edda Example' };
const OTTO: Person = { sub: 'g-otto', email: 'otto@example.org', email_verified: true, name: 'Otto Example' };
const MAYA: Person = { sub: 'g-maya', email: 'maya@example.org', email_verified: true, name: 'Maya Example' };
const DORA: Person = { sub: 'g-dora', email: 'dora@example.org', email_verified: true, name: 'Dora Example' };
const ZOE: Person = { sub: 'g-zoe', email: 'zoe@example.org', email_verified: true, name: 'Zoe Example' };
const JUNE: Person = { sub: 'g-june', email: 'june@example.org', email_verified: true, name: 'June Example' };
const VERA: Person = { sub: 'g-vera', email: 'vera@example.org', email_verified: true, name: 'Vera Example' };
const ALMA: Person = { sub: 'g-alma', email: 'alma@example.org', email_verified: true, name: 'Alma Example' };
/** The campaign that the fake Zernio can change (.github/fake-zernio). */
const CAMPAIGN = { id: 'c0ffee000000000000000001', name: 'Summer Sale' };
let inviteLink = '';
/** The Google ad account that Cleo chooses, as `usual()` of lib/fake.ts writes it: 123-456-7890. */
const CUSTOMER = '1234567890';
const CHART = {
  type: 'bar',
  title: 'Spend by campaign',
  subtitle: 'Last 7 days',
  x: { key: 'campaign', type: 'category' },
  series: [{ key: 'spend', label: 'Spend', format: 'currency' }],
  data: [
    { campaign: 'Brand search', spend: 120 },
    { campaign: 'Summer Sale', spend: 340 },
    { campaign: 'New visitors', spend: 210 },
  ],
  currency: 'EUR',
  source: 'Made-up numbers',
};
const RULE = {
  why: 'Summer Sale spent 340 euros in 7 days, twice what it spent the week before.',
  customerId: CUSTOMER,
  name: 'Spend above 100 in 3 days',
  level: 'campaign',
  every: '1h',
  conditions: [{ metric: 'spend', window: 'last_3d', op: '>', value: 100 }],
};
const REPORT = {
  title: 'Weekly performance',
  summary: 'Spend up, cost per sale flat',
  blocks: [
    { type: 'markdown', text: '## What changed\n\nSummer Sale spent the most this week.' },
    { type: 'chart', chart: { ...CHART, title: 'Spend in the report' } },
  ],
};
const QUESTION = {
  question: 'Which daily budget do you want for Summer Sale?',
  header: 'Budget',
  options: [
    { label: 'Keep it (Recommended)', description: 'The budget stays at 50 euros a day.' },
    { label: 'Raise it', description: 'The budget goes to 80 euros a day.' },
  ],
};
const ROUTINE = {
  name: 'Weekly cost per sale',
  prompt: 'Report the cost per sale of each campaign.',
  schedule: { every: 'week', weekdays: [1], hour: 8, timeZone: 'Europe/Madrid' },
};
/** A real 1x1 PNG. */
const PICTURE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const SOME_ID = '65f0000000000000000000d1';
/** The other tools that change something in the app: each asks first, on a card with this name. */
const OTHER_CHANGES = [
  { tool: 'edit_routine', title: 'Change a routine', input: { routineId: SOME_ID, enabled: false } },
  { tool: 'delete_routine', title: `Delete the routine: ${ROUTINE.name}`, input: { routineId: SOME_ID, name: ROUTINE.name } },
  { tool: 'edit_alert', title: 'Clear an alert', input: { alertId: SOME_ID, action: 'clear' } },
  { tool: 'delete_alert', title: 'Clear an alert', input: { alertId: SOME_ID } },
  { tool: 'delete_chat', title: 'Delete a chat', input: { sessionId: SOME_ID } },
  {
    tool: 'launch_chat',
    title: 'Start a chat: Budget check',
    input: { title: 'Budget check', message: 'Check the budget of Summer Sale.' },
  },
];
/** The chat in which Madison drew the chart and proposed the rule: its path, and its id. */
let drawn: { path: string; id: string } | null = null;
/** The chat in which Madison staged the ad change, and the change. */
let staged: { chat: string; changeId: string } | null = null;

/** The Ads tab of the chat's side bar, with its staged changes. */
async function openAdsTab(page: Page): Promise<void> {
  await page.getByRole('tablist', { name: 'Kinds of changes' }).getByRole('tab', { name: /^Ads/ }).click({ timeout: 60_000 });
  await expect(page.getByText(CAMPAIGN.name).first()).toBeVisible({ timeout: 60_000 });
}

test.beforeAll(async () => {
  await fake.reset();
  await fake.scenario(usual());
});

test.beforeEach(async ({ page }) => {
  await fakeTurnstile(page);
});

test('an owner with no model key: the first chat asks for one, and starts no sandbox', async ({ page }) => {
  await signInWithGoogle(page, NINA);
  await page.waitForURL((url) => url.pathname === '/setup', { timeout: 60_000 });
  skipSetup(NINA);
  const from = Date.now();
  await page.goto('/chat');
  await page.getByRole('textbox', { name: 'Message Madison' }).fill('How are my ads doing this week?');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(modelPanel(page).getByLabel('Anthropic API key')).toBeVisible({ timeout: 60_000 });
  // Also not a moment later.
  await page.waitForTimeout(3000);
  expect(sandboxesSince(from)).toEqual([]);
  await shot(page, 'no-model-key');
});

test('the owner saves the keys in Settings, and the first chat answers, also after a reload', async ({ page }) => {
  await openApp(page, NINA);
  await page.goto('/settings');
  // A key that the provider refuses is not saved: the Worker did ask it.
  const anthropic = page.getByRole('group', { name: 'Anthropic API key' });
  await expect(anthropic).toBeVisible({ timeout: 60_000 });
  await anthropic.getByRole('button', { name: 'Add key: Anthropic API key' }).click();
  await anthropic.locator('input[name="key"]').fill(KEYS.anthropic.replace('onboarding', 'wrong'));
  await anthropic.getByRole('button', { name: 'Save key' }).click();
  await expect(anthropic.getByText('Anthropic does not accept this key.', { exact: false })).toBeVisible({ timeout: 60_000 });
  await saveKey(page, 'Anthropic', KEYS.anthropic);
  await saveKey(page, 'Zernio', process.env.FAKE_ZERNIO_KEY!);
  await shot(page, 'settings-keys');

  const from = Date.now();
  await ask(page, 'How are my ads doing this week?', ANSWERS.claude);
  // So the test above, which found none, does count them.
  expect(sandboxesSince(from)).not.toEqual([]);
  await shot(page, 'first-answer');
  await page.reload();
  await expect(page.locator('#app-content').getByText(ANSWERS.claude).first()).toBeVisible({ timeout: 60_000 });
  // The name of the chat, written by the model from the first message (.github/fake-model, `titleStep`).
  await expect(page.getByText('About How are my', { exact: true }).first()).toBeVisible({ timeout: 60_000 });

  // A follow-up whose time passed while the cloud ran none: it waits for a person, as the scheduler leaves it.
  const chat = new URL(page.url()).searchParams.get('conversation')!;
  sql(`INSERT INTO madison_chat_routines
    (id, workspace_id, name, prompt, user_email, kind, thread, thread_session_id, schedule, enabled, last_error, created_at, updated_at)
    VALUES ('65f0000000000000000000fa', '${workspaceOf(NINA)}', 'Follow-up', 'Did the cost per sale go down?', '${NINA.email}', 'followup', 'same',
      '${chat}', '{"at":"2026-12-19T09:00:00.000Z","timeZone":"UTC"}', false, 'it did not run at its time', now(), now())`);
  await page.reload();
  await expect(page.getByText(/^This did not run on /)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'Run now' })).toBeVisible();
  await shot(page, 'follow-up-did-not-run');
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByText(/^This did not run on /)).toHaveCount(0);
});

/** The chart and the rule card of Cleo's chat, on the page. */
async function expectCards(page: Page): Promise<void> {
  const chat = page.locator('#app-content');
  await expect(chat.getByText(CHART.title, { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(chat.getByRole('img', { name: /Spend/ }).first()).toBeVisible();
  await expect(chat.getByText(`Proposed rule: ${RULE.name}`)).toBeVisible();
  await expect(chat.getByText(RULE.why)).toBeVisible();
  await expect(chat.getByText(/^Google Ads\. Campaigns\. /)).toBeVisible();
  await expect(chat.getByText('Spend > 100 USD', { exact: true })).toBeVisible();
  await expect(chat.getByRole('button', { name: 'Open in the form' })).toBeEnabled();
}

test('Madison draws a chart and proposes a rule: both are cards in the chat, also after a reload, and nothing is saved', async ({
  page,
}) => {
  await newOwner(page, CLEO);
  // In the cloud the ad accounts are chosen on the set-up page: Settings has no row for them.
  await page.goto('/setup');
  await chooseAdAccount(page, 'Google Ads', /Example Shop/);
  // The chat page reads the accounts once, when it opens: the save must be in before.
  await expect(adsRow(page, 'Google Ads')).toContainText(RULE.customerId, { timeout: 60_000 });
  await ask(page, `${callTool('mcp__madison__render_chart', CHART)} ${callTool('mcp__madison__propose_rule', RULE)}`, 'The tools said:');
  await expect(page.locator('#app-content')).toContainText('Chart shown to the user.');
  await expectCards(page);
  const at = new URL(page.url());
  const id = at.searchParams.get('conversation');
  expect(id).toBeTruthy();
  drawn = { path: `${at.pathname}${at.search}`, id: id! };
  await page.reload();
  await expectCards(page);
  await shot(page, 'chart-and-rule');
  expect((await fake.automations()).some(({ name }) => name === RULE.name)).toBe(false);
});

test('a click on Create in the form saves the proposed rule in Zernio', async ({ page }) => {
  await openApp(page, CLEO);
  await page.goto(drawn!.path);
  await expectCards(page);
  await page.getByRole('button', { name: 'Open in the form' }).click();
  const form = page.getByRole('dialog', { name: 'New rule' });
  await expect(form.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(RULE.name, { timeout: 60_000 });
  await shot(page, 'rule-form');
  await form.getByRole('button', { name: 'Create rule' }).click();
  await expect(page.getByText(`Saved rule: ${RULE.name}`)).toBeVisible({ timeout: 60_000 });
  expect((await fake.automations()).find(({ name }) => name === RULE.name)).toMatchObject({
    kind: 'ad_rule',
    subjects: { each: 'campaign', adAccounts: [{ accountId: GOOGLE_CONNECTION, adAccountId: CUSTOMER }] },
    conditions: { all: [{ metric: 'spend', window: 'last_3d', op: '>', value: 100 }] },
    steps: [{ type: 'notify.send' }],
  });
  await shot(page, 'rule-saved');
});

// That no other workspace can read the alert: cloud-action-isolation.test.ts of the web app, for each kind of record.
test('a person presses "Ask Madison" on an alert, and Madison reads that alert', async ({ page }) => {
  await newOwner(page, ALMA);
  await page.goto('/setup');
  await chooseAdAccount(page, 'Google Ads', /Example Shop/);
  await expect(adsRow(page, 'Google Ads')).toContainText(CUSTOMER, { timeout: 60_000 });
  seedMonitoringRows({ run: sql, workspace: workspaceOf(ALMA) });
  await askAboutAlert(page);
  await shot(page, 'ask-madison-alert');
});

test('the owner describes a rule on the Rules page: Madison fills in the form, starts no sandbox, and saves nothing', async ({ page }) => {
  await openApp(page, CLEO);
  await page.goto('/rules');
  await page.getByRole('button', { name: 'New rule' }).click({ timeout: 60_000 });
  const panel = page.getByRole('dialog', { name: 'New rule' });
  const from = Date.now();
  await panel.getByRole('textbox', { name: /^The rule, in your words/ }).fill('Tell me when a campaign spends twice its usual in a day');
  await panel.getByRole('button', { name: 'Write the rule' }).click();
  await expect(panel.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Spend twice the usual', { timeout: 120_000 });
  await shot(page, 'rule-from-words');
  expect(sandboxesSince(from)).toEqual([]);
  expect((await fake.automations()).some(({ name }) => name === 'Spend twice the usual')).toBe(false);
});

test('a member sees the chart and the rule card, and a person of another workspace sees neither', async ({ page, browser }) => {
  await openApp(page, CLEO);
  const link = await invite(page, TOBY);
  const member = await (await browser.newContext()).newPage();
  await fakeTurnstile(member);
  await openApp(member, TOBY, link);
  expect(workspaceOf(TOBY)).toBe(workspaceOf(CLEO));
  await member.goto(drawn!.path);
  await expectCards(member);
  // The button works for a member, as on a self-hosted install: it finds the rule that the owner saved.
  await member.getByRole('button', { name: 'Open in the form' }).click();
  await expect(member.getByText('This ad account already has a rule like this one')).toBeVisible({ timeout: 60_000 });
  await shot(member, 'member-chart-and-rule');
  // From words a member gets only an alert: a rule that changes ads says who can make it, and the words stay.
  await member.goto('/rules');
  await member.getByRole('button', { name: 'New rule' }).click({ timeout: 60_000 });
  const panel = member.getByRole('dialog', { name: 'New rule' });
  await panel.getByRole('textbox', { name: /^The rule, in your words/ }).fill('Pause a campaign that spends twice its usual in a day');
  await panel.getByRole('button', { name: 'Write the rule' }).click();
  await expect(panel.getByRole('alert')).toContainText('Only an owner of the workspace can make a rule that changes ads.', {
    timeout: 120_000,
  });
  await shot(member, 'member-describes-a-rule');
  await panel.getByRole('radio', { name: 'Set it up manually' }).click();
  await shot(member, 'member-sets-up-a-rule');
  await member.context().close();

  const other = await (await browser.newContext()).newPage();
  await fakeTurnstile(other);
  await openApp(other, NINA);
  expect(workspaceOf(NINA)).not.toBe(workspaceOf(CLEO));
  const status = await other.evaluate(async (id) => (await fetch(`/api/chat/sessions/${id}`)).status, drawn!.id);
  expect(status).toBe(404);
  await other.goto(drawn!.path);
  await expect(other.getByRole('textbox', { name: 'Message Madison' })).toBeVisible({ timeout: 60_000 });
  await other.waitForTimeout(3000);
  await expect(other.getByText(CHART.title)).toHaveCount(0);
  await expect(other.getByText(RULE.name)).toHaveCount(0);
  await other.context().close();
});

test('a person sends a picture: Madison gets it, it is there after a reload, and only their workspace can open it', async ({
  page,
  browser,
}) => {
  await newOwner(page, EDDA);
  await page.goto('/chat');
  const box = page.getByRole('textbox', { name: 'Message Madison' });
  await expect(box).toBeVisible({ timeout: 60_000 });
  await page.locator('input[aria-label="Upload files"]').setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: PICTURE });
  await box.fill('What is in this picture?');
  await shot(page, 'picture-in-the-composer');
  await page.getByRole('button', { name: 'Send' }).click();
  const chat = page.locator('#app-content');
  // Claude Code may write the picture again before it sends it, so its size there is not checked.
  await expect(chat.getByText(/^The fake model sees: image\/png, \d+ bytes$/)).toBeVisible({ timeout: 150_000 });
  await page.reload();
  const picture = chat.locator('img[src^="/api/chat/sessions/"]');
  await expect(picture).toBeVisible({ timeout: 60_000 });
  await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth), { timeout: 30_000 }).toBe(1);
  await shot(page, 'picture-after-reload');
  const src = (await picture.getAttribute('src'))!;
  const mine = await page.request.get(src);
  expect(await mine.body()).toEqual(PICTURE);

  const other = await (await browser.newContext()).newPage();
  await fakeTurnstile(other);
  await openApp(other, NINA);
  expect(await other.evaluate(async (path) => (await fetch(path)).status, src)).toBe(404);
  await other.context().close();
});

test('a person picks a tool and a file in the menus of the message field, and Madison is pointed to both', async ({ page }) => {
  await newOwner(page, DORA);
  await page.goto('/chat');
  const box = page.getByRole('textbox', { name: 'Message Madison' });
  await expect(box).toBeVisible({ timeout: 60_000 });
  await box.pressSequentially('/');
  const commands = page.getByRole('listbox', { name: 'Skills and tools' });
  await expect(commands.getByRole('option', { name: /campaign-analysis/ })).toBeVisible({ timeout: 60_000 });
  await expect(commands.getByRole('option', { name: /sync_codebase/ })).toHaveCount(0);
  await shot(page, 'menu-of-tools');
  await box.pressSequentially('render_chart');
  // The skill for charts names the tool too: the row is the one with the tool's own name.
  await commands
    .getByRole('option')
    .filter({ has: page.getByText('/render_chart', { exact: true }) })
    .click();
  await box.pressSequentially('of last week, by @guidelines');
  await shot(page, 'menu-of-files');
  await page
    .getByRole('listbox', { name: 'Products, records, assets, skills and knowledge' })
    .getByRole('option', { name: /knowledge\/guidelines\.md/ })
    .click();
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('The fake model was pointed to: /render_chart, @knowledge/guidelines.md')).toBeVisible({ timeout: 150_000 });
  await shot(page, 'menu-answer');
});

test('Madison publishes a report: the card, the Reports tab and its page, for the workspace only', async ({ page, browser }) => {
  await newOwner(page, ZOE);
  await ask(page, callTool('mcp__madison__publish_report', REPORT), 'The tool said:');
  const chat = page.locator('#app-content');
  const card = chat.getByRole('button', { name: `Open report ${REPORT.title}` });
  await expect(card).toBeVisible({ timeout: 60_000 });
  await page.reload();
  await expect(card).toBeVisible({ timeout: 60_000 });
  await page
    .getByRole('tablist', { name: 'Kinds of changes' })
    .getByRole('tab', { name: /^Reports/ })
    .click();
  await expect(page.getByRole('list', { name: 'Reports' }).getByText(REPORT.title)).toBeVisible();
  await shot(page, 'report-card');
  await card.click();
  const drawer = page.getByRole('dialog');
  await expect(drawer.getByText('Summer Sale spent the most this week.')).toBeVisible({ timeout: 60_000 });
  await expect(drawer.getByText('Spend in the report')).toBeVisible();
  await shot(page, 'report-open');

  const path = `/reports/${sql(`SELECT id FROM madison_chat_reports WHERE workspace_id = '${workspaceOf(ZOE)}'`)}`;
  await page.goto(path);
  await expect(page.getByText('Summer Sale spent the most this week.')).toBeVisible({ timeout: 60_000 });
  await shot(page, 'report-page');

  const other = await (await browser.newContext()).newPage();
  await fakeTurnstile(other);
  await openApp(other, NINA);
  expect(workspaceOf(NINA)).not.toBe(workspaceOf(ZOE));
  await other.goto(path);
  await expect(other.getByText('There is nothing at this address')).toBeVisible({ timeout: 60_000 });
  await expect(other.getByText(REPORT.title)).toHaveCount(0);
  await other.context().close();
});

// The turn that goes on with the answer needs a second sandbox of the workspace, which the local runtime cannot give (the top of this
// file): infra/worker/test/shown-tools.test.ts proves that turn, for each CLI.
test('Madison asks a question: a card that waits, which a member answers and another workspace cannot', async ({ page, browser }) => {
  await newOwner(page, IVY);
  await ask(page, callTool('mcp__madison__ask_question', { questions: [QUESTION] }), 'Madison has a question');
  const chat = page.locator('#app-content');
  await expect(chat.getByText(QUESTION.question)).toBeVisible();
  await page.reload();
  await expect(chat.getByRole('button', { name: /^Raise it/ })).toBeVisible({ timeout: 60_000 });
  await shot(page, 'question');
  const at = new URL(page.url());
  const id = at.searchParams.get('conversation')!;
  const link = await invite(page, LEO);

  const other = await (await browser.newContext()).newPage();
  await fakeTurnstile(other);
  await openApp(other, NINA);
  const status = await other.evaluate(
    async ({ id, question }) =>
      (
        await fetch(`/api/chat/sessions/${id}/respond`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ requestId: 'any', resolution: { kind: 'question', answers: { [question]: 'Raise it' } } }),
        })
      ).status,
    { id, question: QUESTION.question },
  );
  expect(status).toBe(404);
  await other.context().close();

  const member = await (await browser.newContext()).newPage();
  await fakeTurnstile(member);
  await openApp(member, LEO, link);
  expect(workspaceOf(LEO)).toBe(workspaceOf(IVY));
  await member.goto(`${at.pathname}${at.search}`);
  await member.getByRole('button', { name: /^Raise it/ }).click({ timeout: 60_000 });
  await member.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(member.locator('#app-content').getByText(/^Answered by .*: Raise it$/)).toBeVisible({ timeout: 60_000 });
  await shot(member, 'question-answered');
  await member.context().close();
});

// The turn after the answer needs a second sandbox too: infra/worker/test/plan.test.ts proves it, for each CLI.
test('a chat in plan mode hands over a plan: a card that waits, no change before it, and another workspace cannot approve it', async ({
  page,
  browser,
}) => {
  await newOwner(page, OTTO);
  await page.goto('/chat');
  const box = page.getByRole('textbox', { name: 'Message Madison' });
  await expect(box).toBeVisible({ timeout: 60_000 });
  const plan = page.getByRole('button', { name: 'Plan', exact: true });
  await plan.click();
  await expect(plan).toHaveAttribute('aria-pressed', 'true');
  const steps = '## Pause what does not work\n\n1. Pause **Summer Sale**, which spent 340 euros with no sale.\n2. Look again in 3 days.';
  await box.fill(`${callTool('mcp__madison__create_routine', ROUTINE)} ${callTool('mcp__madison__propose_plan', { plan: steps })}`);
  await page.getByRole('button', { name: 'Send' }).click();
  const chat = page.locator('#app-content');
  await expect(chat.getByRole('button', { name: 'Approve plan' })).toBeVisible({ timeout: 150_000 });
  await page.reload();
  await expect(chat.getByRole('button', { name: 'Approve plan' })).toBeVisible({ timeout: 60_000 });
  await expect(plan).toHaveAttribute('aria-pressed', 'true');
  await expect(chat.getByRole('button', { name: 'Allow', exact: true })).toHaveCount(0);
  expect(sql(`SELECT count(*) FROM madison_chat_routines WHERE workspace_id = '${workspaceOf(OTTO)}'`)).toBe('0');
  await shot(page, 'plan-card');

  const id = new URL(page.url()).searchParams.get('conversation')!;
  const other = await (await browser.newContext()).newPage();
  await fakeTurnstile(other);
  await openApp(other, NINA);
  const statuses = await other.evaluate(async (id) => {
    const send = async (path: string, body: object) =>
      (
        await fetch(`/api/chat/sessions/${id}/${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      ).status;
    return [
      await send('respond', { requestId: 'any', resolution: { kind: 'plan', decision: 'approve' } }),
      await send('mode', { permissionMode: 'default' }),
      await send('rewind', { messageId: '65f0000000000000000000ab' }),
    ];
  }, id);
  expect(statuses).toEqual([404, 404, 404]);
  await other.context().close();

  await chat.getByRole('button', { name: 'Approve plan' }).click();
  await expect(plan).toHaveAttribute('aria-pressed', 'false', { timeout: 60_000 });
  await shot(page, 'plan-approved');
});

test('a person edits a message: the chat goes back to before it, and Madison answers the new text', async ({ page }) => {
  await signInWithGoogle(page, MAYA);
  await page.waitForURL('**/setup', { timeout: 60_000 });
  skipSetup(MAYA);
  storeKeyThatDoesNotOpen(MAYA);
  // With a key that does not open the first message starts no sandbox: the edited one gets the only one that this workspace can have here
  // (the top of this file). What Madison knows of the earlier messages is in infra/worker/test/rewind.test.ts.
  await ask(page, 'How did last week go?', KEY_MISSING);
  const address = page.url();
  takeKeyAway(MAYA);
  await page.goto('/settings');
  await saveKey(page, 'Anthropic', KEYS.anthropic);
  await saveKey(page, 'Zernio', process.env.FAKE_ZERNIO_KEY!);
  await page.goto(address);
  // Not the side bar: with no key that opens no model writes a name for the chat, so its name there stays the first message.
  const chat = page.getByRole('region', { name: 'Chat with Madison' });
  await chat.getByText('How did last week go?', { exact: true }).hover();
  await chat.getByRole('button', { name: 'Edit message' }).click();
  await chat.getByRole('textbox', { name: 'Message text' }).fill('How did last month go?');
  await shot(page, 'message-edit');
  await chat.getByRole('button', { name: 'Save and send' }).click();
  await expect(chat.getByText('How did last month go?', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(chat.getByText('How did last week go?', { exact: true })).toHaveCount(0);
  await expect(
    chat
      .getByText(/fake model/)
      .or(chat.getByText(TURN_FAILED))
      .first(),
  ).toBeVisible({ timeout: 150_000 });
  await expect(chat.getByText(TURN_FAILED)).toHaveCount(0);
  await expect(chat.getByText(KEY_MISSING)).toHaveCount(0);
  await page.reload();
  await expect(chat.getByText('How did last month go?', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(chat.getByText('How did last week go?', { exact: true })).toHaveCount(0);
  await shot(page, 'message-edited');
});

// The run that goes on after the Allow needs a second sandbox too: infra/worker/test/actions.test.ts proves that run, and
// cloud-action-isolation.test.ts of the web app what the change writes, for each workspace.
test('Madison reads the routines, and asks before it saves one: a member sees the card, another workspace cannot answer it', async ({
  page,
  browser,
}) => {
  await newOwner(page, TESS);
  await ask(
    page,
    `${callTool('mcp__madison__list_routines', {})} ${callTool('mcp__madison__create_routine', ROUTINE)}`,
    `Create a routine: ${ROUTINE.name}`,
  );
  const chat = page.locator('#app-content');
  await expect(chat.getByText('Every Monday at 08:00 (Madrid time)', { exact: true })).toBeVisible();
  await expect(chat.getByText(ROUTINE.prompt).first()).toBeVisible();
  await page.reload();
  await expect(chat.getByRole('button', { name: 'Allow', exact: true })).toBeVisible({ timeout: 60_000 });
  await shot(page, 'routine-card');
  const saved = () => sql(`SELECT count(*) FROM madison_chat_routines WHERE workspace_id = '${workspaceOf(TESS)}'`);
  expect(saved()).toBe('0');
  const at = new URL(page.url());
  const id = at.searchParams.get('conversation')!;
  const link = await invite(page, HUGO);

  const other = await (await browser.newContext()).newPage();
  await fakeTurnstile(other);
  await openApp(other, NINA);
  const status = await other.evaluate(
    async (id) =>
      (
        await fetch(`/api/chat/sessions/${id}/respond`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ requestId: 'any', resolution: { kind: 'permission', decision: 'allow', shownInput: {} } }),
        })
      ).status,
    id,
  );
  expect(status).toBe(404);
  await other.context().close();

  // Any member may allow it, as in self-hosted Madison. This one says no: nothing is saved.
  const member = await (await browser.newContext()).newPage();
  await fakeTurnstile(member);
  await openApp(member, HUGO, link);
  expect(workspaceOf(HUGO)).toBe(workspaceOf(TESS));
  await member.goto(`${at.pathname}${at.search}`);
  await member.getByRole('button', { name: 'Deny', exact: true }).click({ timeout: 60_000 });
  await expect(
    member
      .locator('#app-content')
      .getByText(/Denied/)
      .first(),
  ).toBeVisible({ timeout: 60_000 });
  await shot(member, 'routine-denied');
  await member.context().close();
  expect(saved()).toBe('0');
});

for (const [n, { tool, title, input }] of OTHER_CHANGES.entries())
  test(`Madison asks before ${tool}`, async ({ page }) => {
    await newOwner(page, { sub: `g-change-${n}`, email: `change${n}@example.org`, email_verified: true, name: 'Change Example' });
    await ask(page, callTool(`mcp__madison__${tool}`, input), title);
    const chat = page.locator('#app-content');
    await expect(chat.getByRole('button', { name: 'Allow', exact: true })).toBeVisible();
    await shot(page, `card-${tool}`);
  });

test('Madison stages an ad change, and nothing reaches the ad network before a person confirms it', async ({ page }) => {
  await newOwner(page, RUTH);
  const pause = { campaignId: CAMPAIGN.id, stage: 'true', body: { status: 'paused' } };
  await ask(page, callTool('mcp__zernio__call_operation', { operation_id: 'updateCampaign', arguments: pause }), 'ad_change');
  await openAdsTab(page);
  await expect(page.getByRole('button', { name: 'Confirm 1 change' })).toBeEnabled({ timeout: 60_000 });
  await shot(page, 'owner-staged-change');
  const chat = new URL(page.url());
  const changes = await fake.adChanges();
  expect(changes.map(({ status }) => status)).toEqual(['staged']);
  staged = { chat: `${chat.pathname}${chat.search}`, changeId: changes[0]!.id };
});

test('the owner invites a member', async ({ page }) => {
  await openApp(page, RUTH);
  inviteLink = await invite(page, OMAR);
});

test('a member sees the staged change, cannot confirm it, and the server refuses it too', async ({ page }) => {
  await openApp(page, OMAR, inviteLink);
  expect(workspaceOf(OMAR)).toBe(workspaceOf(RUTH));
  await page.goto(staged!.chat);
  await openAdsTab(page);
  const confirm = page.getByTitle('Only the owner can confirm').filter({ hasText: /^Confirm/ });
  await expect(confirm).toBeDisabled();
  await shot(page, 'member-staged-change');
  const refused = await page.evaluate(async (changeId) => {
    const response = await fetch(`/api/ad-changes/${changeId}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'approve' }),
    });
    return { status: response.status, body: await response.text() };
  }, staged!.changeId);
  expect(refused.status).toBe(403);
  // For the role, not for the page that asked.
  expect(refused.body).toMatch(/owner/i);
  expect((await fake.adChanges()).map((change) => change.status)).toEqual(['staged']);
});

test('the owner confirms the change, and Zernio gets it', async ({ page }) => {
  await openApp(page, RUTH);
  await page.goto(staged!.chat);
  await openAdsTab(page);
  await page.getByRole('button', { name: 'Confirm 1 change' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(CAMPAIGN.name);
  await shot(page, 'owner-confirm');
  await dialog.getByRole('button', { name: 'Confirm 1 change' }).click();
  await expect.poll(async () => (await fake.adChanges()).map((change) => change.status), { timeout: 60_000 }).toEqual(['confirmed']);
  await shot(page, 'owner-confirmed');
  // After a reload too, the chat says what was pushed, and who did it.
  await page.reload();
  const pushed = page.getByRole('list', { name: 'Pushed ad changes' });
  await expect(pushed.getByRole('listitem')).toHaveCount(1, { timeout: 60_000 });
  await expect(pushed).toContainText(CAMPAIGN.name);
  await expect(pushed).toContainText(RUTH.email);
  await expect(pushed).not.toContainText('Result unknown');
  await shot(page, 'owner-pushed');
});

// The end of a workspace: only the made-up ones of this stack.

/** The answers of a route wait until `answer`, so that a screen shows its wait and then what went wrong. */
async function holds(page: Page, path: string) {
  let answer!: (status: number, message: string) => void;
  const given = new Promise<{ status: number; message: string }>((resolve) => (answer = (status, message) => resolve({ status, message })));
  await page.route(`**${path}`, async (route) => {
    const { status, message } = await given;
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ error: message }) });
  });
  return { answer, release: () => page.unroute(`**${path}`) };
}

test('a member sees no export and no delete, and the server refuses both', async ({ page }) => {
  await openApp(page, OMAR);
  await page.goto('/settings');
  await expect(page.getByRole('region', { name: 'Members' })).toBeVisible({ timeout: 60_000 });
  await expect(dataPanel(page)).toHaveCount(0);
  const workspaceId = workspaceOf(OMAR);
  const before = rowsOf(workspaceId);
  const answers = await page.evaluate(async (confirm) => {
    const exported = await fetch('/api/workspace/export');
    const deleted = await fetch('/api/workspace/delete', { method: 'POST', body: JSON.stringify({ confirm }) });
    return [exported.status, deleted.status];
  }, workspaceId);
  expect(answers).toEqual([403, 403]);
  expect(rowsOf(workspaceId)).toEqual(before);
  await shot(page, 'member-settings');
});

test('the owner exports the workspace, deletes it, and starts again with an empty one; the member is out', async ({ page, browser }) => {
  await openApp(page, RUTH);
  await page.goto('/settings');
  const workspaceId = workspaceOf(RUTH);
  const panel = dataPanel(page);
  await expect(panel).toBeVisible({ timeout: 60_000 });
  // The keys above it are read.
  await expect(page.getByText('Anthropic API key').first()).toBeVisible({ timeout: 60_000 });
  await shot(page, 'owner-settings', { show: panel });

  const heldExport = await holds(page, '/api/workspace/export');
  await panel.getByRole('button', { name: 'Export' }).click();
  await expect(panel.getByRole('status')).toContainText('Madison makes the zip');
  await shot(page, 'export-wait', { show: panel });
  heldExport.answer(503, 'The files of this workspace cannot be reached now. Try again later');
  await expect(panel).toContainText('cannot be reached now');
  await shot(page, 'export-error', { show: panel });
  await heldExport.release();

  const saved = page.waitForEvent('download');
  await panel.getByRole('button', { name: 'Export' }).click();
  const file = await (await saved).path();
  expect(execFileSync('unzip', ['-Z1', file], { encoding: 'utf8' })).toContain('rows/madison_chat_sessions.json');
  // What its files hold: in the zip itself they are compressed.
  const zip = execFileSync('unzip', ['-p', file], { encoding: 'utf8', maxBuffer: 100_000_000 });
  // The messages of a cloud chat come from the workspace's object.
  expect(zip.includes('The tool said:')).toBe(true);
  for (const key of [KEYS.anthropic, process.env.FAKE_ZERNIO_KEY!]) expect(zip.includes(key)).toBe(false);
  await expect(panel.getByText('The zip is in your downloads.')).toBeVisible();

  const omar = await browser.newContext();
  const omarPage = await omar.newPage();
  await fakeTurnstile(omarPage);
  await openApp(omarPage, OMAR);

  await panel.getByRole('button', { name: 'Delete workspace' }).click();
  const dialog = page.getByRole('dialog');
  const red = dialog.getByRole('button', { name: 'Delete workspace' });
  await expect(red).toBeDisabled();
  await shot(page, 'delete-dialog');
  await dialog.getByRole('textbox').fill('Another name');
  await expect(red).toBeDisabled();
  await dialog.getByRole('textbox').fill(RUTH.name);
  await expect(red).toBeEnabled();
  await shot(page, 'delete-dialog-name');
  const heldDelete = await holds(page, '/api/workspace/delete');
  await red.click();
  // The dialog also says that the zip of the export is there.
  await expect(dialog.getByRole('status').filter({ hasText: 'Madison stops what runs' })).toBeVisible();
  await shot(page, 'delete-wait');
  heldDelete.answer(503, 'The files of this workspace cannot be reached now. Try again later');
  await expect(dialog).toContainText('cannot be reached now');
  await shot(page, 'delete-refused');
  await heldDelete.release();
  expect(rowsOf(workspaceId)).toMatchObject({ madison_members: 2 });
  const others = rowsOf(workspaceOf(CLEO));
  expect(others.madison_chat_sessions).toBeGreaterThan(0);
  const before = await zernioNow();
  await red.click();
  await page.waitForURL(/\/workspace-deleted\?new=tomorrow$/, { timeout: 120_000 });
  await expect(page.getByRole('heading', { name: 'Your workspace is deleted' })).toBeVisible();
  await shot(page, 'workspace-deleted');

  expect(Object.values(rowsOf(workspaceId)).every((count) => count === 0)).toBe(true);
  expect(sessionsIn(workspaceId)).toBe(0);
  expect(sql(`SELECT status FROM madison_workspaces WHERE id = '${workspaceId}'`)).toBe('deleting');
  expect(sql(`SELECT action FROM madison_audit WHERE workspace_id = '${workspaceId}'`)).toBe('workspace.deleted');
  await expectZernioUntouched(before);

  // Another workspace has its rows, and its chat with the messages from its own object.
  expect(rowsOf(workspaceOf(CLEO))).toEqual(others);
  const cleo = await browser.newContext();
  const cleoPage = await cleo.newPage();
  await fakeTurnstile(cleoPage);
  await openApp(cleoPage, CLEO);
  await cleoPage.goto(drawn!.path);
  await expectCards(cleoPage);
  await cleo.close();

  // The member's open tab: the next page is the login page.
  await omarPage.goto('/settings');
  await expect(omarPage.getByRole('heading', { name: 'Log in to Madison' })).toBeVisible({ timeout: 60_000 });
  await omar.close();

  // One new workspace a day: today the login says so, and from the next day it makes one.
  await page.getByRole('link', { name: 'Go to login' }).click();
  await signInWithGoogle(page, RUTH);
  await expect(page.getByText('This account has no new workspace today.')).toBeVisible({ timeout: 60_000 });
  sql(`UPDATE madison_signups SET workspace_at = workspace_at - interval '1 day' WHERE free_workspace_id = '${workspaceId}'`);
  await signInWithGoogle(page, RUTH);
  await inTheApp(page);
  const fresh = workspaceOf(RUTH);
  expect(fresh).not.toBe(workspaceId);
  expect(rowsOf(fresh)).toMatchObject({ madison_members: 1, madison_secrets: 0, madison_chat_sessions: 0 });
});

test('a delete stops the chat and the job that run, each with its sandbox', async ({ page }) => {
  test.setTimeout(9 * 60_000);
  await newOwner(page, JUNE);
  const workspaceId = workspaceOf(JUNE);
  const from = Date.now();
  await page.goto('/chat');
  const box = page.getByRole('textbox', { name: 'Message Madison' });
  await expect(box).toBeVisible({ timeout: 60_000 });
  await box.fill('Think about my ads. wait:300');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect.poll(() => sandboxesSince(from).length, { timeout: 120_000 }).toBeGreaterThan(0);
  const running = () => {
    const made = new Set(sandboxesSince(from));
    return containersNow().filter((name) => made.has(name));
  };
  // Docker made it above; it runs a moment later.
  await expect.poll(running, { timeout: 60_000 }).not.toEqual([]);
  // As the scheduler starts it (configs.mjs).
  const runJob = async (jobId: string, prompt: string) => {
    const data = { workspaceId, jobId, prompt, schema: { type: 'object', properties: {}, additionalProperties: false } };
    return (await page.request.post('/__e2e/run-job', { timeout: 8 * 60_000, data })).json();
  };
  const job = runJob('e2e-job-1', callTool('Bash', { command: 'timeout 240 tail -f /dev/null', timeout: 300_000 }));
  const processes = (name: string) => {
    try {
      return execFileSync('docker', ['top', name], { encoding: 'utf8', stdio: 'pipe' });
    } catch {
      return ''; // It is gone, or not started yet.
    }
  };
  await expect.poll(() => running().some((name) => processes(name).includes('tail -f /dev/null')), { timeout: 120_000 }).toBe(true);

  await page.goto('/settings');
  await expect(dataPanel(page)).toBeVisible({ timeout: 60_000 });
  const before = await zernioNow();
  await deleteInSettings(page, JUNE.name);
  await page.waitForURL(/\/workspace-deleted\?new=tomorrow$/, { timeout: 120_000 });
  await expect.poll(running, { timeout: 60_000 }).toEqual([]);
  expect((await job).status).not.toBe('done');
  expect(await runJob('e2e-job-2', 'Check')).toMatchObject({ status: 'not-started', error: 'This workspace is being deleted.' });
  expect(running()).toEqual([]);
  expect(Object.values(rowsOf(workspaceId)).every((count) => count === 0)).toBe(true);
  await expectZernioUntouched(before);
});

test('a delete that stopped halfway: the owner reads it on every page and after a new login, and finishes it', async ({ page }) => {
  await signInWithGoogle(page, VERA);
  await page.waitForURL((url) => url.pathname === '/setup', { timeout: 60_000 });
  const workspaceId = workspaceOf(VERA);
  // As a delete leaves it when a store fails: marked, with its rows and its members (workspace-exit/delete.ts).
  sql(`UPDATE madison_workspaces SET status = 'deleting' WHERE id = '${workspaceId}'`);
  await page.goto('/chat');
  await page.waitForURL('**/delete-workspace');
  await expect(page.getByRole('heading', { name: 'The delete is not finished' })).toBeVisible();
  await shot(page, 'delete-halfway');
  await page.context().clearCookies();
  await signInWithGoogle(page, VERA);
  await page.waitForURL('**/delete-workspace', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Finish the delete' }).click();
  await page.waitForURL(/\/workspace-deleted\?new=tomorrow$/, { timeout: 120_000 });
  expect(Object.values(rowsOf(workspaceId)).every((count) => count === 0)).toBe(true);
  expect(sessionsIn(workspaceId)).toBe(0);
});
