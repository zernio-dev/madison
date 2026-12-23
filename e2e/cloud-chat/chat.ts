import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, type Page } from '@playwright/test';

/** What the specs of this folder do in a chat, and before it in Settings. */

/** A message on which the fake model calls this tool, and then says what the tool answered (.github/fake-model). */
export const callTool = (name: string, input: object) => `call:${Buffer.from(JSON.stringify({ name, input })).toString('base64')}`;

/** Saves a key in Settings: the app checks it against its provider (a fake) before it seals it. */
export async function saveKey(page: Page, name: 'Zernio' | 'Anthropic', key: string): Promise<void> {
  const group = page.getByRole('group', { name: `${name} API key` });
  // Where people can connect Zernio, its key is the second way: the button opens its field.
  const second = page.getByRole('button', { name: 'Use an API key instead' });
  await expect(group.or(second).first()).toBeVisible({ timeout: 60_000 });
  if (name === 'Zernio' && (await second.isVisible()) && !(await group.isVisible())) await second.click();
  await expect(group).toBeVisible({ timeout: 60_000 });
  const field = group.locator('input[name="key"]');
  if (!(await field.isVisible())) await group.getByRole('button', { name: /^(Add key|Change): / }).click();
  await field.fill(key);
  await group.getByRole('button', { name: 'Save key' }).click();
  await expect(group.getByRole('status')).toHaveText('Saved. The key works.', { timeout: 60_000 });
}

/** Opens a new chat and sends the message; it does not wait for the answer. The page then has the chat's own address. */
export async function startChat(page: Page, message: string): Promise<void> {
  await page.goto('/chat');
  const box = page.getByRole('textbox', { name: 'Message Madison' });
  await expect(box).toBeVisible({ timeout: 60_000 });
  await box.fill(message);
  await page.getByRole('button', { name: 'Send' }).click();
  await page.waitForURL(/conversation=/, { timeout: 60_000 });
}

/** A failed turn in the thread: every such line has an error id, or it is the line of a turn that stopped with no reason. */
export const TURN_FAILED = /\(Error ID: |Madison stopped before the answer was complete/;

/**
 * The end of a turn whose sandbox starts a second time in one object: Madison's answer, or the one fault of the local runtime, which cannot
 * mount the brain in that sandbox (the top of cloud-chat.spec.ts). The page tells only an error id, so the Worker's log says which fault it was.
 */
export async function expectAnswerOrNoLocalBrain(page: Page, answer: string | RegExp): Promise<void> {
  const chat = page.locator('#app-content');
  const failed = chat.getByText(TURN_FAILED);
  await expect(chat.getByText(answer).or(failed).first()).toBeVisible({ timeout: 150_000 });
  if (!(await failed.first().isVisible())) return;
  const id = /Error ID: (\w+)/.exec(await failed.first().innerText())?.[1];
  expect(id, 'the failed turn has an error id').toBeTruthy();
  const log = resolve(import.meta.dirname, '../.cloud-chat/logs/wrangler-dev.log');
  const line = () =>
    readFileSync(log, 'utf8')
      .split('\n')
      .find((text) => text.includes(`error ${id} `)) ?? '';
  await expect.poll(line, { message: `the log line of error ${id}` }).toMatch(/: run \S+ did not run: .*\bmount '\/mnt\/brain'/);
}

/** Opens a new chat, sends the message, and waits for Madison's line with this text. */
export async function ask(page: Page, message: string, answer: string | RegExp): Promise<void> {
  await page.goto('/chat');
  const box = page.getByRole('textbox', { name: 'Message Madison' });
  await expect(box).toBeVisible({ timeout: 60_000 });
  await box.fill(message);
  // Docker adds and removes the network of a sandbox while the tests run, and Chromium then cuts its open requests. When that was the one
  // that opens the chat, the page says so and keeps the message: send it again, once, and for no other failure.
  let cut = false;
  page.on('requestfailed', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/chat/sessions'))
      cut ||= request.failure()?.errorText === 'net::ERR_NETWORK_CHANGED';
  });
  const send = page.getByRole('button', { name: 'Send' });
  await send.click();
  // A turn that fails ends the wait at once: its line stays, and the answer never comes.
  const chat = page.locator('#app-content');
  const dropped = chat.getByText('The connection to Madison dropped.');
  const end = chat.getByText(answer).or(chat.getByText(TURN_FAILED));
  await expect(end.or(dropped).first()).toBeVisible({ timeout: 150_000 });
  if (cut && (await dropped.isVisible())) {
    await send.click();
    await expect(end.first()).toBeVisible({ timeout: 150_000 });
  }
  await expect(chat.getByText(answer).first()).toBeVisible();
}
