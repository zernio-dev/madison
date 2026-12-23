import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { logger } from '../../logger';
import { claudeSignInSchema } from '../agent-login';
import { cancelClaudeSignIn, readClaudeSignIn, startClaudeSignIn } from '../services/claude-sign-in-client';

const fetchMock = vi.fn<typeof fetch>();
const LINK = 'https://claude.com/cai/oauth/authorize?code=true&state=made-up-state';
const waiting = { state: 'waiting', url: LINK, expiresAt: '2026-12-22T15:00:00.000Z' };
let logged: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  fetchMock.mockReset().mockImplementation(async () => Response.json({ ok: true, signIn: waiting }));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('MADISON_CLAUDE_LOGIN_URL', 'http://claude-login:8789');
  vi.stubEnv('MADISON_AGENT_TOKEN', 'made-up-token');
  logged = vi.spyOn(logger, 'error').mockImplementation(() => undefined as never);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('the client of the login container', () => {
  it('calls the three routes with the token of the install', async () => {
    expect(await startClaudeSignIn()).toEqual(waiting);
    await readClaudeSignIn();
    await cancelClaudeSignIn();
    expect(fetchMock.mock.calls.map(([url, init]) => `${init?.method} ${String(url)}`)).toEqual([
      'POST http://claude-login:8789/sign-in',
      'GET http://claude-login:8789/sign-in',
      'POST http://claude-login:8789/sign-in/cancel',
    ]);
    expect(new Headers(fetchMock.mock.calls[0]![1]?.headers).get('authorization')).toBe('Bearer made-up-token');
  });

  it('says that the API key works when the container is not there', async () => {
    const said = /^The Claude login does not run in this Madison now\. Use an Anthropic API key\./;
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    await expect(startClaudeSignIn()).rejects.toMatchObject({ status: 503, message: expect.stringMatching(said) });
    fetchMock.mockResolvedValue(new Response('no', { status: 502 }));
    await expect(readClaudeSignIn()).rejects.toMatchObject({ status: 503, message: expect.stringMatching(said) });
    vi.stubEnv('MADISON_CLAUDE_LOGIN_URL', '');
    fetchMock.mockClear();
    await expect(startClaudeSignIn()).rejects.toMatchObject({ status: 503, message: expect.stringMatching(said) });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('gives the page no link that is not of Anthropic, and logs nothing of the answer', async () => {
    fetchMock.mockResolvedValue(Response.json({ signIn: { ...waiting, url: 'https://evil.example/?state=made-up-state' } }));
    await expect(startClaudeSignIn()).rejects.toMatchObject({ status: 503 });
    expect(JSON.stringify(logged.mock.calls)).not.toMatch(/evil|made-up-state/);
  });
});

describe('claudeSignInSchema', () => {
  it('takes only an https link of Anthropic', () => {
    const takes = (url: string) => claudeSignInSchema.safeParse({ ...waiting, url }).success;
    expect(takes(LINK)).toBe(true);
    expect(takes('https://claude.ai/oauth/authorize')).toBe(true);
    for (const wrong of [
      'http://claude.com/x',
      'javascript:alert(1)',
      'https://claude.com.example.com/x',
      'https://a:b@claude.com/x',
      'https://claude.com:8443/x',
      'not a link',
    ])
      expect(takes(wrong), wrong).toBe(false);
  });
});
