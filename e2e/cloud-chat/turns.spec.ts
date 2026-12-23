import { execFileSync } from 'node:child_process';

import { expect, type Page, test } from '@playwright/test';

import { fake, usual } from '../lib/fake';
import { fakeTurnstile, type Person } from '../lib/google';
import { KEY_REFUSED } from '../lib/key-refused';
import { KEYS } from '../lib/provider-keys';
import { shot } from '../lib/ui';
import { ask, callTool, expectAnswerOrNoLocalBrain, startChat, TURN_FAILED } from './chat';
import { newOwner, sql, workspaceOf } from './people';
import { containersNow, sandboxesSince } from './sandboxes';

// The turns of the hosted Madison that work for minutes, or next to each other, on the same Workers as cloud-chat.spec.ts, in a job of
// their own (../parts.mjs). They look for the containers of the whole computer, so they run one after the other.
//
// One sandbox a workspace: Madison stops the sandbox after each turn, and the next turn starts a new one. In the cloud an intercept of a
// container ends with it; the local runtime (workerd 1.20261210.1) keeps it, so the refusal of every other host would also take the brain
// mount of the second sandbox. So each test that needs an answer of the agent has an owner, and a workspace, of its own.
test.describe.configure({ mode: 'serial' });

const REMY: Person = { sub: 'g-remy', email: 'remy@example.org', email_verified: true, name: 'Remy Example' };
const PIA: Person = { sub: 'g-pia', email: 'pia@example.org', email_verified: true, name: 'Pia Example' };
const NOOR: Person = { sub: 'g-noor', email: 'noor@example.org', email_verified: true, name: 'Noor Example' };
const KAI: Person = { sub: 'g-kai', email: 'kai@example.org', email_verified: true, name: 'Kai Example' };
const LENA: Person = { sub: 'g-lena', email: 'lena@example.org', email_verified: true, name: 'Lena Example' };
/** Her workspace has little agent time. */
const JUNO: Person = { sub: 'g-juno', email: 'juno@example.org', email_verified: true, name: 'Juno Example' };

/** Caps of this workspace alone, as staff set them on the admin page. */
const setCaps = (workspaceId: string, caps: Record<string, number>) =>
  sql(
    `INSERT INTO madison_workspace_limits (workspace_id, caps, created_at, updated_at) VALUES ('${workspaceId}', '${JSON.stringify(caps)}', now(), now())
     ON CONFLICT (workspace_id) DO UPDATE SET caps = excluded.caps`,
  );

test.beforeAll(async () => {
  await fake.reset();
  await fake.scenario(usual());
});

test.beforeEach(async ({ page }) => {
  await fakeTurnstile(page);
});

// The words that check 6 of the smoke test of a deploy looks for (cloud-smoke/smoke.spec.ts), from the real Claude Code.
test('a key that the provider refuses after it was saved: the chat says that the key is refused', async ({ page }) => {
  await newOwner(page, REMY, KEYS.anthropic.replace('onboarding', 'revoked'));
  await ask(page, 'How are my ads doing this week?', KEY_REFUSED);
  await shot(page, 'refused-key');
});

test('web_fetch reads a public page, and refuses a private address and a name that points to one', async ({ page }) => {
  await newOwner(page, PIA);
  const addresses = ['https://shop.example/', 'http://169.254.169.254/latest/', 'https://inside.example/'];
  const calls = addresses.map((url) => callTool('mcp__madison__web_fetch', { url })).join(' ');
  await ask(page, calls, 'The tools said:');
  const chat = page.locator('#app-content');
  await expect(chat).toContainText('The autumn sale ends on Sunday');
  await expect(chat).toContainText('The address is on this computer or a private network: only public sites are fetched.');
  await expect(chat).toContainText('The page could not be fetched: the name points to this computer or a private network.');
  await shot(page, 'web-fetch');
  // Each call is a step in the chat, also after a reload: a click opens what Madison read. A step that failed says so, and not why.
  await page.reload();
  const thread = page.getByRole('region', { name: 'Chat with Madison' });
  await thread.getByRole('button', { name: /^Ran 3 steps/ }).click({ timeout: 60_000 });
  const steps = thread.getByRole('button', { name: /^Madison · Web fetch/i });
  await expect(steps).toHaveCount(3);
  await expect(thread.getByText(/^This step did not work\. Madison knows why and can try another way\./)).toHaveCount(2);
  await steps.first().click();
  await expect(thread.getByText('The autumn sale ends on Sunday')).toHaveCount(2);
  await shot(page, 'steps');
});

// An object that gets no request can be put away (this local runtime does it after two minutes). For over three minutes this turn runs one quiet command: no page reads the chat,
// and the agent calls nothing. The turn must end by itself, and its answer must be there when the person comes back.
test('a turn goes on with the tab closed, and its answer is there afterwards', async ({ page, context }) => {
  test.setTimeout(9 * 60_000);
  await newOwner(page, NOOR);
  await page.goto('/chat');
  const box = page.getByRole('textbox', { name: 'Message Madison' });
  await expect(box).toBeVisible({ timeout: 60_000 });
  // Claude Code refuses a plain `sleep` in front of another command.
  await box.fill(`${callTool('Bash', { command: 'timeout 200 tail -f /dev/null; echo The long check is done', timeout: 300_000 })}`);
  await page.getByRole('button', { name: 'Send' }).click();
  await page.waitForURL(/conversation=/, { timeout: 60_000 });
  const chat = page.url();
  // The sandbox starts and the command runs; then the person leaves.
  await page.waitForTimeout(30_000);
  await expect(page.getByRole('button', { name: 'Interrupt Madison' })).toBeVisible();
  await expect(page.locator('#app-content').getByText('The tool said:')).toHaveCount(0);
  await page.close();
  await new Promise((resolve) => setTimeout(resolve, 230_000));
  const back = await context.newPage();
  await back.goto(chat);
  const thread = back.locator('#app-content');
  await expect(
    thread
      .getByText('The tool said:')
      .or(thread.getByText(TURN_FAILED))
      .or(thread.getByText(/Madison restarted/))
      .first(),
  ).toBeVisible({
    timeout: 60_000,
  });
  await expect(thread.getByText(/The tool said: The long check is done/)).toBeVisible();
  await expect(thread.getByText(/Madison restarted/)).toHaveCount(0);
});

test('a chat answers while a background job of the workspace runs, and the job gives its result', async ({ page }) => {
  test.setTimeout(9 * 60_000);
  await newOwner(page, KAI);
  const from = Date.now();
  let over = false;
  const job = page.request
    .post('/__e2e/run-job', {
      timeout: 8 * 60_000,
      data: {
        workspaceId: workspaceOf(KAI),
        jobId: 'e2e-job-1',
        prompt: `${callTool('Bash', { command: 'timeout 240 tail -f /dev/null; echo checked', timeout: 300_000 })} ${callTool('StructuredOutput', { said: 'checked' })}`,
        schema: { type: 'object', properties: { said: { type: 'string' } }, required: ['said'], additionalProperties: false },
      },
    })
    .then((response) => response.json())
    .finally(() => (over = true));
  /** The containers in which the job's command runs now. */
  const atWork = () =>
    sandboxesSince(from).filter((name) => {
      try {
        return execFileSync('docker', ['top', name], { encoding: 'utf8', stdio: 'pipe' }).includes('tail -f /dev/null');
      } catch {
        return false; // It is gone, or not started yet.
      }
    });
  await expect.poll(() => over || atWork().length === 1, { timeout: 90_000 }).toBe(true);
  expect(over, 'the job runs its command').toBe(false);
  const [sandbox] = atWork();
  // That command goes on in the same container while the chat gets its answer, which comes from another one.
  const asked = Date.now();
  await ask(page, 'Are you there?', 'Hello from the fake model.');
  expect(atWork(), 'the job still runs its command').toEqual([sandbox]);
  expect(sandboxesSince(asked), 'the chat has a new container').not.toEqual([]);
  expect(await job).toEqual({ status: 'done', result: { said: 'checked' } });
});

test('three chats and a job work at the same time, each with its own files; more chats wait in line, and a Stop ends one chat and lets the next one start', async ({
  page,
  context,
}) => {
  test.setTimeout(12 * 60_000);
  await newOwner(page, LENA);
  const workspaceId = workspaceOf(LENA);
  // Each leaves a file with its own name in HOME and in /tmp, works until the test says go, and then names all such files that it sees.
  const work = (name: string) =>
    callTool('Bash', {
      command: `echo x > ~/mark-${name}; echo x > /tmp/mark-${name}; for i in $(seq 480); do [ -e /tmp/go ] && break; timeout 1 tail -f /dev/null; done; echo "files: $(ls ~ /tmp | grep ^mark- | sort -u | tr '\\n' ' ')end"`,
      timeout: 560_000,
    });
  /** The containers in which the command of this chat or job runs now. */
  const atWork = (name: string) =>
    containersNow().filter((container) => {
      try {
        return execFileSync('docker', ['top', container], { encoding: 'utf8', stdio: 'pipe' }).includes(`/tmp/mark-${name}`);
      } catch {
        return false; // It is gone, or not started yet.
      }
    });
  const go = (name: string) => execFileSync('docker', ['exec', atWork(name)[0]!, 'touch', '/tmp/go'], { stdio: 'pipe' });
  const chats: Record<string, Page> = { first: page, second: await context.newPage(), third: await context.newPage() };
  for (const [name, tab] of Object.entries(chats)) {
    await startChat(tab, `This is the ${name} chat. ${work(name)}`);
    await expect.poll(() => atWork(name).length, { timeout: 120_000, message: `the ${name} chat runs its command` }).toBe(1);
  }
  // More chats: each message is kept and waits, with its place. The place survives a reload.
  // In a second browser with the same login: each open chat holds a connection, and over HTTP/1.1 a browser has six for all its tabs.
  const second = await context.browser()!.newContext({ storageState: await context.storageState() });
  const [fourth, fifth, sixth] = [await second.newPage(), await second.newPage(), await second.newPage()];
  // The same words are looked for where they must be and where they must be gone.
  const place = (tab: Page) => tab.getByRole('status').getByText(/ in line$/);
  await startChat(fourth, 'Do you have time for me?');
  await expect(place(fourth)).toHaveText('Next in line', { timeout: 60_000 });
  await startChat(fifth, 'And for me?');
  await expect(place(fifth)).toHaveText('Number 2 in line', { timeout: 60_000 });
  await startChat(sixth, 'Never mind me.');
  await expect(place(sixth)).toHaveText('Number 3 in line', { timeout: 60_000 });
  await fourth.reload();
  await expect(place(fourth)).toHaveText('Next in line', { timeout: 60_000 });
  await expect(fourth.getByText('This one starts by itself when one of them ends.')).toBeVisible({ timeout: 60_000 });
  await shot(fourth, 'chat-waits-in-line');
  // One of them is cancelled, and never starts.
  await sixth.getByRole('button', { name: 'Interrupt Madison' }).click();
  await expect(sixth.getByRole('log').getByText('Stopped', { exact: true })).toBeVisible();
  await expect(place(sixth)).toHaveCount(0);

  // A background job does not wait behind them.
  let over = false;
  const job = page.request
    .post('/__e2e/run-job', {
      timeout: 10 * 60_000,
      data: {
        workspaceId,
        jobId: 'e2e-job-1',
        prompt: `${work('job')} ${callTool('StructuredOutput', { said: 'checked' })}`,
        schema: { type: 'object', properties: { said: { type: 'string' } }, required: ['said'], additionalProperties: false },
      },
    })
    .then((response) => response.json())
    .finally(() => (over = true));
  await expect.poll(() => over || atWork('job').length === 1, { timeout: 120_000 }).toBe(true);
  expect(over, 'the job runs its command').toBe(false);
  // All four at this moment, each in a container of its own.
  const together = Date.now();
  const containers = ['first', 'second', 'third', 'job'].flatMap(atWork);
  expect(new Set(containers).size, containers.join(', ')).toBe(4);
  for (const [name, tab] of Object.entries(chats)) await shot(tab, `three-chats-${name}`);

  // No chat of the line started meanwhile. The first of them goes on with its tab closed, and the day has one more turn only.
  expect(sandboxesSince(together)).toEqual([]);
  const { href } = new URL(fourth.url());
  await fourth.close();
  setCaps(workspaceId, { turnsPerDay: 4 });

  // The Stop of one person ends that chat only.
  const stopped = Date.now();
  await chats.second!.getByRole('button', { name: 'Interrupt Madison' }).click();
  await expect.poll(() => atWork('second').length, { timeout: 60_000 }).toBe(0);
  expect(['first', 'third', 'job'].flatMap(atWork)).toEqual([containers[0], containers[2], containers[3]]);
  // Its place goes to the chat that waits, with nobody doing anything.
  await expect.poll(() => sandboxesSince(stopped).length, { timeout: 60_000 }).toBe(1);
  // The next one moves up. When the alarm looks right now, it reads the limit already.
  const limit = fifth.getByText(/^Limit reached \(4 chat turns per day\), try again/);
  await expect(fifth.getByText('Next in line', { exact: true }).or(limit).first()).toBeVisible();
  const again = await second.newPage();
  // A sandbox starts now: Docker's change of the network can cut the request.
  await expect(async () => void (await again.goto(href))).toPass({ timeout: 60_000 });
  await expect(again.getByRole('log').getByText('Do you have time for me?')).toHaveCount(1, { timeout: 60_000 });
  await expect(place(again)).toHaveCount(0);
  await expectAnswerOrNoLocalBrain(again, 'Hello from the fake model.');
  await shot(again, 'chat-started-from-the-line');
  // The next one reads the limit when its turn comes, and its message stays in the chat.
  await expect(limit).toBeVisible({ timeout: 270_000 });
  await expect(fifth.getByRole('log').getByText('And for me?')).toHaveCount(1);
  await shot(fifth, 'limit-while-waiting');
  expect(sandboxesSince(stopped).length, 'one chat of the line started, once').toBeLessThanOrEqual(1);

  await second.close();

  // The others answer, and each saw only its own file.
  // Seconds of sandbox time: three worked from then until now, and the one that was stopped until its Stop.
  const atLeast = (3 * (Date.now() - together) + (stopped - together)) / 1000;
  for (const name of ['first', 'third', 'job']) go(name);
  for (const name of ['first', 'third']) {
    const thread = chats[name]!.locator('#app-content');
    await expect(thread.getByText('The tool said:').or(thread.getByText(TURN_FAILED)).first()).toBeVisible({ timeout: 120_000 });
    await expect(thread.getByText(`The tool said: files: mark-${name} end`)).toBeVisible();
    // The conversation itself: the list beside it can name the other chats.
    const talk = chats[name]!.getByRole('log');
    await expect(talk).toContainText(`the ${name} chat`);
    for (const other of ['first', 'second', 'third', 'job'].filter((one) => one !== name))
      await expect(talk).not.toContainText(new RegExp(`mark-${other}|the ${other} chat`));
  }
  expect(await job).toEqual({ status: 'done', result: { said: 'checked' } });
  await expect(chats.second!.locator('#app-content').getByText('The tool said:')).toHaveCount(0);

  // The limits count every one of them: four turns (the cancelled and the refused message are none), one job, and the cost of four sandboxes.
  const usage = () =>
    sql(`SELECT sum(turns), sum(jobs), sum(cost_usd) FROM madison_usage WHERE workspace_id = '${workspaceId}'`).split('|').map(Number);
  // A little under the price of a sandbox for a second (packages/core/limits/cost.ts).
  const least = atLeast * 0.000007;
  await expect.poll(() => usage()[2], { timeout: 60_000 }).toBeGreaterThan(least);
  expect(usage().slice(0, 2)).toEqual([4, 1]);
  // Settings says it in words, for the chats and the job together.
  await page.goto('/settings');
  const time = page.getByRole('region', { name: 'Agent time' });
  await expect(time.getByText(/^\d+ minutes? of 2 hours used today\./)).toBeVisible({ timeout: 60_000 });
  const used = Number(await time.getByRole('progressbar').getAttribute('aria-valuenow'));
  expect(used).toBeGreaterThan(atLeast);
  await shot(page, 'agent-time', { show: time });
});

test('a chat says that little agent time is left today, as information, and Settings shows the time', async ({ page }) => {
  test.setTimeout(6 * 60_000);
  await newOwner(page, JUNO);
  // Nine minutes a day, less than the ten that a turn may take.
  setCaps(workspaceOf(JUNO), { sandboxHoursPerDay: 0.15 });
  await ask(page, 'How are my ads?', 'Hello from the fake model.');
  const talk = page.getByRole('log');
  // The moment is in the time of the reader.
  const said = talk.getByText(/^About \d minutes of agent time are left today for this workspace\. It starts again (?!.*UTC)/);
  await expect(said).toHaveCount(1);
  await expect(talk.getByRole('alert')).toHaveCount(0);
  await shot(page, 'low-agent-time');
  await page.goto('/settings');
  const time = page.getByRole('region', { name: 'Agent time' });
  await expect(time.getByText(/^\S+( \S+){0,2} of 9 minutes used today\./)).toBeVisible({ timeout: 60_000 });
  await shot(page, 'agent-time-low', { show: time });
});
