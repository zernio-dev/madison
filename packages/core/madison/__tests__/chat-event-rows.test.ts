import { expect, it } from 'vitest';

import { fakeProviderError, fakeSecretsIn } from '@madison/errors/leaks';

import { toChatEvent } from '../chat/map-rows';

const row = (type: string, payload: Record<string, unknown>) =>
  toChatEvent({ seq: 1, sessionId: 's', ts: new Date(0), type, payload } as Parameters<typeof toChatEvent>[0]);

it('sends the browser no raw error of an older event, and every other event as it is', () => {
  const raw = fakeProviderError();
  for (const event of [
    row('error', { code: 'internal', message: raw }),
    row('turn.completed', { status: 'error', result: raw }),
    row('assistant.message', { messageId: 'm', content: [{ type: 'text', text: `API Error: 400 ${raw}` }] }),
  ])
    expect(fakeSecretsIn(JSON.stringify(event))).toEqual([]);
  expect(row('user.message', { text: raw }).payload).toEqual({ text: raw });
});
