import { expect, test, type Page } from '@playwright/test';

import { KEY, usual } from '../lib/fake';
import { chooseAdAccount, finishSetup, storyStep } from '../lib/flow';
import {
  ANSWERS,
  DEVICE_CODE,
  DEVICE_LINK,
  KEYS,
  keepEnv,
  LABELS,
  lastRequestedJob,
  NAMES_CLAUDE,
  press,
  PROVIDER_SETTING,
  type ProviderCase,
  signCodexOut,
  withEarlierDataToken,
  withoutClaudeLogin,
  withProvider,
} from '../lib/onboarding';
import { seedMonitoring, seedSetupDone, unseedSetup } from '../lib/seed';
import { compose, freshMadison, waitHealthy } from '../lib/stack';
import { shot, signedIn, textOf } from '../lib/ui';

/**
 * The whole onboarding for each model provider (ZERNIO-4980): Claude with an API key, OpenAI with an API key, OpenAI with the
 * ChatGPT sign-in, and Gemini with an API key, each from a fresh install and from an install with earlier data. Each walks every
 * step of the set-up to a chat answer and one job result, and checks that no step dead-ends: every Continue opens, every button
 * pressed has its effect, and no text sends the person to Claude while another provider is chosen.
 *
 * The install chooses the provider (MADISON_PROVIDER in .env, as `scripts/setup --provider` writes it): the agent runs it, and step 2
 * reads it from the agent and asks for its key or sign-in. Fresh: what `scripts/setup --web` leaves, with no Claude login in .env.
 * Earlier data: the Madison of before ran on Claude, with a Claude login and a chat; setup kept its data (the token in .env) and its
 * .env, so the page asks whether to keep the data, and the person keeps it.
 * Then the page chooses (no MADISON_PROVIDER): OpenAI or Gemini picked in step 2 runs new chats and jobs, also after a restart of
 * the agent service, and a choice whose runtime cannot start leaves Claude running.
 * No real provider runs: the fake model answers for Claude, the fake `codex` and `gemini` programs for the others
 * (.github/fake-model, set in e2e/compose.yaml), and the fake model checks the keys typed in the page.
 */
const CASES: ProviderCase[] = ['claude', 'openai-key', 'openai-chatgpt', 'gemini'];
const STARTS = ['fresh', 'earlier'] as const;
const EARLIER_QUESTION = 'Hello, Madison, from the Madison of before.';

/** The steps of one walk, in order. */
type Step = 'step 1' | 'step 2 sign-in' | 'step 2 continue' | 'steps 3 to 5' | 'chat' | 'job';
const STEPS: Step[] = ['step 1', 'step 2 sign-in', 'step 2 continue', 'steps 3 to 5', 'chat', 'job'];

/**
 * What main cannot do yet, with the issue that brings it: such a step runs as `test.fixme`, and every step after it too (each step
 * needs the one before). Delete a line when its work lands on main: the step must then pass.
 */
const NOT_ON_MAIN_YET: Partial<Record<ProviderCase, Partial<Record<Step, string>>>> = {};

/** Marks the step as not on main yet, with its reason, when it or a step before it is. */
function pendingStep(provider: ProviderCase, step: Step): void {
  const pending = NOT_ON_MAIN_YET[provider] ?? {};
  const first = STEPS.slice(0, STEPS.indexOf(step) + 1).find((one) => pending[one]);
  test.fixme(first !== undefined, first === step ? (pending[step] ?? '') : `after ${first}: ${pending[first!] ?? ''}`);
}

const chatRegion = (page: Page) => page.getByRole('region', { name: 'Chat with Madison' });
const providerPanel = (page: Page) => page.getByRole('group', { name: 'Model provider' });

async function sendChat(page: Page, text: string): Promise<void> {
  await page.goto('/chat');
  await expect(chatRegion(page)).toBeVisible({ timeout: 60_000 });
  await page.getByRole('textbox', { name: 'Message Madison' }).fill(text);
  await page.getByRole('button', { name: 'Send' }).click();
}

/** The main button of step 2 with a typed key: it saves it, and the set-up goes on once the agent has it. Then back to step 2, to look at it. */
async function saveAndGoBack(page: Page): Promise<void> {
  await storyStep(page, 2).getByRole('button', { name: 'Save and continue' }).click();
  await expect(storyStep(page, 3)).toBeVisible({ timeout: 120_000 });
  await press(page, 3, 'Back');
  await expect(storyStep(page, 2)).toBeVisible({ timeout: 60_000 });
}

/** The panel of step 2 shows the provider that the install chose, as chosen. */
async function expectProvider(page: Page, label: 'OpenAI' | 'Gemini'): Promise<void> {
  const panel = providerPanel(page);
  await expect(panel).toBeVisible({ timeout: 60_000 });
  await expect(panel.getByRole('radio', { name: new RegExp(`^${label}`) })).toHaveAttribute('aria-checked', 'true', { timeout: 60_000 });
}

/**
 * Saves a provider key in its field of the panel. The set-up then goes on by itself, and Back shows the key as saved. `another`: another
 * model runs already, so the step waits for nothing: the key has a Save of its own beside its field, and Continue is open.
 */
async function saveProviderKey(page: Page, name: 'openai' | 'gemini', key: string, another = false): Promise<void> {
  const field = page.locator(`input#provider-key-${name}`);
  await expect(field).toBeVisible({ timeout: 60_000 });
  if (another) {
    const step = storyStep(page, 2);
    const save = field.locator('xpath=ancestor::form[1]').getByRole('button', { name: 'Save', exact: true });
    await expect(save).toBeVisible({ timeout: 60_000 });
    await expect(step.getByRole('button', { name: 'Save and continue' })).toHaveCount(0);
    await field.fill(key);
    await save.click();
    await expect(step.getByRole('button', { name: 'Continue', exact: true })).toBeEnabled({ timeout: 60_000 });
  } else {
    await field.fill(key);
    await saveAndGoBack(page);
  }
  await expect(field).toHaveCount(0, { timeout: 60_000 });
  await expect(providerPanel(page).getByRole('img', { name: 'Saved' }).first()).toBeVisible({ timeout: 30_000 });
}

/** Step 1: the company's name when asked, and an ad account; its Continue opens step 2. */
async function stepOne(page: Page): Promise<void> {
  const company = page.getByRole('group', { name: 'Your company' });
  if (await company.getByLabel('Company name').isVisible()) {
    await company.getByLabel('Company name').fill('Onboarding Shop');
    await company.getByRole('button', { name: 'Save name' }).click();
    await expect(company.getByLabel('Company name')).toHaveCount(0, { timeout: 60_000 });
  }
  await chooseAdAccount(page, 'Google Ads', /Example Shop/);
  await press(page, 1, 'Continue');
  await expect(storyStep(page, 2)).toBeVisible({ timeout: 60_000 });
}

/** A review that a person asks for in the feed runs as a job and ends with its result; no typed key is in the page or a log. */
async function reviewRunsAsJob(page: Page): Promise<void> {
  seedMonitoring();
  await page.goto('/');
  // One alert of the feed, by its title: each alert has its own Review button.
  const alert = page.getByRole('article', { name: /Click price on Example Brand Search/ }).first();
  await expect(alert).toBeVisible({ timeout: 60_000 });
  const review = alert.getByRole('button', { name: 'Review', exact: true });
  await expect(review).toBeEnabled({ timeout: 60_000 });
  await review.click();
  await expect.poll(lastRequestedJob, { timeout: 180_000, intervals: [3_000] }).toBe('succeeded');
  await expect(alert.getByText(/^Reviewed /)).toBeVisible({ timeout: 60_000 });
  await expect(alert).not.toContainText('Review failed');
  // No key typed in the page is in it, or in a log.
  const logs = compose('logs', '--no-color', 'web', 'agent');
  for (const key of Object.values(KEYS)) {
    expect(await textOf(page)).not.toContain(key);
    expect(logs).not.toContain(key);
  }
}

for (const start of STARTS)
  for (const provider of CASES)
    test.describe(`${provider}, ${start === 'fresh' ? 'a fresh install' : 'an install with earlier data'}`, () => {
      test.describe.configure({ mode: 'serial' });
      let page: Page;
      let restoreEnv: () => void = () => {};
      const label = LABELS[provider];
      const tag = `${provider}-${start}`;

      test.beforeAll(async ({ browser }) => {
        // Containers start again twice here: more than a test's time.
        test.setTimeout(10 * 60_000);
        restoreEnv = keepEnv();
        // Before the restart of freshMadison, so that the agent reads the signed-out state when it starts.
        signCodexOut();
        await freshMadison(usual());
        page = await (await browser.newContext()).newPage();
        if (start === 'earlier') {
          // The Madison of before: signed in to Claude (.env's login), one chat on it, and the set-up not finished. The chat needs the
          // open app: the end of the set-up is there for as long as it runs.
          seedSetupDone();
          await signedIn(page);
          await sendChat(page, EARLIER_QUESTION);
          await expect(chatRegion(page)).toContainText(ANSWERS.claude, { timeout: 120_000 });
          unseedSetup();
          withEarlierDataToken();
        } else withoutClaudeLogin();
        withProvider(provider);
        // The services read .env again.
        waitHealthy();
      });

      test.afterAll(async () => {
        test.setTimeout(6 * 60_000);
        await page?.context().close();
        restoreEnv();
        waitHealthy();
      });

      test('sign in, then step 1: the company and an ad account', async () => {
        pendingStep(provider, 'step 1');
        // The Madison of before keeps its session: the person is still signed in.
        if (start === 'fresh') await signedIn(page, KEY);
        else await page.goto('/');
        await expect(page.getByRole('heading', { name: 'Set up Madison' })).toBeVisible({ timeout: 60_000 });
        if (start === 'earlier') {
          const earlier = page.getByRole('group', { name: 'Earlier data' });
          await expect(earlier).toContainText('kept it', { timeout: 60_000 });
          await shot(page, `${tag}-earlier-data`, { only: 'desktop' });
          await earlier.getByRole('button', { name: /keep it/i }).click();
          await expect(earlier).toContainText('Kept: the chats and reports of your earlier Madison.', { timeout: 30_000 });
        }
        await stepOne(page);
      });

      test(`step 2: ${label}${provider === 'openai-chatgpt' ? ' with the ChatGPT sign-in' : ' with its key'}`, async () => {
        pendingStep(provider, 'step 2 sign-in');
        if (provider === 'claude') {
          const claude = page.getByRole('group', { name: 'Claude', exact: true });
          if (start === 'fresh') {
            const field = claude.locator('input#anthropic-key');
            await expect(field).toBeVisible({ timeout: 60_000 });
            await field.fill(KEYS.anthropic);
            await saveAndGoBack(page);
            await expect(field).toHaveCount(0, { timeout: 60_000 });
          }
          // Signed in: the agent took the key over its callback route, or has .env's login of before.
          await expect
            .poll(
              async () => {
                await page.reload();
                await expect(storyStep(page, 2)).toBeVisible({ timeout: 60_000 });
                return (await claude.textContent().catch(() => '')) ?? '';
              },
              { timeout: 120_000, intervals: [3_000] },
            )
            .toContain('Connected');
        } else {
          await expectProvider(page, label as 'OpenAI' | 'Gemini');
          if (provider === 'openai-key') await saveProviderKey(page, 'openai', KEYS.openai);
          if (provider === 'gemini') await saveProviderKey(page, 'gemini', KEYS.gemini);
          if (provider === 'openai-chatgpt') {
            // The ChatGPT login: Madison runs Codex's device flow and shows its link and code.
            await providerPanel(page).getByRole('button', { name: 'Use your ChatGPT subscription' }).click();
            const signIn = page.getByRole('group', { name: 'ChatGPT login' });
            await signIn.getByRole('button', { name: 'Log in with ChatGPT' }).click();
            await expect(signIn.getByRole('link', { name: DEVICE_LINK.replace('https://', '') })).toBeVisible({ timeout: 60_000 });
            await expect(signIn.getByLabel('One-time code')).toContainText(DEVICE_CODE);
            await shot(page, `${tag}-device-code`, { only: 'desktop' });
            await expect(signIn).toContainText('Logged in with ChatGPT.', { timeout: 60_000 });
            await expect(providerPanel(page)).toContainText('Logged in with ChatGPT', { timeout: 60_000 });
          }
        }
        await page.waitForLoadState('networkidle');
        await shot(page, `${tag}-step-2`, { only: 'desktop' });
      });

      test(`step 2 is about ${label}, and its Continue opens`, async () => {
        pendingStep(provider, 'step 2 continue');
        const step = storyStep(page, 2);
        // The step is about the chosen provider: no line sends the person to Claude.
        if (provider !== 'claude') {
          await expect(step).not.toContainText(NAMES_CLAUDE, { timeout: 60_000 });
          await expect(step).toContainText(label);
        }
        await press(page, 2, 'Continue');
        await expect(storyStep(page, 3)).toBeVisible({ timeout: 60_000 });
      });

      test('steps 3 to 5: the brain and the rules skipped, what comes next, and Done opens Madison', async () => {
        pendingStep(provider, 'steps 3 to 5');
        await press(page, 3, 'Skip');
        const rules = storyStep(page, 4);
        await expect(rules).toBeVisible({ timeout: 60_000 });
        await expect(
          rules.getByRole('region', { name: 'Suggested for your account' }).or(rules.getByText(/No suggestions right now/)),
        ).toBeVisible({ timeout: 120_000 });
        if (provider !== 'claude') await expect(rules).not.toContainText(NAMES_CLAUDE);
        await press(page, 4, 'Continue');
        const done = storyStep(page, 5).getByRole('button', { name: 'Open Madison' });
        await expect(done, 'Done stays closed').toBeEnabled({ timeout: 120_000 });
        await done.click();
        await expect(page.getByRole('heading', { name: 'Set up Madison' })).toHaveCount(0, { timeout: 30_000 });
      });

      test(`a chat answers from ${label}`, async () => {
        pendingStep(provider, 'chat');
        await sendChat(page, `Hello, Madison, on ${label}.`);
        await expect(chatRegion(page)).toContainText(ANSWERS[provider], { timeout: 120_000 });
        if (provider !== 'claude') await expect(chatRegion(page)).not.toContainText(NAMES_CLAUDE);
        await shot(page, `${tag}-chat`, { only: 'desktop' });
        if (start === 'earlier') {
          // The chat of before is still there, with its question: the oldest of the two (its title is the one that Madison wrote).
          const ids = await page.evaluate(async () => {
            const response = await fetch('/api/chat/sessions?limit=50');
            return ((await response.json()) as { items: { id: string }[] }).items.map((item) => item.id);
          });
          expect(ids).toHaveLength(2);
          await page.goto(`/chat?conversation=${ids[1]}`);
          await expect(chatRegion(page)).toContainText(EARLIER_QUESTION, { timeout: 60_000 });
          await expect(chatRegion(page)).toContainText(ANSWERS.claude);
        }
      });

      test('a review that a person asks for runs as a job and ends with its result', async () => {
        pendingStep(provider, 'job');
        await reviewRunsAsJob(page);
      });
    });

/** The agent's log since `since` (an ISO time). */
const agentLog = (since: string) => compose('logs', '--no-color', '--since', since, 'agent');
/** What the agent logs when new work goes to a provider (apps/server/src/runtime/switch.ts). */
const runsLine = (setting: 'codex' | 'gemini') => `provider: ${setting} runs new chats, jobs, titles and rule drafts`;
/** The flag file that makes the fake gemini start as a version Madison refuses (.github/fake-model/gemini). */
const GEMINI_FAILS = '/tmp/fake-gemini-fails';

/** Chooses the provider in the panel of step 2 (no MADISON_PROVIDER), and saves its key there. */
async function chooseInPage(page: Page, provider: 'openai-key' | 'gemini', another = false): Promise<void> {
  const panel = providerPanel(page);
  await expect(panel).toBeVisible({ timeout: 60_000 });
  const radio = panel.getByRole('radio', { name: new RegExp(`^${LABELS[provider]}`) });
  await expect(radio).toBeEnabled({ timeout: 60_000 });
  await radio.click();
  await expect(panel.getByRole('status')).toHaveText(`Saved: ${LABELS[provider]}.`, { timeout: 30_000 });
  await expect(radio).toHaveAttribute('aria-checked', 'true');
  if (provider === 'gemini') await saveProviderKey(page, 'gemini', KEYS.gemini, another);
  else await saveProviderKey(page, 'openai', KEYS.openai, another);
}

/**
 * The provider chosen in the page, with no MADISON_PROVIDER (ZERNIO-4956): an install signed in to Claude (.env's login, so step 2's
 * gate opens) where the person picks OpenAI or Gemini in step 2. New chats and jobs go to it after its check, and still after a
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

    test(`step 1, then ${label} chosen in step 2 runs new work after its check`, async () => {
      test.setTimeout(8 * 60_000);
      const since = new Date().toISOString();
      await signedIn(page, KEY);
      await expect(page.getByRole('heading', { name: 'Set up Madison' })).toBeVisible({ timeout: 60_000 });
      await stepOne(page);
      await chooseInPage(page, provider);
      // New work goes to it once its runtime passed its check (up to 300 s).
      await expect.poll(() => agentLog(since), { timeout: 330_000, intervals: [3_000] }).toContain(runsLine(setting));
      await expect(providerPanel(page)).not.toContainText('Madison keeps Claude');
      await shot(page, `${provider}-page-choice-step-2`, { only: 'desktop' });
      await finishSetup(page);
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

  test('the choice is kept, Claude keeps running, and step 2 says so', async () => {
    test.setTimeout(8 * 60_000);
    const since = new Date().toISOString();
    await signedIn(page, KEY);
    await expect(page.getByRole('heading', { name: 'Set up Madison' })).toBeVisible({ timeout: 60_000 });
    await stepOne(page);
    // Gemini does not start, so Claude runs on.
    await chooseInPage(page, 'gemini', true);
    await expect
      .poll(() => agentLog(since), { timeout: 330_000, intervals: [3_000] })
      .toContain('model choice: gemini did not start, claude runs');
    expect(agentLog(since)).not.toContain(runsLine('gemini'));
    // The page reads /health once per load, and /health may say Gemini runs while a retry of its check runs: the page is read
    // again until step 2 says that Claude stands in (SetupStory.tsx modelStepText). While Gemini starts, it does not say so.
    const panel = providerPanel(page);
    const step = storyStep(page, 2);
    await expect
      .poll(
        async () => {
          await page.reload();
          await expect(panel.getByRole('radio', { name: /^Gemini/ })).toHaveAttribute('aria-checked', 'true', { timeout: 60_000 });
          return (await step.textContent()) ?? '';
        },
        { timeout: 330_000, intervals: [5_000] },
      )
      .toMatch(/Until it runs, log in to Claude/);
    await shot(page, 'gemini-page-choice-failed', { only: 'desktop' });
  });

  test('a chat answers from Claude', async () => {
    seedSetupDone();
    await sendChat(page, 'Hello, Madison, after a choice that did not start.');
    await expect(chatRegion(page)).toContainText(ANSWERS.claude, { timeout: 120_000 });
  });
});
