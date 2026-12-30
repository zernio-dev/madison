import { expect, test, type Page } from '@playwright/test';

import { FAKE_SECRETS, fakeProviderError, fakeSecretsIn, leaksIn } from '../../packages/errors/src/leaks.ts';
import { fake, GOOGLE_CONNECTION, usual } from '../lib/fake';
import { adsRow, chooseAdAccount, finishSetup, step } from '../lib/flow';
import { seedChatEvents, seedMonitoring, seedOldErrors, seedOwnChecks } from '../lib/seed';
import { compose, freshMadison, ROOT, waitHealthy } from '../lib/stack';
import { shot, signInWith } from '../lib/ui';

/**
 * What a person reads when something fails. Each scene makes one error as a person meets it (the model provider refuses, a service is down,
 * Zernio refuses, a page does not exist, a stored error of an older Madison), saves the screen in the four looks (`shot`), and looks for
 * private or raw text on it: keys, tokens, emails, internal addresses, SQL, file paths, raw JSON (`leaksIn`, packages/errors). The refusals carry
 * made-up private values, one of each kind. A scene that fails does not stop the next one, so one run shows them all.
 */
const ALL = Object.values(FAKE_SECRETS).join(' | ');
const CUSTOMER = '1234567890';
const RULE = 'Example spend alert';
const RULE_ID = 'd'.repeat(24);

/** All that the page says: its text, and the titles and labels that a pointer or a screen reader gets. */
const saidBy = (page: Page) =>
  page.evaluate(() => {
    const own = new Set(['Account of']);
    const labels = [...document.querySelectorAll<HTMLElement>('[title],[aria-label]')].flatMap((element) => [
      element.getAttribute('title') ?? '',
      element.getAttribute('aria-label') ?? '',
    ]);
    return [document.body.innerText, ...labels.filter((label) => ![...own].some((start) => label.startsWith(start)))].join('\n');
  });

/**
 * The suite's own message to the fake model holds only base64. By right on the page: the person's own email, and the command of the login
 * card, which names the folder of the person's own clone, so that it works from any folder.
 */
async function expectNothingPrivate(page: Page, scene: string): Promise<void> {
  const said = (await saidBy(page)).replaceAll('example.person@example.test', '').replaceAll(`${ROOT}/scripts/setup --claude-login`, '');
  // A status code alone, and the page of a proxy, say nothing to a person.
  const bare = /\((?:4|5)\d\d\)|answered (?:4|5)\d\d|Bad Gateway|Error: undefined/.exec(said);
  const found = [...new Set([...leaksIn(said), ...fakeSecretsIn(said), ...(bare ? [`bare status: ${bare[0]}`] : [])])];
  console.log(`${scene}: ${found.length ? found.join('; ') : 'nothing private'}`);
  expect.soft(found, `${scene} shows private or raw text`).toEqual([]);
}

async function scene(page: Page, name: string, act: () => Promise<void>): Promise<void> {
  await test.step(name, async () => {
    try {
      await act();
      await shot(page, name);
      await expectNothingPrivate(page, name);
    } catch (error) {
      expect.soft(null, `${name} did not finish: ${error instanceof Error ? error.message : String(error)}`).toBe('finished');
      await shot(page, `${name}-unfinished`).catch(() => {});
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await fake.scenario({ down: false, refuseNextWrite: null }).catch(() => {});
    }
  });
}

const chat = (page: Page) => page.getByRole('region', { name: 'Chat with Madison' });

async function ask(page: Page, text: string): Promise<void> {
  await page.goto('/chat');
  await expect(chat(page)).toBeVisible({ timeout: 60_000 });
  await page.getByRole('textbox', { name: 'Message Madison' }).fill(text);
  await page.getByRole('button', { name: 'Send' }).click();
}

const refusal = (status: number, type: string) =>
  `Say hello. refuse:${Buffer.from(JSON.stringify({ status, body: JSON.parse(fakeProviderError(type)) as unknown })).toString('base64')}`;

test('every error is in plain words, and none shows private or raw text', async ({ browser }) => {
  test.setTimeout(25 * 60_000);
  // The cloud specs before this one can leave services stopped.
  waitHealthy();
  await freshMadison(usual());
  const page = await (await browser.newContext()).newPage();
  await signInWith(page);
  await expect(step(page, 2)).toBeVisible({ timeout: 60_000 });
  await chooseAdAccount(page, 'Google Ads', /Example Shop/);
  await expect(adsRow(page, 'Google Ads')).toContainText(CUSTOMER, { timeout: 60_000 });
  await finishSetup(page);
  await expect
    .poll(async () => (await fake.log()).some((line) => line.startsWith('201 POST /api/v1/ads/rules')), { timeout: 120_000 })
    .toBe(true);
  seedMonitoring();
  seedOwnChecks({ [RULE_ID]: 'cpc-blowout' });
  seedOldErrors({ sweep: `${FAKE_SECRETS.sql}\nparams: ${ALL}`, job: `internal_error: ${ALL}`, routine: ALL });
  await fake.scenario({
    userRules: [
      {
        id: RULE_ID,
        name: RULE,
        version: 'v1',
        status: 'active',
        lastCheckAt: '2026-12-16T09:00:00.000Z',
        trigger: { type: 'schedule', every: '1h' },
        subjects: { each: 'campaign', adAccounts: [{ accountId: GOOGLE_CONNECTION, adAccountId: CUSTOMER }] },
        conditions: { all: [{ metric: 'cpc', window: 'last_3d', op: '>', value: 3 }] },
        steps: [{ type: 'notify.send' }],
      },
    ],
  });

  for (const [name, status, type] of [
    ['chat-provider-refuses-the-request', 400, 'invalid_request_error'],
    ['chat-provider-refuses-the-key', 401, 'authentication_error'],
  ] as const) {
    await scene(page, name, async () => {
      await ask(page, refusal(status, type));
      // The turn is over: the composer sends again, and Madison said something after the question.
      await expect(chat(page).getByRole('button', { name: /^Stop/ })).toHaveCount(0, { timeout: 90_000 });
      await page.waitForTimeout(8_000);
    });
  }

  await scene(page, 'chat-old-errors', async () => {
    const session = await page.evaluate(async () => {
      const response = await fetch('/api/chat/sessions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Old errors' }),
      });
      return ((await response.json()) as { session: { id: string } }).session.id;
    });
    seedChatEvents(session, [
      ['user.message', { messageId: 'old-question', text: 'What did the campaigns spend?' }],
      [
        'assistant.message',
        {
          messageId: 'old-answer',
          content: [{ type: 'tool_use', id: 'old-tool', name: 'Read', input: { file_path: 'knowledge/goals.md' } }],
        },
      ],
      ['tool.result', { toolUseId: 'old-tool', isError: true, content: `${FAKE_SECRETS.stack} | ${ALL}` }],
      ['error', { code: 'internal', message: `API Error: 400 ${fakeProviderError()}` }],
      ['turn.completed', { status: 'error', result: `API Error: 400 ${fakeProviderError()}`, durationMs: 3000 }],
      ['session.committed', { sha: 'abc1234', files: ['CLAUDE.md'], pushed: false, error: `fatal: unable to access ${ALL}` }],
    ]);
    await page.goto(`/chat?conversation=${session}`);
    await expect(chat(page).getByText('What did the campaigns spend?').first()).toBeVisible({ timeout: 60_000 });
    // A failed step opens by itself, so a row can be open before the click: look again each time, and never wait long for one.
    const closed = chat(page).locator('button[data-state="closed"][aria-expanded="false"]');
    for (let tries = 0; tries < 10 && (await closed.count()) > 0; tries++)
      await closed
        .first()
        .click({ timeout: 2_000 })
        .catch(() => {});
    await expect(page.getByText('Example morning check').first()).toBeVisible();
  });

  await scene(page, 'chat-agent-is-down', async () => {
    await page.goto('/chat');
    await expect(chat(page)).toBeVisible({ timeout: 60_000 });
    compose('stop', 'agent');
    try {
      await page.getByRole('textbox', { name: 'Message Madison' }).fill('How did the ads do?');
      await page.getByRole('button', { name: 'Send' }).click();
      await page.waitForTimeout(10_000);
      await shot(page, 'chat-agent-is-down-while');
    } finally {
      waitHealthy();
    }
  });

  await scene(page, 'chat-history-fails', async () => {
    await page.route('**/api/chat/sessions/*?*', (route) => route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>502</h1>' }));
    const id = await page.evaluate(
      async () => ((await (await fetch('/api/chat/sessions?limit=1')).json()) as { items: { id: string }[] }).items[0]?.id,
    );
    await page.goto(`/chat?conversation=${id}`);
    await expect(chat(page).getByText('This conversation did not load')).toBeVisible({ timeout: 60_000 });
    await expect(chat(page).getByText('Madison does not answer right now.').first()).toBeVisible();
  });

  for (const tab of ['Changes', 'Runs'] as const) {
    await scene(page, `monitoring-old-errors-${tab.toLowerCase()}`, async () => {
      await page.goto('/');
      await page
        .getByRole('button', { name: tab, exact: true })
        .or(page.getByRole('tab', { name: tab, exact: true }))
        .first()
        .click();
      await page.waitForTimeout(3_000);
    });
  }

  await scene(page, 'monitoring-scheduler-is-down', async () => {
    await page.goto('/');
    await page.getByRole('tab', { name: 'Runs', exact: true }).click();
    const run = page.getByRole('button', { name: 'Run the hourly checks now' });
    await expect(run).toBeVisible({ timeout: 60_000 });
    compose('stop', 'scheduler');
    try {
      await run.click();
      await page.waitForTimeout(5_000);
      await shot(page, 'monitoring-scheduler-is-down-while');
    } finally {
      waitHealthy();
    }
  });

  await scene(page, 'monitoring-gateway-page', async () => {
    await page.route('**/api/feed*', (route) => route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>502 Bad Gateway</h1>' }));
    await page.goto('/');
    await expect(page.getByText('Madison does not answer right now. Try again in a minute.').first()).toBeVisible({ timeout: 60_000 });
  });

  await scene(page, 'monitoring-page-breaks', async () => {
    await page.route('**/api/feed*', (route) => route.fulfill({ json: { broken: true } }));
    await page.goto('/');
    await page.waitForTimeout(5_000);
  });

  await scene(page, 'rules-zernio-is-down', async () => {
    await fake.scenario({ down: true });
    await page.goto('/rules');
    await page.waitForTimeout(20_000);
    // Each part of the page asks Zernio; the person reads the reason once.
    await expect(page.getByText(/^Zernio did not answer/)).toHaveCount(1);
  });

  await scene(page, 'rules-zernio-refuses', async () => {
    await page.goto(`/rules?rule=${RULE_ID}`);
    const power = page.getByRole('switch', { name: `${RULE}: on` });
    await expect(power).toBeVisible({ timeout: 60_000 });
    await fake.scenario({ refuseNextWrite: { message: `Internal failure: ${ALL}`, code: 'internal_error' } });
    await power.click();
    await page.waitForTimeout(3_000);
  });

  await scene(page, 'settings-zernio-is-down', async () => {
    await fake.scenario({ down: true });
    await page.goto('/settings');
    await page.waitForTimeout(20_000);
  });

  await scene(page, 'not-found-no-such-page', async () => {
    await page.goto('/no-such-page');
    await expect(page.getByText('There is nothing at this address')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open Madison' })).toBeVisible();
  });

  await scene(page, 'database-is-down', async () => {
    compose('stop', 'postgres');
    try {
      await page.goto('/rules');
      // The page is one for a person, with the id of the line in the web app's log.
      await expect(page.getByText(/Something went wrong\. Try again in a minute\. \(Error ID: \w+\)/)).toBeVisible({ timeout: 60_000 });
      await shot(page, 'database-is-down-while');
      const id = /Error ID: (\w+)/.exec(await page.locator('body').innerText())?.[1];
      expect(compose('logs', '--no-log-prefix', 'web')).toContain(`error ${id} GET`);
    } finally {
      waitHealthy();
    }
    await page.getByRole('button', { name: 'Reload' }).click();
    await expect(page.getByRole('button', { name: 'New rule' })).toBeVisible({ timeout: 60_000 });
  });

  await scene(page, 'rules-logged-out', async () => {
    await page.goto(`/rules?rule=${RULE_ID}`);
    const power = page.getByRole('switch', { name: new RegExp(`^${RULE}: `) });
    await expect(power).toBeVisible({ timeout: 60_000 });
    await page.context().clearCookies();
    await power.click();
    await expect(page).toHaveURL(/\/\?error=/, { timeout: 30_000 });
    await page.waitForLoadState('networkidle');
  });
  await page.context().close();
});
