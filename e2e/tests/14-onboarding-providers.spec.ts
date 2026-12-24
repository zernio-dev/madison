import { expect, test, type Page } from '@playwright/test';

import { KEY, usual } from '../lib/fake';
import { finishSetup } from '../lib/flow';
import { ANSWERS, KEYS, keepEnv, LABELS, PROVIDER_SETTING, signCodexOut, withProvider } from '../lib/onboarding';
import { chatRegion, providerPanel, reviewRunsAsJob, saveProviderKey, sendChat, stepOne } from '../lib/onboarding-walk';
import { compose, freshMadison, waitHealthy } from '../lib/stack';
import { shot, signedIn } from '../lib/ui';

/**
 * The page chooses the provider (no MADISON_PROVIDER): OpenAI or Gemini picked in Settings runs new chats and jobs, also after a
 * restart of the agent service, and a choice whose runtime cannot start leaves Claude running. The onboarding of an install that
 * chose its provider before is in 14-onboarding-fresh.spec.ts and 14-onboarding-earlier.spec.ts.
 */

/** The agent's log since `since` (an ISO time). */
const agentLog = (since: string) => compose('logs', '--no-color', '--since', since, 'agent');
/** What the agent logs when new work goes to a provider (apps/server/src/runtime/switch.ts). */
const runsLine = (setting: 'codex' | 'gemini') => `provider: ${setting} runs new chats, jobs, titles and rule drafts`;
/** The flag file that makes the fake gemini start as a version Madison refuses (.github/fake-model/gemini). */
const GEMINI_FAILS = '/tmp/fake-gemini-fails';

/** Opens the panel of the model in Settings. It is open by itself while a key or a login is missing. */
async function openModel(page: Page): Promise<void> {
  await page.goto('/settings');
  const panel = providerPanel(page);
  await expect(async () => {
    if (!(await panel.isVisible())) await page.getByRole('button', { name: 'Change the model' }).click({ timeout: 2_000 });
    await expect(panel).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
}

/** Chooses the provider in Settings (no MADISON_PROVIDER), and saves its key there. */
async function chooseInPage(page: Page, provider: 'openai-key' | 'gemini'): Promise<void> {
  await openModel(page);
  const panel = providerPanel(page);
  const radio = panel.getByRole('radio', { name: new RegExp(`^${LABELS[provider]}`) });
  await expect(radio).toBeEnabled({ timeout: 60_000 });
  await radio.click();
  await expect(panel.getByRole('status')).toHaveText(`Saved: ${LABELS[provider]}.`, { timeout: 30_000 });
  await expect(radio).toHaveAttribute('aria-checked', 'true');
  if (provider === 'gemini') await saveProviderKey(page, 'gemini', KEYS.gemini);
  else await saveProviderKey(page, 'openai', KEYS.openai);
}

/**
 * The provider chosen in the page, with no MADISON_PROVIDER: an install signed in to Claude (.env's login)
 * where the person picks OpenAI or Gemini in Settings. New chats and jobs go to it after its check, and still after a
 * restart of the agent service.
 */
for (const provider of ['openai-key', 'gemini'] as const)
  test.describe(`${provider}, chosen in the page`, () => {
    test.describe.configure({ mode: 'serial' });
    let page: Page;
    let restoreEnv: () => void = () => {};
    const label = LABELS[provider];
    const setting = PROVIDER_SETTING[provider] as 'codex' | 'gemini';

    test.beforeAll(async ({ browser }) => {
      test.setTimeout(10 * 60_000);
      restoreEnv = keepEnv();
      signCodexOut();
      // No MADISON_PROVIDER: the page chooses.
      withProvider('claude');
      await freshMadison(usual());
      page = await (await browser.newContext()).newPage();
    });

    test.afterAll(async () => {
      test.setTimeout(6 * 60_000);
      await page?.context().close();
      restoreEnv();
      waitHealthy();
    });

    test(`the set-up, then ${label} chosen in Settings runs new work after its check`, async () => {
      test.setTimeout(8 * 60_000);
      const since = new Date().toISOString();
      await signedIn(page, KEY);
      await expect(page.getByRole('heading', { name: 'Set up Madison' })).toBeVisible({ timeout: 60_000 });
      await stepOne(page);
      await finishSetup(page);
      await chooseInPage(page, provider);
      // New work goes to it once its runtime passed its check (up to 300 s).
      await expect.poll(() => agentLog(since), { timeout: 330_000, intervals: [3_000] }).toContain(runsLine(setting));
      await expect(providerPanel(page)).not.toContainText('Madison keeps Claude');
      await shot(page, `${provider}-page-choice`, { only: 'desktop' });
    });

    test(`a chat answers from ${label}`, async () => {
      await sendChat(page, `Hello, Madison, on ${label} of the page.`);
      await expect(chatRegion(page)).toContainText(ANSWERS[provider], { timeout: 120_000 });
    });

    test('a review that a person asks for runs as a job and ends with its result', async () => {
      await reviewRunsAsJob(page);
    });

    test(`after a restart of the agent service, new chats still go to ${label}`, async () => {
      test.setTimeout(8 * 60_000);
      const since = new Date().toISOString();
      compose('restart', 'agent');
      waitHealthy();
      // The agent asks the web app for the choice at its start, and starts the runtime again.
      await expect.poll(() => agentLog(since), { timeout: 330_000, intervals: [3_000] }).toContain(runsLine(setting));
      await sendChat(page, `Hello again, Madison, on ${label} after a restart.`);
      await expect(chatRegion(page)).toContainText(ANSWERS[provider], { timeout: 120_000 });
      await expect(chatRegion(page)).not.toContainText(ANSWERS.claude);
    });
  });

/** A page choice whose runtime cannot start (a Gemini CLI of another version) leaves Claude running, and the page says so. */
test.describe('gemini, chosen in the page, does not start', () => {
  test.describe.configure({ mode: 'serial' });
  let page: Page;
  let restoreEnv: () => void = () => {};

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(10 * 60_000);
    restoreEnv = keepEnv();
    withProvider('claude');
    await freshMadison(usual());
    compose('exec', '-T', 'agent', 'touch', GEMINI_FAILS);
    page = await (await browser.newContext()).newPage();
  });

  test.afterAll(async () => {
    test.setTimeout(6 * 60_000);
    await page?.context().close();
    restoreEnv();
    waitHealthy();
    // Last: a container that is down must not stop the steps above.
    compose('exec', '-T', 'agent', 'rm', '-f', GEMINI_FAILS);
  });

  test('the choice is kept, Claude keeps running, and Settings says so', async () => {
    test.setTimeout(8 * 60_000);
    const since = new Date().toISOString();
    await signedIn(page, KEY);
    await expect(page.getByRole('heading', { name: 'Set up Madison' })).toBeVisible({ timeout: 60_000 });
    await stepOne(page);
    await finishSetup(page);
    // Gemini does not start, so Claude runs on.
    await chooseInPage(page, 'gemini');
    await expect
      .poll(() => agentLog(since), { timeout: 330_000, intervals: [3_000] })
      .toContain('model choice: gemini did not start, claude runs');
    expect(agentLog(since)).not.toContain(runsLine('gemini'));
    // The page reads /health once per load, and /health may say Gemini runs while a retry of its check runs: the page is read
    // again until the panel says that Claude stands in. While Gemini starts, it does not say so.
    await expect
      .poll(
        async () => {
          await openModel(page);
          return (await providerPanel(page).textContent()) ?? '';
        },
        { timeout: 330_000, intervals: [5_000] },
      )
      .toMatch(/Madison keeps Claude/);
    await shot(page, 'gemini-page-choice-failed', { only: 'desktop' });
  });

  test('a chat answers from Claude', async () => {
    await sendChat(page, 'Hello, Madison, after a choice that did not start.');
    await expect(chatRegion(page)).toContainText(ANSWERS.claude, { timeout: 120_000 });
  });
});
