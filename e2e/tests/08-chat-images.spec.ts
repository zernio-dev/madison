import { expect, request, test, type Page } from '@playwright/test';

import { usual } from '../lib/fake';
import { seedSetupDone } from '../lib/seed';
import { compose, freshMadison } from '../lib/stack';
import { signedIn } from '../lib/ui';

/**
 * A picture that a person attaches to a message stays on this computer, in a folder of its chat in the data of the agent service. It is
 * served only to a logged-in person, and it is gone, with its folder, when the chat is deleted for good.
 * Before 09-setup-side: that one ends with the stack down and its volumes gone.
 */
test.describe.configure({ mode: 'serial' });
test.beforeEach(async () => {
  await freshMadison(usual());
});

/** The agent's folder of chat images. Only its own user can enter it: the check runs as that user. */
const FOLDER = '/data/service/.local/share/madison-agentd/chat-images';
const filesOfImages = () => compose('exec', '-T', 'agent', 'sh', '-c', `find ${FOLDER} -type f 2>/dev/null | wc -l`).trim();
const listOfImages = () => compose('exec', '-T', 'agent', 'sh', '-c', `find ${FOLDER} -mindepth 1 2>/dev/null | sort`).trim();

/** A real 1x1 PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

async function sessions(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const response = await fetch('/api/chat/sessions?limit=50');
    return ((await response.json()) as { items: { id: string }[] }).items.map((item) => item.id);
  });
}

const status = (page: Page, path: string, method = 'GET') =>
  page.evaluate(async ({ path, method }) => (await fetch(path, { method })).status, { path, method });

test('a pasted image is kept on this computer, shown after a reload, served only when logged in, and deleted with its chat', async ({
  page,
  baseURL,
}) => {
  await signedIn(page);
  seedSetupDone();
  await page.goto('/chat');
  await expect(page.getByRole('region', { name: 'Chat with Madison' })).toBeVisible({ timeout: 60_000 });

  // Attach the picture as the composer takes it, and send it with some words.
  await page.locator('input[aria-label="Upload files"]').setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: PNG });
  await page.getByRole('textbox', { name: 'Message Madison' }).fill('What is in this picture?');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect.poll(async () => (await sessions(page)).length, { timeout: 60_000 }).toBe(1);
  const [session] = await sessions(page);

  // The agent service keeps one file, in the folder of this chat and no other place.
  await expect.poll(filesOfImages, { timeout: 60_000 }).toBe('1');
  expect(listOfImages()).toContain(`${FOLDER}/${session}/`);

  // After a reload no tab has the file any more: the picture comes from the route.
  await page.goto(`/chat?conversation=${session}`);
  const picture = page.getByRole('region', { name: 'Chat with Madison' }).locator(`img[src^="/api/chat/sessions/${session}/images/"]`);
  await expect(picture).toBeVisible({ timeout: 60_000 });
  await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth), { timeout: 30_000 }).toBe(1);
  const src = (await picture.getAttribute('src'))!;

  // The route answers the owner with the bytes, and nobody who is logged out, and no id that is not an id.
  const owner = await page.request.get(src);
  expect(owner.status()).toBe(200);
  expect(owner.headers()['content-type']).toBe('image/png');
  expect(owner.headers()['x-content-type-options']).toBe('nosniff');
  expect(await owner.body()).toEqual(PNG);
  const stranger = await request.newContext({ baseURL });
  expect((await stranger.get(src, { maxRedirects: 0 })).status()).toBe(401);
  await stranger.dispose();
  const messageId = src.split('/').at(-2)!;
  for (const bad of [`/api/chat/sessions/${session}/images/${messageId}/7`, `/api/chat/sessions/${session}/images/..%2F..%2Fetc/0`]) {
    expect((await page.request.get(bad)).status(), bad).toBeGreaterThanOrEqual(400);
  }

  // Delete moves the chat to Deleted, where it can come back: its picture stays. Delete for good removes everything of it.
  expect(await status(page, `/api/chat/sessions/${session}`, 'DELETE')).toBe(200);
  expect(filesOfImages()).toBe('1');
  expect(await status(page, `/api/chat/sessions/${session}?permanent=true`, 'DELETE')).toBe(200);
  await expect.poll(filesOfImages, { timeout: 30_000 }).toBe('0');
  expect(listOfImages()).not.toContain(session);
  expect((await page.request.get(src)).status()).toBe(404);
  // The chat's own folder of files is gone too (its Claude files are in a folder that only the Claude user can read; the unit tests cover them).
  expect(compose('exec', '-T', 'agent', 'sh', '-c', `find /data/work/chats -maxdepth 1 -name '${session}' | wc -l`).trim()).toBe('0');
});
