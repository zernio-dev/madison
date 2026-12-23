import { expect, test } from '@playwright/test';

import { fakeTurnstile, type Person, signInWithGoogle } from '../lib/google';
import { shot } from '../lib/ui';
import { KEY_MISSING, skipSetup, storeKeyThatDoesNotOpen } from './people';

// A chat with more stored events than one socket of the workspace object gets (REPLAY_PART in infra/worker/src/config.ts), on real
// sockets: the object closes each full one, and the page goes on with the next. The owner's key does not open, so each message is
// stored and answered at once, with no sandbox.

const LOU: Person = { sub: 'g-lou', email: 'lou@example.org', email_verified: true, name: 'Lou Example' };
const MESSAGES = 18;
/** Just below what one message may have (CHAT_MESSAGE_MAX_LENGTH): all of them together are three parts. */
const LENGTH = 49_000;
const start = (i: number) => `Message ${i} of ${MESSAGES}.`;

test('a long chat opens in parts: each message is there once and in order, and a new one shows after them', async ({ page }) => {
  await fakeTurnstile(page);
  await signInWithGoogle(page, LOU);
  await page.waitForURL((url) => url.pathname === '/setup', { timeout: 60_000 });
  skipSetup(LOU);
  storeKeyThatDoesNotOpen(LOU);
  await page.goto('/chat');

  const texts = Array.from({ length: MESSAGES }, (_, i) => `${start(i + 1)} `.padEnd(LENGTH, 'long words '));
  const chat = await page.evaluate(async (messages) => {
    const json = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'A long chat' }) };
    const created = await fetch('/api/chat/sessions', json);
    if (!created.ok) throw new Error(`No chat: ${created.status} ${await created.text()}`);
    const { id } = ((await created.json()) as { session: { id: string } }).session;
    for (const [i, text] of messages.entries()) {
      const form = new FormData();
      form.set('messageId', (i + 1).toString(16).padStart(24, 'a'));
      form.set('text', text);
      const sent = await fetch(`/api/chat/sessions/${id}/messages`, { method: 'POST', body: form });
      if (!sent.ok) throw new Error(`Message ${i + 1}: ${sent.status} ${await sent.text()}`);
    }
    return id;
  }, texts);

  // The stream as the app sends it, one connection after the other, each from the last event of the one before.
  const read = await page.evaluate(async (id) => {
    const connections: { seqs: number[]; users: string[]; after: number | null }[] = [];
    let after: number | null = 0;
    while (after !== null && connections.length < 20) {
      const leave = new AbortController();
      const response = await fetch(`/api/chat/sessions/${id}/stream?after=${after}`, { signal: leave.signal });
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
      let text = '';
      for (;;) {
        // The last connection stays open for live events: it is quiet, up to a ping, when all is in.
        const quiet = new Promise<null>((resolve) => setTimeout(resolve, 5000, null));
        const chunk = await Promise.race([reader.read(), quiet]);
        if (!chunk || chunk.done) break;
        text += chunk.value;
      }
      leave.abort();
      const events = text.split('\n\n').map((block) => ({
        type: /^event: (.*)$/m.exec(block)?.[1],
        data: JSON.parse(/^data: (.*)$/m.exec(block)?.[1] ?? 'null') as { seq: number; after?: number; payload?: { text?: string } } | null,
      }));
      const end = events.find(({ type }) => type === 'rotate');
      const stored = events.filter(({ type, data }) => type && type !== 'rotate' && data);
      after = end ? (end.data?.after ?? -1) : null;
      connections.push({
        seqs: stored.map(({ data }) => data!.seq),
        users: stored.filter(({ type }) => type === 'user.message').map(({ data }) => data!.payload!.text!.slice(0, 20)),
        after,
      });
      if (after === -1) throw new Error('A stream ended without its last event');
    }
    return connections;
  }, chat);
  expect(read.length, 'the chat needs more than one connection').toBeGreaterThan(2);
  const seqs = read.flatMap((connection) => connection.seqs);
  expect(seqs, 'each event once, in order').toEqual(seqs.map((_, i) => i + 1));
  expect(read.flatMap((connection) => connection.users)).toEqual(texts.map((text) => text.slice(0, 20)));
  for (const { seqs: part, after } of read.slice(0, -1)) expect(after).toBe(part.at(-1));

  // The page itself, from the start.
  const streams: number[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname === `/api/chat/sessions/${chat}/stream`) streams.push(Number(url.searchParams.get('after')));
  });
  await page.goto(`/chat?conversation=${chat}`);
  const thread = page.getByRole('region', { name: 'Chat with Madison' });
  await expect(thread.getByText(start(MESSAGES))).toBeVisible({ timeout: 60_000 });
  const shown = async () => (await thread.innerText()).match(/Message \d+ of \d+\./g);
  expect(await shown()).toEqual(texts.map((_, i) => start(i + 1)));
  expect(streams.slice(0, read.length), 'the page goes on from the last event of each part').toEqual([
    0,
    ...read.slice(0, -1).map(({ after }) => after),
  ]);
  await expect(page.getByText('Reconnecting to Madison')).toHaveCount(0);

  const box = page.getByRole('textbox', { name: 'Message Madison' });
  await box.fill('And one more question.');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(thread.getByText('And one more question.')).toHaveCount(1, { timeout: 60_000 });
  await expect(thread.getByText(KEY_MISSING)).toHaveCount(MESSAGES + 1, { timeout: 60_000 });
  await shot(page, 'long-chat');
});
