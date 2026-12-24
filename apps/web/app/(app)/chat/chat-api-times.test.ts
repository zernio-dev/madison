import { afterEach, expect, it, vi } from 'vitest';

import { decideAdChange, sendMessage } from './chat-api';

afterEach(() => vi.unstubAllGlobals());

it("says the time of a refused turn in the person's own zone, not in UTC", async () => {
  const error = "You reached Madison's limit (60 chat turns per hour). It starts again at 2026-12-21 15:00 UTC.";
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
      /^You reached Madison's limit \(60 chat turns per hour\)\. It starts again (?:tomorrow |on \w{3} \d+ \w{3} )?at \d\d:\d\d\.$/,
    );
  }
});
