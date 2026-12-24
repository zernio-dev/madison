import { expect, test, type Locator, type Page } from '@playwright/test';

import { openAccountMenu } from '../lib/account-menu';
import { fake, GOOGLE_CONNECTION, META_CONNECTION, UNKNOWN_KEY, usual } from '../lib/fake';
import { CONTINUE, ACCOUNTS_PAGE, adsRow, chooseAdAccount, openPicker, readOnBrainMap, step, storyStep } from '../lib/flow';
import {
  BRAIN_CHAT,
  CHAT_TITLE,
  clearProblems,
  clearSeededChecks,
  CUSTOMER,
  META_CUSTOMER,
  seedChangeAndHistory,
  seedChat,
  seedChatEvents,
  seedChecks,
  seedManyProblems,
  seedMonitoring,
  seedOwnChecks,
  seedReport,
} from '../lib/seed';
import { freshMadison, sql } from '../lib/stack';
import { expectProfilePicture, shot, signInWith } from '../lib/ui';

/**
 * The screens of a new install, one after the other, for a person who looks at them before a release: login, the set-up page, Monitoring, the
 * empty chat, a chat with an answer, Brain (Map, Assets, Files), the Rules page and Settings. Each is saved in the four looks (`shot`), in the artifact
 * `screens`. `e2e/test-screens` runs only this file (`screens_only` of e2e.yml). The other specs check behaviour; this one only walks.
 */
test.describe.configure({ mode: 'serial' });

let page: Page;
test.beforeAll(async ({ browser }) => {
  await freshMadison(usual());
  page = await (await browser.newContext()).newPage();
});
test.afterAll(async () => {
  await page.context().close();
});

/**
 * Chooses a model provider in the panel of Settings and waits until the page shows it: the choice saved
 * (its note "Saved: …", for a screen reader), and `shown` visible.
 */
async function chooseProvider(provider: 'Claude' | 'OpenAI' | 'Gemini', shown: Locator) {
  const radio = page.getByRole('radio', { name: provider === 'Claude' ? /^Claude/ : provider });
  await radio.click();
  await expect(radio).toHaveAttribute('aria-checked', 'true', { timeout: 60_000 });
  await expect(page.getByRole('status').filter({ hasText: `Saved: ${provider}.` })).toBeVisible({ timeout: 60_000 });
  await expect(shown).toBeVisible({ timeout: 60_000 });
}

/** Opens the panel of the model provider in Settings. It is open by itself while a key or a login is missing. */
async function openModel() {
  const panel = page.getByRole('group', { name: 'Model provider' });
  await expect(async () => {
    if (!(await panel.isVisible())) await page.getByRole('button', { name: 'Change the model' }).click({ timeout: 2_000 });
    await expect(panel).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
}

test('sign-in', async () => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Log in to Madison' })).toBeVisible();
  await shot(page, 'sign-in');
  // A field that is wrong: its edge is black and twice as wide, with the words under it.
  await signInWith(page, UNKNOWN_KEY);
  await expect(page.locator('#sign-in-problem')).toContainText('This key was not accepted');
  await shot(page, 'sign-in-wrong-key');
});

test('set-up: the first view, the picker, the ad account chosen, and each step of the story', async () => {
  await signInWith(page);
  await expect(page.getByRole('heading', { name: 'Set up Madison' })).toBeVisible({ timeout: 60_000 });
  await expect(step(page, 2)).toBeVisible();
  // The rows have read their state (the Claude row says other words with the fake model): no screen of a page that still loads.
  await expect(page.getByRole('button', { name: /Choose ad account/ }).first()).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle');
  await shot(page, 'setup-start');
  const dialog = await openPicker(page, 'Google Ads');
  await shot(page, 'setup-picker');
  await dialog.getByRole('option', { name: /Example Shop/ }).click();
  await expect(dialog).toHaveCount(0, { timeout: 60_000 });
  await expect(adsRow(page, 'Google Ads')).toContainText('1234567890', { timeout: 60_000 });
  // Meta too: Monitoring and the Rules page then show both platforms, with the same kind of figures. (Other specs keep the one-platform path.)
  await chooseAdAccount(page, 'Meta Ads', /Example Meta Shop/);
  await expect(adsRow(page, 'Meta Ads')).toContainText('5550001', { timeout: 60_000 });
  const press = async (number: number, name: 'Continue' | 'Skip') => {
    const button = storyStep(page, number).getByRole('button', { name: name === 'Continue' ? CONTINUE : name, exact: true });
    await expect(button).toBeEnabled({ timeout: 60_000 });
    await button.click();
    await expect(storyStep(page, number + 1)).toBeVisible({ timeout: 60_000 });
  };
  await expect(storyStep(page, 1).getByRole('button', { name: 'Continue', exact: true })).toBeEnabled({ timeout: 60_000 });
  await shot(page, 'setup-connect-ready');
  // The rest of the story, one screen per step.
  await press(1, 'Continue');
  await expect(page.getByRole('radio', { name: 'Import' })).toBeVisible({ timeout: 60_000 });
  await shot(page, 'setup-brain');
  await press(2, 'Skip');
  await expect(page.getByRole('region', { name: 'Suggested for your account' }).or(page.getByText(/No suggestions right now/))).toBeVisible(
    { timeout: 60_000 },
  );
  await page.waitForLoadState('networkidle');
  await shot(page, 'setup-rules');
  await press(3, 'Continue');
  await expect(page.getByRole('button', { name: 'Open Madison' })).toBeEnabled({ timeout: 60_000 });
  await shot(page, 'setup-ready');
  await page.getByRole('button', { name: 'Open Madison' }).click();
  await expect(page.getByRole('heading', { name: 'Set up Madison' })).toHaveCount(0, { timeout: 30_000 });
  // Madison makes its rules in Zernio after the choice: the Rules page shows them only then.
  await expect
    .poll(async () => (await fake.log()).some((line) => line.startsWith('201 POST /api/v1/ads/rules')), { timeout: 120_000 })
    .toBe(true);
});

test('Monitoring of a new workspace, with no problem found so far', async () => {
  await page.goto('/');
  // The first check, which the end of the set-up started, may still run.
  await expect(
    page.getByRole('heading', {
      level: 1,
      name: /^(No open problems( so far)?|Madison has not checked your ads yet|Your first check did not finish)$/,
    }),
  ).toBeVisible({ timeout: 120_000 });
  await page.waitForLoadState('networkidle');
  await shot(page, 'monitoring-new');
});

test('Monitoring, the home of the app, with made-up problems and a report', async () => {
  seedMonitoring();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Set up Madison' })).toHaveCount(0);
  // The shell and the dashboard each have a <main>.
  await expect(page.getByRole('main').first()).toBeVisible();
  // The made-up problems and the report are read from the database; the profile picture is the one that the fake Zernio gives.
  await expect(page.getByText(/Click price on Example Brand Search/).first()).toBeVisible({ timeout: 60_000 });
  await expectProfilePicture(page);
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('button', { name: 'Retry' })).toHaveCount(0);
  await shot(page, 'monitoring');
  // Folded to icons, the sidebar shows the cat of the tab icon and the avatar; the theme is in the account menu.
  await page.getByRole('button', { name: 'Toggle sidebar' }).click();
  await page.getByRole('button', { name: /^Account of/ }).click();
  await expect(page.getByRole('menu').getByRole('group', { name: 'Theme' }).getByRole('menuitemradio')).toHaveCount(3);
  await page.keyboard.press('Escape');
  await shot(page, 'sidebar-folded', { only: 'desktop' });
  await page.getByRole('button', { name: 'Toggle sidebar' }).click();
  await expect(page.getByRole('radiogroup', { name: 'Theme' })).toHaveCount(0);
});

test('Monitoring, the pickers open and selected', async () => {
  // A picker that is set, and one that is open, must read in light and dark.
  const pickers = [
    // The Feed tab opens on its own window (Last 30 days).
    { trigger: /^Last \d+ days$/, choice: 'Today', name: 'date' },
  ];
  await page.getByRole('group', { name: 'Ad platform' }).getByRole('button', { name: 'Google Ads' }).click();
  // Choosing a platform reloads the feed.
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('button', { name: 'Retry' })).toHaveCount(0);
  await shot(page, 'monitoring-platform-selected');
  for (const { trigger, choice, name } of pickers) {
    await page.getByRole('button', { name: trigger }).first().click();
    await expect(page.getByRole('menu')).toBeVisible();
    await shot(page, `monitoring-${name}-open`);
    await page.getByRole('menu').getByText(choice, { exact: true }).click();
    await expect(page.getByRole('menu')).toHaveCount(0);
    // A choice reloads the feed.
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('button', { name: 'Retry' })).toHaveCount(0);
    await shot(page, `monitoring-${name}-selected`);
  }
});

const SEVERITY_BUTTON = /^List the (critical|warning|info) problems/;

/** The number in the headline, the ones of the severities beside it, and the total under the list of Signals. */
async function counts() {
  const headline = page.getByRole('heading', { level: 1, name: /^You have \d+ open problems?$/ });
  await expect(headline).toBeVisible({ timeout: 60_000 });
  const tiers = page.getByRole('button', { name: SEVERITY_BUTTON });
  await expect(tiers.first()).toBeVisible({ timeout: 60_000 });
  return {
    total: Number(/\d+/.exec(await headline.innerText())![0]),
    tiers: (await tiers.allInnerTexts()).map((text) => Number(/\d+/.exec(text)![0])),
  };
}
/** The list of Signals has this many problems: its rows, or past one page (25) the total under it. */
async function expectListed(total: number) {
  const rows = page.locator('tbody').getByRole('row');
  if (total > 25) await expect(page.getByText(new RegExp(`of ${total}$`))).toBeVisible({ timeout: 60_000 });
  else await expect(rows).toHaveCount(total, { timeout: 60_000 });
}
const openProblems = () => Number(sql("select count(*) from madison_findings where state = 'open'"));

test('Monitoring, the ring and the chart by check: the numbers of the page are the numbers of the list, past 100 problems', async () => {
  seedManyProblems();
  await page.goto('/');
  const { total, tiers } = await counts();
  expect(total).toBe(openProblems());
  expect(total).toBeGreaterThan(100);
  expect(tiers.reduce((sum, one) => sum + one, 0)).toBe(total);
  await page.waitForLoadState('networkidle');
  await shot(page, 'monitoring-many-problems');

  // With the keyboard alone: a severity, then a check.
  await page.getByRole('button', { name: /^List the critical problems/ }).focus();
  await page.keyboard.press('Enter');
  await shot(page, 'monitoring-critical-only');
  await page.getByRole('button', { name: 'Open in Signals' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('tab', { name: 'Signals' })).toHaveAttribute('aria-selected', 'true');
  await expectListed(tiers[0]);
  await page.getByRole('button', { name: 'Reset' }).click();
  await expectListed(total);
  const chart = page.locator('[data-section="Problems by check"]');
  await expect(chart.getByRole('button')).toHaveCount(5);
  await expect(chart.getByText(/^\d+ other checks$/)).toBeVisible();
  await shot(page, 'monitoring-signals-many-checks', { whole: true });
  const check = chart.getByRole('button').first();
  const ofCheck = Number(/(\d+)\s*$/.exec(await check.innerText())![1]);
  await check.focus();
  await page.keyboard.press('Enter');
  await expect(chart.getByRole('button')).toHaveCount(1, { timeout: 60_000 });
  await expectListed(ofCheck);
  await page.getByRole('button', { name: 'Reset' }).click();
  await expectListed(total);

  // A problem opens in a panel over the page, which is darker and blurred behind it.
  await page.locator('tbody').getByRole('row').first().click();
  const panel = page.getByRole('dialog', { name: 'Problem' });
  await expect(panel).toBeVisible();
  await shot(page, 'monitoring-problem-open');
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
});

test('Monitoring, the lists Changes, Keywords, Runs and History', async () => {
  seedChangeAndHistory();
  await page.goto('/');
  await page.getByRole('tab', { name: 'Changes' }).click();
  await expect(page.getByRole('row').filter({ hasText: 'marketing.team@example.com' })).toBeVisible({ timeout: 60_000 });
  await shot(page, 'monitoring-changes', { whole: true });
  // Two more runs, with the longest name and the longest states: they fit in their columns.
  await page.route('**/api/jobs?*', async (route) => {
    const response = await route.fetch();
    const { items, total } = await response.json();
    const more = ['invalid-result', 'not-accepted'].map((status, index) => ({
      ...items[0],
      id: `${index}`.repeat(24),
      kind: 'keyword-audit',
      reason: 'stale',
      candidates: 12,
      status,
      costUsd: 0.42,
    }));
    await route.fulfill({ response, json: { items: [...more, ...items], total: total + more.length } });
  });
  for (const name of ['Keywords', 'Runs']) {
    await page.getByRole('tab', { name }).click();
    await page.waitForLoadState('networkidle');
    if (name === 'Runs') await expect(page.getByText('Keyword audit').first()).toBeVisible();
    await shot(page, `monitoring-${name.toLowerCase()}`, { whole: true });
  }
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.getByRole('tab', { name: 'Signals' }).click();
  await page.getByRole('button', { name: 'More on this list' }).click();
  await page.getByRole('menuitem', { name: 'History' }).click();
  await expect(page.locator('tbody').getByRole('row').first()).toBeVisible({ timeout: 60_000 });
  await shot(page, 'monitoring-history', { whole: true });
});

/** The free pixels between the ring and the words in its middle, or under it to the severities: below 0, they touch. */
const freeInRing = () =>
  page.getByRole('region', { name: 'Overview' }).evaluate((overview) => {
    const parts = [...overview.querySelectorAll('.recharts-sector')].map((part) => part.getBoundingClientRect());
    const [left, right] = [Math.min(...parts.map((part) => part.left)), Math.max(...parts.map((part) => part.right))];
    const [top, bottom] = [Math.min(...parts.map((part) => part.top)), Math.max(...parts.map((part) => part.bottom))];
    // The hole of the ring is 93% of it (OpenProblems.tsx).
    const hole = ((right - left) / 2) * 0.93;
    const free = [...overview.querySelectorAll('[data-testid="ring-middle"] > span')].map((line) => {
      const text = line.getBoundingClientRect();
      const corners = [text.left, text.right].flatMap((x) => [text.top, text.bottom].map((y) => [x, y]));
      return hole - Math.max(...corners.map(([x, y]) => Math.hypot(x - (left + right) / 2, y - (top + bottom) / 2)));
    });
    const legend = [...overview.querySelectorAll('li button')].map((button) => button.getBoundingClientRect().top - bottom);
    return free.length === 3 && legend.length === 3 ? Math.min(...free, ...legend) : -1;
  });

test('Monitoring, the ring has room for three digits in each severity', async () => {
  await page.route('**/api/problems?*', async (route) => {
    const response = await route.fetch();
    const matching = ['critical', 'warn', 'info'].map((severity) => ({ checkKey: 'spend-pace', severity, state: 'open', count: 888 }));
    await route.fulfill({ response, json: { ...(await response.json()), matching } });
  });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'List the critical problems (888)' })).toBeVisible({ timeout: 60_000 });
  const before = page.viewportSize()!;
  for (const size of [before, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    // The ring is whole when its movement has ended.
    await expect.poll(freeInRing).toBeGreaterThan(2);
  }
  await page.setViewportSize(before);
  await shot(page, 'monitoring-three-digits');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('Monitoring, when one platform does not load: the choice stays, and the others are one click away', async () => {
  await page.route('**/api/feed?platform=meta*', (route) => route.fulfill({ status: 502, contentType: 'text/html', body: 'down' }));
  await page.goto('/');
  const platforms = page.getByRole('group', { name: 'Ad platform' });
  await platforms.getByRole('button', { name: 'Meta Ads' }).click();
  await expect(page.getByRole('main').getByRole('alert').first()).toBeVisible({ timeout: 60_000 });
  await expect(platforms).toBeVisible();
  await shot(page, 'monitoring-platform-fails');
  await platforms.getByRole('button', { name: 'All' }).click();
  await expect(page.getByRole('tab', { name: 'Feed' })).toBeVisible({ timeout: 60_000 });
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('Monitoring with one problem, and with none', async () => {
  clearProblems({ keep: 'cpc-blowout' });
  await page.goto('/');
  expect(await counts()).toEqual({ total: 1, tiers: [1] });
  await page.waitForLoadState('networkidle');
  await shot(page, 'monitoring-one-problem');
  await page.getByRole('tab', { name: 'Signals' }).click();
  const chart = page.locator('[data-section="Problems by check"]');
  await expect(chart.getByRole('button')).toHaveCount(1, { timeout: 60_000 });
  await shot(page, 'monitoring-signals-one-check', { whole: true });

  clearProblems();
  await page.goto('/');
  await expect(
    page.getByRole('heading', { level: 1, name: /^(No open problems( so far)?|Madison has not checked your ads yet)$/ }),
  ).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByRole('button', { name: SEVERITY_BUTTON })).toHaveCount(0);
  await page.waitForLoadState('networkidle');
  await shot(page, 'monitoring-no-problem');
  await page.getByRole('tab', { name: 'Signals' }).click();
  await expect(page.getByText(/^No open problems( so far\.)?$/).last()).toBeVisible({ timeout: 60_000 });
  await expect(chart).toHaveCount(0);
  await shot(page, 'monitoring-signals-none', { whole: true });
});

test('Monitoring, when the checks of one ad account did not run, and of both', async () => {
  const button = page.getByRole('button', { name: /checks? did not run/ });
  const platforms = page.getByRole('group', { name: 'Ad platform' });
  /** The button and Refresh beside it are whole on a narrow phone, where the words need the room of the logos, and at the first width with the logos. */
  const fitsOnNarrowPhone = async () => {
    const before = page.viewportSize()!;
    for (const width of [360, 390]) {
      await page.setViewportSize({ width, height: 780 });
      for (const one of [button, page.getByRole('button', { name: 'Refresh' })]) {
        const box = (await one.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
      }
    }
    await page.setViewportSize(before);
  };
  /** The name of the platform is whole in the header of the card, beside the list and on a phone. */
  const titleIsWhole = async (title: Locator) => {
    const before = page.viewportSize()!;
    for (const width of [before.width, 1280, 1024, 390, 360]) {
      await page.setViewportSize({ ...before, width });
      await expect(title).toBeVisible();
      const { shown, needed } = await title.evaluate((element) => ({ shown: element.clientWidth, needed: element.scrollWidth }));
      expect(needed, `the title at ${width} pixels`).toBeLessThanOrEqual(shown);
    }
    await page.setViewportSize(before);
    await title.scrollIntoViewIfNeeded();
  };
  try {
    seedChecks('ran', CUSTOMER);
    seedChecks('failed', META_CUSTOMER);
    await page.goto('/');
    await expect(button).toHaveAccessibleName(/^\d+ checks did not run on Meta Ads$/, { timeout: 60_000 });
    await fitsOnNarrowPhone();
    await page.waitForLoadState('networkidle');
    await shot(page, 'monitoring-checks-of-one-failed');
    await button.click();
    await expect(platforms.getByRole('button', { name: 'Meta Ads' })).toHaveAttribute('aria-pressed', 'true');
    const one = page.getByRole('heading', { name: 'Checks of Meta Ads' });
    await expect(one).toBeInViewport({ timeout: 60_000 });
    await expect(one).toHaveText('Meta Ads');
    await shot(page, 'monitoring-checks-of-one-opened');
    await titleIsWhole(one);

    clearSeededChecks();
    seedChecks('failed', CUSTOMER);
    seedChecks('failed', META_CUSTOMER);
    await page.goto('/');
    await expect(button).toHaveAccessibleName(/^\d+ checks did not run on Google Ads and Meta Ads$/, { timeout: 60_000 });
    await fitsOnNarrowPhone();
    await page.waitForLoadState('networkidle');
    await shot(page, 'monitoring-checks-of-both-failed');
    await button.click();
    const both = page.getByRole('heading', { name: 'Checks of Google Ads' });
    await expect(both).toBeInViewport({ timeout: 60_000 });
    await expect(both).toHaveText('Google Ads');
    await shot(page, 'monitoring-checks-of-both-opened');
    await titleIsWhole(both);
  } finally {
    clearSeededChecks();
  }
});

test('the empty chat', async () => {
  await page.goto('/chat');
  await expect(page.getByRole('region', { name: 'Chat with Madison' })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByLabel('Message Madison')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('button', { name: 'Retry' })).toHaveCount(0);
  await shot(page, 'chat-empty');
});

/** A chat session made by the app, so that madison-agentd knows it and the stream stays live; its stored events are made up. */
const newSession = (title: string) =>
  page.evaluate(async (title) => {
    const response = await fetch('/api/chat/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title }),
    });
    if (!response.ok) throw new Error(`creating the chat failed: ${response.status}`);
    return ((await response.json()) as { session: { id: string } }).session.id;
  }, title);

test('a chat with a question and an answer with a table', async () => {
  const session = await newSession(CHAT_TITLE);
  seedChat(session);
  await page.goto(`/chat?conversation=${session}`);
  await expect(page.getByRole('region', { name: 'Chat with Madison' }).getByText(CHAT_TITLE).first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/Cost per conversion/).first()).toBeVisible();
  // No networkidle: the open stream of a live chat never lets the network go idle.
  await expect(page.getByRole('button', { name: 'Retry' })).toHaveCount(0);
  // Longer than the notice waits to show: the stream must be live.
  await page.waitForTimeout(5000);
  await expect(page.getByText(/Reconnecting to Madison/)).toHaveCount(0);
  await shot(page, 'chat-answer');
  // The question before a delete. The keyboard does not start on its button.
  // The menu of a row shows while the mouse is on the row.
  const conversations = page.getByRole('complementary', { name: 'Conversations' });
  await conversations.getByRole('button', { name: CHAT_TITLE, exact: true }).hover();
  await conversations.getByRole('button', { name: `More for ${CHAT_TITLE}` }).click();
  await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeVisible();
  await shot(page, 'chat-delete-menu', { only: 'desktop' });
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  const question = page.getByRole('dialog');
  await expect(question.getByRole('button', { name: 'Delete' })).toBeVisible();
  await expect(question).toBeFocused();
  await shot(page, 'chat-delete-question');
  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(question).toHaveCount(0);
});

test('a report, with its menu open', async () => {
  const report = seedReport(await newSession('Click price'));
  await page.goto(`/reports/${report}`);
  await expect(page.getByText('Click price of the last 7 days').first()).toBeVisible({ timeout: 60_000 });
  const entry = page.getByRole('menuitem', { name: 'Download PDF' });
  // A click before the page's own code runs is lost: click again until the menu is there.
  await expect(async () => {
    if (!(await entry.isVisible())) await page.getByRole('button', { name: 'More actions' }).click({ timeout: 2_000 });
    await expect(entry).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
  await shot(page, 'report-menu', { only: 'desktop' });
  await page.keyboard.press('Escape');
});

test('the working mark: a conversation that loads, and a message on its way', async () => {
  const session = await newSession('Working mark');
  // The history is held: the thread shows the big mark while it loads.
  await page.route(`**/api/chat/sessions/${session}?*`, () => {});
  await page.goto(`/chat?conversation=${session}`);
  await expect(page.getByRole('status', { name: 'Loading the conversation' })).toBeVisible({ timeout: 60_000 });
  await shot(page, 'chat-loading-mark');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.goto(`/chat?conversation=${session}`);
  await expect(page.getByLabel('Message Madison')).toBeVisible({ timeout: 60_000 });
  // The message is held: the small mark shows beside the activity until it is sent.
  await page.route(`**/api/chat/sessions/${session}/messages`, () => {});
  await page.getByLabel('Message Madison').fill('How are my ads?');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('region', { name: 'Chat with Madison' }).getByRole('status').first()).toBeVisible({ timeout: 30_000 });
  await shot(page, 'chat-working-mark');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.goto('/');
});

test('the state of a chat, in the thread and in the list: it works, also in the background, it waits for the person, it stopped, it failed', async () => {
  const asked = (text: string): [string, Record<string, unknown>] => ['user.message', { messageId: 'f'.repeat(24), text }];
  const status = (name: string): [string, Record<string, unknown>] => ['session.status', { status: name }];
  const says = (text: string, tool?: { name: string; input: object }): [string, Record<string, unknown>] => [
    'assistant.message',
    { messageId: 'a1', content: [{ type: 'text', text }, ...(tool ? [{ type: 'tool_use', id: 't1', ...tool }] : [])] },
  ];
  const ended = (how: string): [string, Record<string, unknown>][] => [
    ['turn.completed', { status: how, durationMs: 9000 }],
    status('idle'),
  ];
  const subagents = {
    tasks: [
      { taskId: 'w1', description: 'Read the search terms of last week', status: 'running', background: true },
      { taskId: 'w2', description: 'Read the landing pages', status: 'completed', background: true },
    ],
    replyDone: true,
  };
  const question = {
    requestId: 'e'.repeat(24),
    kind: 'question',
    toolUseId: 't1',
    questions: [
      {
        question: 'Which campaigns do you want to compare?',
        header: 'Campaigns',
        multiSelect: false,
        options: [
          { label: 'All of them', description: 'Every campaign that spent last week' },
          { label: 'Search only', description: 'Only the search campaigns' },
        ],
      },
    ],
  };
  const reads = { name: 'mcp__zernio__call_tool', input: { name: 'ad_campaigns_list_ad_campaigns', arguments: {} } };
  const chats = [
    [
      'Compare my campaigns',
      'running',
      [status('running'), says('I look at your campaigns first.', reads)],
      /^Working.*Reading your campaigns$/,
    ],
    [
      'Check the search terms',
      'running',
      [status('running'), says('Two helpers read the rest. I tell you what they find.'), ['session.subagents', subagents]],
      /^Working.*Finishing work in the background$/,
    ],
    ['Which campaigns are best?', 'waiting', [status('running'), ['request.opened', question], status('waiting')], /^Waiting for you$/],
    ['Write a report', 'idle', [status('running'), says('I start with the spend.'), ...ended('interrupted')], /^Stopped$/],
    [
      'Pause the weak ads',
      'idle',
      [
        status('running'),
        ['error', { code: 'notice', message: 'Madison restarted during this turn, so it stopped. Send your message again.' }],
        ...ended('error'),
      ],
      /^Failed/,
    ],
  ] as [string, string, [string, Record<string, unknown>][], RegExp][];
  const made: string[] = [];
  for (const [title, now, events] of chats) {
    const session = await newSession(title);
    seedChatEvents(session, [asked(title), ...events]);
    sql(`update madison_chat_sessions set status = '${now}' where id = '${session}'`);
    made.push(session);
  }
  for (const [index, [title, , , words]] of chats.entries()) {
    await page.goto(`/chat?conversation=${made[index]}`);
    const thread = page.getByRole('region', { name: 'Chat with Madison' });
    await expect(thread.getByText(title).first()).toBeVisible({ timeout: 60_000 });
    await expect(thread.locator('[role=status], [role=alert], p').filter({ hasText: words }).first()).toBeVisible();
    const row = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: title, exact: true }) });
    await expect(row.getByTitle(['Working', 'Working', 'Waiting for you', 'Stopped', 'Failed'][index], { exact: true })).toBeVisible();
    await shot(page, `chat-state-${['works', 'background', 'waits', 'stopped', 'failed'][index]}`);
    if (index > 0) continue;
    // After a reload the time goes on from the start of the turn, minutes ago.
    const seconds = async () => {
      const [minutes, rest] = (await thread.getByText(/^\d+:\d\d$/).innerText()).split(':').map(Number);
      return minutes! * 60 + rest!;
    };
    const before = await seconds();
    expect(before).toBeGreaterThanOrEqual(120);
    await page.reload();
    await expect(thread.getByText(/^\d+:\d\d$/)).toBeVisible({ timeout: 60_000 });
    const after = await seconds();
    expect(after).toBeGreaterThanOrEqual(before);
    expect(after).toBeLessThan(before + 90);
    await shot(page, 'chat-state-works-reloaded');
  }
  // At rest again: the walk goes on with no chat that works.
  sql(`update madison_chat_sessions set status = 'idle' where id in (${made.map((session) => `'${session}'`).join(', ')})`);
  await page.goto('/');
});

test('text typed before the chat page is ready stays in the message box, and Send sends it: a new chat and an open one', async () => {
  const session = await newSession('Typed early');
  const box = page.getByRole('textbox', { name: 'Message Madison' });
  for (const { path, text, post } of [
    { path: '/chat', text: 'Typed early in a new chat', post: '**/api/chat/sessions' },
    { path: `/chat?conversation=${session}`, text: 'Typed early in an open chat', post: `**/api/chat/sessions/${session}/messages` },
  ]) {
    // The page's scripts are held: the box is on screen as the server sent it, and no code looks after it yet.
    let ready = () => {};
    const held = new Promise<void>((resolve) => (ready = resolve));
    await page.route('**/*.js*', async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(path, { waitUntil: 'commit' });
    await box.click({ timeout: 60_000 });
    await page.keyboard.type(text);
    await expect(box).toHaveText(text);
    await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled();
    ready();
    // Send turns on only when the page's code has the text.
    await expect(page.getByRole('button', { name: 'Send' })).toBeEnabled({ timeout: 60_000 });
    await expect(box).toHaveText(text);
    // The request is held too: this spec looks at the page, and no model answers.
    await page.route(post, (route) => (route.request().method() === 'POST' ? undefined : route.fallback()));
    const sent = page.waitForRequest((request) => request.method() === 'POST' && /\/api\/chat\/sessions(\/|$)/.test(request.url()));
    await page.getByRole('button', { name: 'Send' }).click();
    await sent;
    await expect(page.getByRole('region', { name: 'Chat with Madison' }).getByText(text).first()).toBeVisible();
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  }
  await page.goto('/');
});

test('a routine that posts into a chat on another provider: the dialog says it, and offers a new chat each run', async () => {
  const session = await newSession('Weekly CPA report');
  const routine = await page.evaluate(async () => {
    const response = await fetch('/api/chat/routines', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Weekly CPA report', prompt: 'Report the CPA of last week', thread: 'same' }),
    });
    if (!response.ok) throw new Error(`creating the routine failed: ${response.status}`);
    return ((await response.json()) as { routine: { id: string } }).routine.id;
  });
  // A run of a `same` routine keeps its chat; this one has run once.
  sql(`update madison_chat_routines set thread_session_id = '${session}' where id = '${routine}'`);
  // The walk runs on Claude only, so the agent's answer is changed in the browser: the chat on Claude, new chats on OpenAI.
  await page.route(`**/api/chat/sessions/${session}/runtime`, (route) => route.fulfill({ json: { runtime: 'claude', newChats: 'codex' } }));
  await page.goto('/chat');
  const routines = page.getByRole('region', { name: 'Routines' });
  await routines.getByText('Weekly CPA report').hover();
  await routines.getByRole('button', { name: 'More for Weekly CPA report' }).click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  await expect(page.getByText('This chat runs on Claude. New chats run on OpenAI.')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'A new chat each run' })).toBeVisible();
  await shot(page, 'routine-other-provider');
  await page.keyboard.press('Escape');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('the lists beside the chat open in a side panel: the calendar, the deleted chats and the deleted routines', async () => {
  await page.goto('/chat');
  for (const [name, shown] of [
    ['Routine calendar', 'routine-calendar'],
    ['Deleted conversations', 'deleted-chats'],
    ['Deleted routines', 'deleted-routines'],
  ] as const) {
    await page.getByRole('button', { name, exact: true }).click();
    const panel = page.getByRole('dialog', { name });
    await expect(panel).toBeVisible({ timeout: 60_000 });
    await expect(panel.getByText('Loading…')).toHaveCount(0, { timeout: 60_000 });
    await shot(page, shown);
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
  }
});

test('a follow-up into a chat on another provider: the dialog says it, and offers a new chat', async () => {
  const session = await newSession('Bid change check');
  // The walk runs on Claude only, so the agent's answer is changed in the browser: the chat on Claude, new chats on OpenAI.
  await page.route(`**/api/chat/sessions/${session}/runtime`, (route) => route.fulfill({ json: { runtime: 'claude', newChats: 'codex' } }));
  await page.goto(`/chat?conversation=${session}`);
  await page.getByRole('button', { name: 'Follow up' }).click();
  const dialog = page.getByRole('dialog', { name: 'Follow up' });
  await expect(dialog.getByText('This chat runs on Claude. New chats run on OpenAI.')).toBeVisible({ timeout: 60_000 });
  await expect(dialog.getByRole('button', { name: 'Start a new chat' })).toBeVisible();
  await shot(page, 'follow-up-other-provider');
  await dialog.getByRole('button', { name: 'Start a new chat' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Message Madison' })).toBeVisible();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

for (const tab of ['Map', 'Assets', 'Files']) {
  test(`Brain > ${tab}`, async () => {
    await page.goto('/brain');
    await page.getByRole('tab', { name: tab }).click();
    await expect(page.getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true');
    if (tab === 'Files') await expect(page.getByRole('navigation', { name: 'Company folder' })).toBeVisible({ timeout: 60_000 });
    await page.waitForLoadState('networkidle');
    // A failed read of Brain shows a Retry button: that is no screen to save.
    await expect(page.getByRole('button', { name: 'Retry' })).toHaveCount(0);
    await shot(page, `brain-${tab.toLowerCase()}`);
  });
}

test("Brain > Map: the text of one of Madison's own files", async () => {
  await page.goto('/brain');
  const sheet = await readOnBrainMap(page, 'Google Ads headlines');
  await expect(sheet.getByRole('article', { name: '.claude/skills/google-ads-headlines/SKILL.md' })).toContainText('headline', {
    ignoreCase: true,
  });
  await shot(page, 'brain-text');
  await page.keyboard.press('Escape');
});

test('Brain > Build my brain, and a finished run in the chat', async () => {
  // The company folder of a new install is the example: the Brain page offers the company-brain skill.
  await page.goto('/brain');
  const build = page.getByRole('button', { name: 'Build my brain' });
  await expect(build).toBeVisible({ timeout: 60_000 });
  await shot(page, 'brain-build-button');
  await build.click();
  // The composer is not an input: its text is the draft.
  await expect(page.getByRole('textbox', { name: 'Message Madison' })).toContainText('/company-brain', { timeout: 60_000 });
  await shot(page, 'brain-build-chat');

  const session = await newSession(BRAIN_CHAT.question);
  seedChat(session, BRAIN_CHAT);
  await page.goto(`/chat?conversation=${session}`);
  await expect(page.getByText(/Open questions that matter most/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'Retry' })).toHaveCount(0);
  await page.waitForTimeout(5000);
  await expect(page.getByText(/Reconnecting to Madison/)).toHaveCount(0);
  await shot(page, 'chat-company-brain');
});

/** Two rules that people made in Zernio, on the Google ad account of this walk. */
const RULES = [
  ['a'.repeat(24), '1 - (Google) Cost per click', '2026-12-16T09:00:00.000Z'],
  ['b'.repeat(24), '2 - (Google) Spend pace', null],
].map(([id, name, lastCheckAt]) => ({
  id,
  name,
  version: 'v1',
  status: 'active',
  lastCheckAt,
  trigger: { type: 'schedule', every: '1h' },
  subjects: { each: 'campaign', adAccounts: [{ accountId: GOOGLE_CONNECTION, adAccountId: '1234567890' }] },
  conditions: { all: [{ metric: id.startsWith('a') ? 'cpc' : 'spend', window: 'last_3d', op: '>', value: id.startsWith('a') ? 2 : 100 }] },
  alert: { confirmChecks: 2 },
  steps: [{ type: 'notify.send' }],
}));

/** Checks of Madison on the two ad accounts, as Zernio lists them. The database marks their ids as Madison's own (`seedOwnChecks`). */
const OWN_CHECKS: Array<
  [letter: string, name: string, check: string, metric: string, op: string, value: number, platform: 'google' | 'meta']
> = [
  ['c', '1 - (Google) No impressions for 3 hours or all of yesterday', 'zero-delivery', 'impressions', '<', 1, 'google'],
  ['d', '5 - (Google) Cost per click spiked in the last hour', 'cpc-blowout', 'cpc', '>', 3, 'google'],
  ['e', '6 - (Google) Cost per click up yesterday', 'cpc-drift', 'cpc', '>', 2, 'google'],
  ['f', '8 - (Google) Clicks but no conversions', 'conversion-health', 'conversions', '<', 1, 'google'],
  ['g', '6 - (Meta) Cost per click up yesterday', 'cpc-drift', 'cpc', '>', 1, 'meta'],
  ['h', '9 - (Meta) Ads shown too often to the same people', 'frequency', 'frequency', '>', 3, 'meta'],
];
const MADISON_CHECKS = OWN_CHECKS.map(([letter, name, , metric, op, value, platform]) => ({
  id: letter.repeat(24),
  name,
  version: 'v1',
  status: 'active',
  lastCheckAt: '2026-12-16T09:00:00.000Z',
  trigger: { type: 'schedule', every: '1h' },
  subjects: {
    each: 'campaign',
    adAccounts: [
      platform === 'google'
        ? { accountId: GOOGLE_CONNECTION, adAccountId: '1234567890' }
        : { accountId: META_CONNECTION, adAccountId: META_CUSTOMER },
    ],
  },
  conditions: { all: [{ metric, window: 'last_3d', op, value }] },
  alert: { confirmChecks: 2 },
  steps: [{ type: 'notify.send' }],
}));
const checksOf = (platform: 'google' | 'meta') =>
  Object.fromEntries(OWN_CHECKS.filter((one) => one[6] === platform).map(([letter, , check]) => [letter.repeat(24), check]));

test('the Rules page', async () => {
  seedOwnChecks(checksOf('google'));
  seedOwnChecks(checksOf('meta'), META_CUSTOMER);
  await fake.scenario({ userRules: [...RULES, ...MADISON_CHECKS] });
  await page.goto('/rules');
  // The list has one row per rule and no diagram: a rule is opened to see its flow.
  const rows = page.locator('main ul > li > button');
  await expect(rows).toHaveCount(2, { timeout: 60_000 });
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('button', { name: 'Retry' })).toHaveCount(0);
  await expect(page.getByLabel(/: diagram$/)).toHaveCount(0);
  // A rule is made here: no link sends the person to Zernio's builder while New rule is there.
  await expect(page.getByRole('button', { name: 'New rule' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Create (a rule|in Zernio)/ })).toHaveCount(0);
  await shot(page, 'rules');
  // The rules come first; the suggestions wait under one line below them, and open on a click.
  const suggestions = page.getByRole('region', { name: 'Suggested for your account' });
  if (await suggestions.count()) {
    await suggestions.getByRole('button', { name: /^\d+ suggestions?$/ }).click();
    await expect(suggestions.getByRole('button', { name: 'Accept all' })).toBeVisible();
    await shot(page, 'rules-suggestions-open');
  }
  await rows.first().click();
  await expect(page).toHaveURL(/\/rules\?rule=a{24}$/);
  await expect(page.getByLabel(/: diagram$/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('link', { name: /Edit in Zernio/ })).toHaveAttribute('href', /\/dashboard\/automations\/a{24}$/);
  await page.waitForLoadState('networkidle');
  await shot(page, 'rules-open');
  // Madison's follow switch: switched off, Madison ignores the rule's alerts. Only Madison's database changes, not the rule in Zernio.
  const follows = page.getByRole('switch', { name: 'Madison follows this rule' });
  await expect(follows).toHaveAttribute('aria-checked', 'true');
  await follows.click();
  await expect(follows).toHaveAttribute('aria-checked', 'false', { timeout: 60_000 });
  await page.waitForLoadState('networkidle');
  await shot(page, 'rules-open-not-followed');
  // A reload keeps the rule open, and Back shows the list again, with the rule marked.
  await page.reload();
  await expect(page.getByLabel(/: diagram$/)).toBeVisible({ timeout: 60_000 });
  await expect(follows).toHaveAttribute('aria-checked', 'false');
  await page.getByRole('button', { name: 'Rules', exact: true }).click();
  await expect(rows).toHaveCount(2);
  await expect(rows.first().getByText('Not followed')).toBeVisible();
  await page.waitForLoadState('networkidle');
  // The shot starts at the rows.
  await rows.first().scrollIntoViewIfNeeded();
  await shot(page, 'rules-not-followed');
  // Madison's own checks: the fake lists them, and the database marks them as Madison's. The rules that Madison made itself when the
  // ad accounts were chosen are among them too: Zernio's v2 list (and the fake's) also shows the rules made with v1.
  const checks = page.getByRole('tab', { name: /Madison.s checks/ });
  await expect(checks).toBeVisible({ timeout: 60_000 });
  await checks.click();
  await expect.poll(() => rows.count(), { timeout: 60_000 }).toBeGreaterThanOrEqual(MADISON_CHECKS.length);
  await page.waitForLoadState('networkidle');
  await shot(page, 'rules-checks');
  await rows.first().click();
  await expect(page.getByRole('link', { name: /Edit in Zernio/ }).first()).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle');
  await shot(page, 'rules-checks-open');
});

test('the Rules page, with changes that wait for approval', async () => {
  await page.route('**/api/rules', async (route) => {
    const response = await route.fetch();
    const rules = await response.json();
    await route.fulfill({ response, json: { ...rules, items: rules.items.map((rule: object) => ({ ...rule, approval: 'ask' })) } });
  });
  const held = {
    id: 'waits-1',
    ruleId: RULES[0]!.id,
    ruleName: 'Raise the budget of the best campaigns',
    customerId: '1234567890',
    platform: 'google',
    approvers: ['owner@example.com'],
    canDecide: true,
    emailed: true,
    expiresAt: '2026-12-31T09:00:00.000Z',
    version: 'seen-1',
    changes: [{ id: 'change-1', name: 'Example Brand Search', type: 'ads.set_budget', from: 50, to: 60, money: true, others: [] }],
  };
  await page.route('**/api/rules/approvals', (route) =>
    route.fulfill({
      json: {
        items: [held, { ...held, id: 'waits-2', ruleName: 'Lower the budget of tired ads', canDecide: false, emailed: false }],
        unread: [],
        complete: true,
      },
    }),
  );
  await page.goto('/rules');
  await expect(page.getByRole('region', { name: 'Waiting for approval' })).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle');
  await shot(page, 'rules-waiting-for-approval');
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await shot(page, 'rules-approve-question');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('Ad accounts', async () => {
  await page.goto(ACCOUNTS_PAGE);
  await expect(adsRow(page, 'Google Ads').getByText('Last check')).toBeVisible({ timeout: 60_000 });
  await shot(page, 'ad-accounts');
});

test('Settings', async () => {
  // Settings is the first row of the account menu, not an area of the nav. On a phone the menu is in the nav sheet, which closes on the tap.
  await expect(page.getByRole('link', { name: 'Ad accounts' }).first()).toBeVisible();
  await expect(page.getByRole('link', { name: 'Settings', exact: true })).toHaveCount(0);
  for (const only of ['desktop', 'mobile'] as const) {
    if (only === 'mobile') {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(ACCOUNTS_PAGE);
      // A click before the page's own code runs is lost: click again until the sheet is there.
      await expect(async () => {
        const sheet = page.getByRole('dialog');
        if (!(await sheet.isVisible())) await page.getByRole('button', { name: 'Toggle sidebar' }).click({ timeout: 2_000 });
        await expect(sheet).toBeVisible({ timeout: 1_000 });
      }).toPass({ timeout: 20_000 });
    }
    const { menu } = await openAccountMenu(page);
    await expect(menu.getByRole('menuitem').first()).toHaveText('Settings');
    await shot(page, 'account-menu', { only });
    await menu.getByRole('menuitem', { name: 'Settings' }).click();
    await page.waitForURL((url) => url.pathname === '/settings');
    await expect(menu).toHaveCount(0);
    // The nav sheet of a phone.
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/settings');
  await expect(page.getByText('Logged in').first()).toBeVisible({ timeout: 60_000 });
  // No wait for an idle network here: Settings keeps asking for the state of Claude and Zernio, so it is never idle.
  await shot(page, 'settings');
  // The panel of another provider: OpenAI (key, endpoint, the ChatGPT sign-in) and Gemini (key). Then Claude again, for what follows.
  await openModel();
  await chooseProvider('OpenAI', page.locator('#provider-key-openai'));
  await shot(page, 'settings-openai');
  await page.getByRole('button', { name: 'Use your ChatGPT subscription' }).click();
  await expect(page.getByRole('button', { name: 'Log in with ChatGPT' })).toBeVisible();
  await shot(page, 'settings-openai-subscription');
  // Other ways: the command wraps inside its box on a phone. An agent on Claude may give no command, so the page gets a real one.
  await page.route('**/api/setup/model', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const answer = (await response.json()) as { model: { codexSignIn: string | null } };
    answer.model.codexSignIn ??= 'docker compose exec agent env CODEX_HOME=/data/codex/home codex login --device-auth';
    await route.fulfill({ response, json: answer });
  });
  await page.reload();
  await openModel();
  await page.getByRole('button', { name: 'Use your ChatGPT subscription' }).click();
  await page.locator('summary', { hasText: 'Other ways' }).click();
  await expect(page.getByText(/codex login --device-auth/)).toBeVisible({ timeout: 60_000 });
  await shot(page, 'settings-openai-other-ways', { only: 'mobile' });
  await page.unroute('**/api/setup/model');
  await page.reload();
  await openModel();
  await chooseProvider('Gemini', page.locator('#provider-key-gemini'));
  await shot(page, 'settings-gemini');
  await chooseProvider('Claude', page.locator('#model-id'));
  // An install without the MCP proxy: the agent says that the page cannot start OpenAI or Gemini (canSwitch false), so both are
  // off, with its reason. The stack of the test has the proxy, so the answer of the agent is changed in the browser only.
  const noSwitch = 'OpenAI and Gemini need AGENT_MCP_PROXY=on and AGENT_USER in .env (docs/user/agent-user.md).';
  await page.route('**/api/setup/model', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const answer = (await response.json()) as { model: { agent: Record<string, unknown> | null } };
    if (answer.model.agent) answer.model.agent = { ...answer.model.agent, canSwitch: false, switchNeeds: noSwitch };
    await route.fulfill({ response, json: answer });
  });
  await page.reload();
  await openModel();
  await expect(page.locator('#provider-switch-needs')).toHaveText(noSwitch, { timeout: 60_000 });
  await expect(page.getByRole('radio', { name: 'OpenAI' })).toBeDisabled();
  await shot(page, 'settings-no-switch');
  await page.unroute('**/api/setup/model');
});

test('staged ad changes in the demo chat: the list, a change, a new campaign, a failed change, and a batch confirm', async () => {
  // The demo decides with a fake in the browser: nothing here reaches Zernio or an ad network.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/chat?demo=1');
  const staged = page.getByRole('complementary', { name: 'Changes', exact: true });
  await expect(staged.getByRole('region', { name: 'Google Ads', exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(staged.getByRole('region', { name: 'Meta Ads', exact: true })).toBeVisible();
  await shot(page, 'staged-list', { only: 'desktop' });

  await staged.getByRole('button', { name: 'Update campaign', exact: true }).first().click();
  await staged.getByText('€60.00 a day').first().scrollIntoViewIfNeeded();
  await shot(page, 'staged-change-open', { only: 'desktop' });

  await staged.getByRole('button', { name: 'Create campaign', exact: true }).click();
  const card = staged.getByRole('region', { name: 'New campaign Search - Quotes' });
  await card.scrollIntoViewIfNeeded();
  await expect(card.getByText('Not set in this change')).toHaveCount(0);
  await shot(page, 'staged-create', { only: 'desktop' });

  const failed = staged.getByText('Meta refused the budget: an ad set with a cost cap needs at least $5.00 a day.');
  await failed.scrollIntoViewIfNeeded();
  await shot(page, 'staged-failed', { only: 'desktop' });

  await staged.getByRole('button', { name: /^Confirm \d+ changes$/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('list', { name: 'Changes in this batch' })).toBeVisible();
  await shot(page, 'staged-confirm-dialog', { only: 'desktop' });
  await dialog.getByRole('button', { name: /^Confirm \d+ changes$/ }).click();
  // One change of the demo is refused by its fake; the rest go through, one by one. The batch has ended when the button
  // no longer counts its progress.
  await expect(staged.getByRole('button', { name: /^Confirming/ })).toBeVisible();
  await expect(staged.getByRole('button', { name: /^Confirming/ })).toHaveCount(0, { timeout: 60_000 });
  const refused = staged.getByText('Problem', { exact: true });
  await expect(refused).toHaveCount(1);
  await refused.scrollIntoViewIfNeeded();
  await shot(page, 'staged-batch-result', { only: 'desktop' });

  // At phone width the panel is a drawer, opened from the bar over the composer.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/chat?demo=1');
  await page.getByRole('region', { name: 'Waiting for approval' }).getByRole('button', { name: 'Review' }).click();
  const drawer = page.getByRole('dialog');
  await expect(drawer.getByRole('region', { name: 'Google Ads', exact: true })).toBeVisible({ timeout: 60_000 });
  await shot(page, 'staged-phone-list', { only: 'mobile' });
  await drawer.getByRole('button', { name: 'Update campaign', exact: true }).first().click();
  await drawer.getByText('€60.00 a day').first().scrollIntoViewIfNeeded();
  await shot(page, 'staged-phone-change', { only: 'mobile' });
  await drawer.getByRole('button', { name: 'Create campaign', exact: true }).click();
  await drawer.getByRole('region', { name: 'New campaign Search - Quotes' }).scrollIntoViewIfNeeded();
  await shot(page, 'staged-phone-create', { only: 'mobile' });
  await drawer.getByRole('button', { name: /^Confirm \d+ changes$/ }).click();
  await expect(page.getByRole('list', { name: 'Changes in this batch' })).toBeVisible();
  await shot(page, 'staged-phone-confirm-dialog', { only: 'mobile' });
  await page.keyboard.press('Escape');
});

test('the navigation folds beside the changes of a chat, one time, and opens again without them', async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // The walk of Monitoring used the toggle.
  await page.context().clearCookies({ name: 'sidebar_state' });
  const [changed, plain] = [await newSession('Write down the target'), await newSession('Say hello')];
  const says = (title: string): [string, Record<string, unknown>][] => [
    ['user.message', { messageId: `question-${title}`, text: title }],
    ['assistant.message', { messageId: `answer-${title}`, content: [{ type: 'text', text: `Done: ${title}.` }] }],
    ['turn.completed', { status: 'success', durationMs: 14_000 }],
  ];
  const file = {
    path: 'knowledge/business/goals-and-targets.md',
    status: 'modified',
    additions: 1,
    deletions: 1,
    diff: '@@ -3 +3 @@\n-No target yet.\n+The target is $25 for each booked repair.\n',
  };
  seedChatEvents(changed, [...says('Write down the target'), ['session.staged', { files: [file] }]]);
  seedChatEvents(plain, says('Say hello'));

  // Every state of the toggle, from the first one of the page.
  await page.addInitScript(() => {
    const seen: string[] = [];
    Object.assign(window, { navigationSeen: seen });
    new MutationObserver(() => {
      const now = document.querySelector('[aria-label="Toggle sidebar"]')?.getAttribute('aria-expanded');
      if (now && seen.at(-1) !== now) seen.push(now);
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-expanded'] });
  });
  const seen = () => page.evaluate(() => (window as unknown as { navigationSeen: string[] }).navigationSeen);
  const toggle = page.getByRole('button', { name: 'Toggle sidebar' });
  const changes = page.getByRole('complementary', { name: 'Changes', exact: true });
  const brain = page.locator('[data-sidebar="sidebar"]').getByRole('link', { name: 'Brain' });
  const width = async () => Math.round((await brain.boundingBox())!.width);

  await page.goto(`/chat?conversation=${changed}`);
  await expect(changes).toBeVisible({ timeout: 60_000 });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(width).toBeLessThan(48);
  await page.waitForTimeout(1000);
  expect(await seen()).toEqual(['true', 'false']);
  await shot(page, 'chat-changes-navigation', { only: 'desktop' });

  await page.getByRole('button', { name: 'Say hello', exact: true }).click();
  await expect(changes).toHaveCount(0);
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect.poll(width).toBeGreaterThan(100);

  // The person's own choice stays, and the browser keeps no other one.
  await page.getByRole('button', { name: 'Write down the target', exact: true }).click();
  await expect(changes).toBeVisible({ timeout: 60_000 });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect((await page.context().cookies()).filter(({ name }) => name === 'sidebar_state')).toEqual([]);
  await page.keyboard.press('Control+b');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await page.waitForTimeout(1000);
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
});
