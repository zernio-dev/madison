import { afterEach, expect, it, vi } from 'vitest';

import { decideAdChange, sendMessage } from './chat-api';

afterEach(() => vi.unstubAllGlobals());

it("says the time of a refused turn in the person's own zone, not in UTC", async () => {
  const error = 'This workspace reached its limit of 60 messages an hour. It starts again at 2026-12-21 15:00 UTC.';
  vi.stubGlobal('fetch', async () => Response.json({ error }, { status: 429 }));
  for (const call of [
    () => sendMessage({ sessionId: 's1', messageId: 'm1', draft: { text: 'Hi', images: [] } as never }),
    () => decideAdChange({ changeId: 'c1', decision: 'approve' }),
  ]) {
    const message = await call().then(
      () => '',
      (problem: Error) => problem.message,
    );
    expect(message).toMatch(
      /^This workspace reached its limit of 60 messages an hour\. It starts again (?:tomorrow |on \w{3} \d+ \w{3} )?at \d\d:\d\d\.$/,
    );
  }
});
