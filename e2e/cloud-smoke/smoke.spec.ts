import { readFileSync } from 'node:fs';
import { crc32 } from 'node:zlib';

import { type APIResponse, type BrowserContext, expect, type Page, type Response, test } from '@playwright/test';

import { openAccountMenu } from '../lib/account-menu';
import { openAfterDeploy } from '../lib/after-deploy';
import { GEMINI_KEY_REFUSED, KEY_REFUSED, OPENAI_KEY_REFUSED } from '../lib/key-refused';

// The smoke test of a hosted Madison after each deploy (.github/workflows/cloud-deploy.yml). It logs in as the test person
// of the test workspace, with the short session that apps/web/scripts/cloud-smoke-session.ts opened: never a real person,
// never a workspace with an ad account. `SMOKE_COOKIE_FILE` is that session's cookie; the file is the run's own: that workspace has
// no key, so it stays in the set-up (check 5). Checks 3, 4 and 6 have a second test person and workspace, which holds a made-up
// model key and counts as used (`SMOKE_TURNS_COOKIE_FILE`), and checks 7 and 8 one each, on Gemini (`SMOKE_GEMINI_COOKIE_FILE`) and on OpenAI (`SMOKE_OPENAI_COOKIE_FILE`).
test.describe.configure({ mode: 'serial' });

type SmokeCookie = { name: string; value: string; expiresAt: string };

const url = process.env.SMOKE_URL ?? '';

/** The session cookie, as the app's login sets it: for the app's host only, HTTPS only, not readable by the page. */
async function signIn(context: BrowserContext, fileEnv = 'SMOKE_COOKIE_FILE'): Promise<void> {
  const file = process.env[fileEnv];
  if (!file) throw new Error(`${fileEnv} is not set`);
  const cookie = JSON.parse(readFileSync(file, 'utf8')) as SmokeCookie;
  await context.addCookies([
    {
      name: cookie.name,
      value: cookie.value,
      domain: new URL(url).hostname,
      path: '/',
      httpOnly: true,
      secure: true,
      sameSite: 'Lax',
      expires: Math.floor(new Date(cookie.expiresAt).getTime() / 1000),
    },
  ]);
}

/** A zip with one file and no compression (its own small writer: the e2e package has no zip library). */
function oneFileZip(path: string, text: string): Buffer {
  const name = Buffer.from(path, 'utf8');
  const data = Buffer.from(text, 'utf8');
  const crc = crc32(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x0800, 6); // UTF-8 names
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + data.length, 16);
  return Buffer.concat([local, name, data, central, name, end]);
}

/** The page is the app's, logged in: not the landing page that a refused session is sent back to. */
async function expectSignedIn(page: Page, path: string): Promise<void> {
  await expect(page).toHaveURL((at) => at.pathname === path, { timeout: STEP_MS });
}

/**
 * An answer of the app that must be `status`: otherwise the check fails with what the app said, on the one line that the
 * smoke's log shows (smoke-reporter.ts): the status and the app's error message, never a header or a cookie.
 */
async function expectStatus(response: APIResponse | Response, what: string, status = 200): Promise<void> {
  if (response.status() === status) return;
  const body = await response.text().catch(() => '');
  let message = body;
  try {
    const parsed = JSON.parse(body) as { error?: { message?: unknown } | string; message?: unknown };
    message = String((typeof parsed.error === 'object' ? parsed.error?.message : parsed.error) ?? parsed.message ?? body);
  } catch {
    // not JSON: the text as it is
  }
  throw new Error(`${what} answered ${response.status()}, not ${status}: ${message.replace(/\s+/g, ' ').slice(0, 300)}`);
}

/** The limit of one wait in a step of a check: well under the check's own, so a hang names its step. */
const STEP_MS = 30_000;

/**
 * Runs one step of a check: a step that fails or does not end in `ms` fails the check with the step's name first. `ms` is a
 * little over the step's own waits (STEP_MS each), so their error (a login that went to the landing page) is the one shown.
 */
async function step<T>(name: string, run: () => Promise<T>, ms = STEP_MS + 5_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${name}: no result in ${ms / 1000} s`)), ms);
  });
  try {
    return await Promise.race([run(), limit]);
  } catch (error) {
    const why = (error instanceof Error ? error.message : String(error)).split('\n')[0] ?? '';
    throw new Error(why.startsWith(`${name}:`) ? why : `${name}: ${why}`, { cause: error });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Opens the chat page and sends the first message of a new chat: the new chat's id, and `sent`, the check of that message's POST, to run
 * inside withChat (so a failed one still deletes the chat). Null while the workspace Worker is not deployed. Each step has its own
 * limit, so a hang fails with the step's name, not with the check's whole time.
 */
async function newChat(page: Page, message: string): Promise<{ sessionId: string; sent: () => Promise<void> } | null> {
  await step('the chat page opens', () => page.goto('/chat', { timeout: STEP_MS }));
  await step(
    'logged in on the chat page',
    async () => {
      await expectSignedIn(page, '/chat');
      await expect(page.getByRole('region', { name: 'Chat with Madison' })).toBeVisible({ timeout: STEP_MS });
    },
    2 * STEP_MS + 5_000,
  );
  const isPost = (path: RegExp) => (response: Response) =>
    path.test(new URL(response.url()).pathname) && response.request().method() === 'POST';
  // Their time starts before the send's step: the waits outlast their steps, whose limits name the hang.
  const created = page.waitForResponse(isPost(/^\/api\/chat\/sessions$/), { timeout: 2 * STEP_MS });
  const sent = page.waitForResponse(isPost(/^\/api\/chat\/sessions\/[^/]+\/messages$/), { timeout: 2 * STEP_MS });
  // Neither wait may fail the check unseen while another step runs.
  created.catch(() => {});
  sent.catch(() => {});
  await step(
    'the message is typed and sent',
    async () => {
      await page.getByRole('textbox', { name: 'Message Madison' }).fill(message, { timeout: STEP_MS });
      await page.getByRole('button', { name: 'Send' }).click({ timeout: STEP_MS });
    },
    2 * STEP_MS + 5_000,
  );
  const answer = await step('the new chat is made (POST /api/chat/sessions)', () => created);
  // As check 4: while the workspace Worker is not deployed (cloud-deploy leaves it out, with a warning, until its secrets
  // are set), a chat answers 503 and the check waits.
  if (answer.status() === 503) return null;
  await expectStatus(answer, 'The new chat', 201);
  const sessionId = ((await answer.json()) as { session: { id: string } }).session.id;
  // The first message reaches the workspace object: POST /api/chat/sessions/<id>/messages answers 202.
  return {
    sessionId,
    sent: async () => expectStatus(await step('the message reaches the workspace', () => sent), 'The message', 202),
  };
}
const NO_WORKER = 'the workspace Worker is not deployed (POST /api/chat/sessions answers 503)';

/**
 * Runs a check on the chat, then deletes the chat for good, in Postgres and in the workspace object, so the test workspace stays as it
 * was. A check that fails is what the log says, also when the delete then fails; a turn that still runs is stopped first.
 */
async function withChat(page: Page, sessionId: string, check: () => Promise<void>): Promise<void> {
  const chat = `/api/chat/sessions/${encodeURIComponent(sessionId)}`;
  const headers = { origin: new URL(url).origin };
  // Each call has a limit: a request of the page has none of its own.
  // To Deleted first: only a chat that is there is deleted for good. It is there already when the second step is tried again.
  const remove = async () => {
    const moved = await page.request.delete(chat, { headers, timeout: STEP_MS });
    if (!moved.ok() && moved.status() !== 404) return moved;
    return page.request.delete(`${chat}?permanent=true`, { headers, timeout: STEP_MS });
  };
  try {
    await check();
  } catch (err) {
    await page.request.post(`${chat}/interrupt`, { headers, timeout: STEP_MS }).catch(() => null);
    // The object refuses the delete (409) until the stopped turn has ended: its sandbox stops and its files are saved first.
    await expect
      .poll(async () => (await remove()).status(), { timeout: 90_000 })
      .toBe(200)
      .catch(() => console.log('The chat of the failed check was not deleted: it stays in the test workspace.'));
    throw err;
  }
  await expectStatus(await remove(), 'The delete of the chat');
}

const toastWith = (page: Page, text: string | RegExp) => page.locator('[data-sonner-toast]').filter({ hasText: text });

const SMOKE_FILE = 'knowledge/cloud-smoke-test.md';

test.beforeAll(() => {
  if (!url.startsWith('https://')) throw new Error('SMOKE_URL must be the https address of the app');
});

test('1. GET /api/health answers 200', async ({ request }) => {
  const response = await request.get('/api/health');
  expect(response.status()).toBe(200);
});

/** Who logs people in to the app that this commit deployed: `MADISON_SIGN_IN` of its settings. */
const signInWith = (): string => {
  const settings = readFileSync(new URL('../../apps/web/wrangler.jsonc', import.meta.url), 'utf8');
  return /"MADISON_SIGN_IN": "(\w+)"/.exec(settings)?.[1] ?? 'google';
};

/**
 * Madison's client at Zernio is the one that the app uses, and its way back is the app's own address. A test browser does not pass
 * Turnstile, so nothing here can press the login button. "Connect Zernio" of the test workspace starts with the same client and the
 * same address of the app (`BETTER_AUTH_URL`). Zernio must know that client with both ways back, and this follows the start to Zernio's
 * login page. Nobody logs in there. An error names the part that is wrong, never the address: it holds the state of the start.
 */
async function expectZernioClient(page: Page, noted: string): Promise<void> {
  if (!noted) throw new Error('the variable ZERNIO_LOGIN_CLIENT of the environment is not set (scripts/cloud/zernio-client.mjs)');
  const client = JSON.parse(noted) as { id: string; callbacks: string[] };
  const started = await page.request.post('/api/settings/zernio-login', { data: { from: 'settings' }, headers: { origin: url } });
  await expectStatus(started, 'The start of "Connect Zernio"');
  const zernio = new URL(((await started.json()) as { url: string }).url);
  const back = new URL(zernio.searchParams.get('redirect_uri') ?? '');
  const parts: [string, boolean][] = [
    ['the page of Zernio', zernio.origin === 'https://zernio.com' && zernio.pathname === '/oauth/authorize'],
    ['the client id', zernio.searchParams.get('client_id') === client.id],
    ['the way back', client.callbacks.includes(back.toString()) && back.pathname === '/api/settings/zernio-login/callback'],
    ['the way back of the login', client.callbacks.includes(`${back.origin}/api/auth/callback/zernio`)],
  ];
  for (const [part, right] of parts)
    if (!right) throw new Error(`"Connect Zernio" starts with something else than the registration: ${part}`);
  for (const callback of [back.toString(), `${back.origin}/api/auth/callback/zernio`]) {
    const known = await page.request.get('https://zernio.com/api/oauth/authorize', {
      // All that the login asks for, with its rights: Zernio then says whether it would send the person back with an error.
      params: { ...Object.fromEntries(zernio.searchParams), redirect_uri: callback },
    });
    await expectStatus(known, 'Zernio, asked for the client,');
    const said = (await known.json()) as { redirect_uri_registered?: boolean; error_redirect_url?: string };
    if (said.redirect_uri_registered !== true)
      throw new Error(`Zernio does not know this way back of the client: ${new URL(callback).pathname}`);
    if (said.error_redirect_url)
      throw new Error(`Zernio refuses what the login asks for: ${new URL(said.error_redirect_url).searchParams.get('error')}`);
  }
  const arrived = await page
    .goto(zernio.toString(), { timeout: STEP_MS, waitUntil: 'domcontentloaded' })
    .then(() => page.waitForURL((at) => at.origin === 'https://zernio.com' && at.pathname === '/signin', { timeout: STEP_MS }))
    .then(
      () => true,
      () => false,
    );
  if (!arrived) throw new Error('"Connect Zernio" did not end at the login page of Zernio');
}

test('2. the login page shows the buttons of MADISON_SIGN_IN and the Turnstile widget, and leads to Zernio', async ({ page, context }) => {
  // The first page of the deployed app in a browser: up to a minute of reloads, and then the waits of the check itself.
  test.setTimeout(4 * 60_000);
  const mode = signInWith();
  // Ready when Turnstile has drawn its widget: the page works then, and does not only show what the server sent.
  await openAfterDeploy(page, '/', async () => (await page.locator('[data-turnstile] > *').count()) > 0);
  const zernio = page.getByRole('button', { name: 'Log in with Zernio' });
  const google = page.getByRole('button', { name: /Google/ });
  await expect(mode === 'google' ? google : zernio).toBeVisible();
  if (mode === 'google') await expect(zernio).toHaveCount(0);
  if (mode === 'both') await expect(google).toBeVisible();
  // With Zernio alone, Google is only in the small line for the people who signed up with it, while there is one.
  if (mode === 'zernio') {
    const inTheLine = page.locator('p', { hasText: 'Signed up with Google before?' }).getByRole('button', { name: /Google/ });
    expect(await google.count(), 'Google buttons outside the small line').toBe(await inTheLine.count());
  }
  // Cloudflare's script is loaded and has drawn its widget in the page's box.
  await expect.poll(() => page.evaluate(() => typeof (window as { turnstile?: { render?: unknown } }).turnstile?.render)).toBe('function');
  await expect.poll(() => page.locator('[data-turnstile]').evaluate((box) => box.childElementCount)).toBeGreaterThan(0);
  if (mode === 'google') return;
  await signIn(context);
  await expectZernioClient(page, process.env.SMOKE_ZERNIO_CLIENT ?? '');
});

test('3. logged in as the test person: Settings and Brain load', async ({ page, context }) => {
  // The first page is of the person who asks: the login page for a visitor, the app for the test person, and no cache keeps either.
  const first = async () => {
    const answer = await page.request.get('/', { maxRedirects: 0 });
    expect(answer.headers()['cache-control']).toContain('no-store');
    return { status: answer.status(), to: answer.headers().location ?? null, login: (await answer.text()).includes('Log in to Madison') };
  };
  expect(await first()).toEqual({ status: 200, to: null, login: true });
  // Without a session a page leads to the login, which comes back to it; an address from before the pages lost their /app still works.
  const to = async (path: string) => {
    const answer = await page.request.get(path, { maxRedirects: 0 });
    return [answer.status(), new URL(answer.headers().location ?? '', url).href.slice(new URL(url).origin.length)];
  };
  expect(await to('/settings?a=1')).toEqual([307, '/?error=signed_out&next=%2Fsettings%3Fa%3D1']);
  expect(await to('/app/chat?conversation=1')).toEqual([307, '/chat?conversation=1']);
  await signIn(context, 'SMOKE_TURNS_COOKIE_FILE');
  expect(await first()).toEqual({ status: 200, to: null, login: false });
  await page.goto('/app/settings?a=1');
  await expect(page).toHaveURL((at) => at.pathname === '/settings' && at.search === '?a=1');
  await page.goto('/settings');
  await expectSignedIn(page, '/settings');
  // The theme is a row of the account menu.
  const { menu, clicks } = await openAccountMenu(page);
  const ms = await page.evaluate(() => performance.now());
  console.log(`Settings answered a click ${(ms / 1000).toFixed(1)} s after its load began (clicks: ${clicks})`);
  await expect(menu.getByRole('group', { name: 'Theme' })).toBeVisible();
  await page.keyboard.press('Escape');
  // The page itself, logged in. Its content needs the cloud's brain store (check 4).
  const brain = await page.goto('/brain');
  expect(brain?.status()).toBe(200);
  await expectSignedIn(page, '/brain');
  await expect(page).toHaveTitle(/Brain/);
});

test('4. a zip imported into the brain of the test workspace shows in Brain', async ({ page, context }) => {
  await signIn(context, 'SMOKE_TURNS_COOKIE_FILE');
  // Until the cloud's entry point registers the brain store (R2), the brain's routes answer 503: then this check waits.
  const files = await page.request.get('/api/brain/files');
  test.skip(files.status() === 503, 'the cloud brain store is not connected yet (GET /api/brain/files answers 503)');
  await expectStatus(files, 'GET /api/brain/files');
  await page.goto('/brain');
  await expectSignedIn(page, '/brain');
  // Made-up content, new on each run, so the import always changes the brain. Over 1 MB: such a file goes through in pieces.
  const text = `# Cloud smoke test\n\nA made-up note of the smoke test of ${new Date().toISOString()}.\n${'One more line of it.\n'.repeat(60_000)}`;
  await page.getByRole('button', { name: 'Import' }).click();
  await page.getByLabel('Zip of a brain to import').setInputFiles({
    name: 'cloud-smoke-test.zip',
    mimeType: 'application/zip',
    buffer: oneFileZip(SMOKE_FILE, text),
  });
  const dialog = page.getByRole('dialog', { name: 'Import the brain' });
  await expect(dialog.getByRole('radio', { name: 'Merge' })).toHaveAttribute('aria-checked', 'true');
  const merged = page.waitForResponse((response) => /\/api\/brain\/import\?mode=merge&/.test(response.url()));
  await dialog.getByRole('button', { name: 'Import' }).click();
  const answer = await merged;
  await expectStatus(answer, 'The import (merge)');
  const commit = ((await answer.json()) as { result: { commit: string | null } }).result.commit;
  expect(commit).toMatch(/^[0-9a-f]{40}$/);
  await expect(toastWith(page, /^Imported: /)).toBeVisible();

  // The file is in the brain's Files view, read again from the store.
  await page.reload();
  await page.getByRole('tab', { name: 'Files', exact: true }).click();
  const folder = page.getByTitle('knowledge', { exact: true });
  if ((await folder.getAttribute('aria-expanded')) !== 'true') await folder.click();
  await expect(page.getByTitle(SMOKE_FILE, { exact: true })).toBeVisible();

  // The import is taken back (the toast's Undo, through the same route), so the test brain stays as it was.
  const undo = await page.request.post(`/api/brain/import?mode=undo&commit=${commit}`, { headers: { origin: new URL(url).origin } });
  await expectStatus(undo, 'The undo of the import');
});

test('5. a workspace whose set-up is not finished: every page leads to it, no chat starts, and the person can log out', async ({
  page,
  context,
}) => {
  await signIn(context);
  for (const path of ['/', '/chat', '/rules', '/brain', '/settings']) {
    const answer = await page.request.get(path, { maxRedirects: 0 });
    expect([path, answer.status(), new URL(answer.headers().location ?? '', url).pathname]).toEqual([path, 307, '/setup']);
  }
  const chat = await page.request.post('/api/chat/sessions', { data: {}, headers: { origin: new URL(url).origin } });
  await expectStatus(chat, 'A new chat before the end of the set-up', 409);
  await page.goto('/settings');
  await expectSignedIn(page, '/setup');
  await expect(page.getByRole('link', { name: 'Monitoring' })).toHaveCount(0);
  const { menu } = await openAccountMenu(page);
  await menu.getByRole('menuitem', { name: 'Log out' }).click();
  // It leaves for the public site, beside the app (`publicSiteOf`), or for the login page where there is none.
  const app = new URL(url).origin;
  await page.waitForURL((at) => at.origin !== app || at.pathname === '/', { timeout: STEP_MS, waitUntil: 'commit' });
  // The session is over: the set-up leads to the login now.
  const after = await page.request.get('/setup', { maxRedirects: 0 });
  const to = new URL(after.headers().location ?? '', url);
  expect([after.status(), to.pathname, to.searchParams.get('error')]).toEqual([307, '/', 'signed_out']);
});

/** Waits until the turn of `message` has ended with the provider's refusal of the key: at most 150 s. */
async function turnRefused(page: Page, message: string, refusal: RegExp): Promise<void> {
  const thread = page.getByLabel('Messages');
  // What Madison said after this turn's message. A sandbox that does not start or cannot mount the brain never reaches the
  // provider: its turn says only that it failed.
  let said = '';
  const refused = async () => {
    said = ((await thread.innerText()).split(message)[1] ?? '').replace(/\s+/g, ' ').trim();
    return refusal.test(said);
  };
  await expect
    .poll(refused, { timeout: 120_000 })
    .toBe(true)
    .catch(() => {
      throw new Error(`"${message}" did not get the provider's refusal of the key. The chat says: ${said.slice(-300) || 'nothing'}`);
    });
  // The turn has ended: the next message starts a turn, and does not wait in the queue.
  await expect(page.getByRole('button', { name: 'Interrupt Madison' })).toBeHidden({ timeout: 30_000 });
}

test('6. two turns of one chat each start a sandbox and reach the provider, which refuses the made-up key', async ({ page, context }) => {
  // Each turn starts a new sandbox: the container, the brain's mount, the CLI, and the call through the gateway.
  // The new chat's steps (at most 200 s), its message (35 s), 2 x 150 s for the turns, and 2 min to stop and delete the chat after a
  // failure.
  test.setTimeout(11 * 60_000);
  await signIn(context, 'SMOKE_TURNS_COOKIE_FILE');
  const message = (turn: number) => `Hello from the cloud smoke test, turn ${turn}`;
  const chat = await newChat(page, message(1));
  test.skip(chat === null, NO_WORKER);
  await withChat(page, chat!.sessionId, async () => {
    await chat!.sent();
    for (const turn of [1, 2]) {
      if (turn > 1) {
        await page.getByRole('textbox', { name: 'Message Madison' }).fill(message(turn), { timeout: STEP_MS });
        await page.getByRole('button', { name: 'Send' }).click({ timeout: STEP_MS });
      }
      await turnRefused(page, message(turn), KEY_REFUSED);
    }
  });
});

for (const { check, model, cookie, refusal } of [
  { check: 7, model: 'Gemini', cookie: 'SMOKE_GEMINI_COOKIE_FILE', refusal: GEMINI_KEY_REFUSED },
  { check: 8, model: 'OpenAI', cookie: 'SMOKE_OPENAI_COOKIE_FILE', refusal: OPENAI_KEY_REFUSED },
]) {
  test(`${check}. a turn with ${model} starts a sandbox and reaches the provider, which refuses the made-up key`, async ({
    page,
    context,
  }) => {
    // The new chat's steps (at most 200 s), its message (35 s), 150 s for the turn, and 2 min to stop and delete the chat after a failure.
    test.setTimeout(9 * 60_000);
    await signIn(context, cookie);
    const message = `Hello from the cloud smoke test, with ${model}`;
    const chat = await newChat(page, message);
    test.skip(chat === null, NO_WORKER);
    await withChat(page, chat!.sessionId, async () => {
      await chat!.sent();
      await turnRefused(page, message, refusal);
    });
  });
}
