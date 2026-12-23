import { describe, expect, it } from 'vitest';

import { codexDeviceSignInSchema } from '../providers/agent-provider';

const waiting = {
  state: 'waiting',
  url: 'https://auth.openai.com/codex/device',
  code: 'AB12-CD345',
  expiresAt: '2026-12-20T23:00:00.000Z',
};

describe('the device login that the agent service reports', () => {
  it('takes OpenAI https links and a code, and keeps no other field', () => {
    expect(codexDeviceSignInSchema.parse(waiting)).toEqual(waiting);
    expect(codexDeviceSignInSchema.parse({ ...waiting, token: 'never' })).toEqual(waiting);
    expect(codexDeviceSignInSchema.parse({ state: 'signed_in', token: 'never' })).toEqual({ state: 'signed_in' });
    expect(codexDeviceSignInSchema.parse({ state: 'failed', reason: 'something new' })).toEqual({ state: 'failed', reason: 'ended' });
  });

  it('refuses a link that is not OpenAI https, and a code that is not a code', () => {
    for (const url of [
      'http://auth.openai.com/codex/device',
      'javascript:alert(1)',
      'https://auth.openai.com.evil.example/x',
      'https://a:b@auth.openai.com/x',
      'https://auth.openai.com:444/x',
    ])
      expect(codexDeviceSignInSchema.safeParse({ ...waiting, url }).success, url).toBe(false);
    for (const code of ['ab12-cd345', 'AB12CD345', 'AB12-CD345\nrm', '<b>AB12-CD345</b>'])
      expect(codexDeviceSignInSchema.safeParse({ ...waiting, code }).success, code).toBe(false);
  });
});
