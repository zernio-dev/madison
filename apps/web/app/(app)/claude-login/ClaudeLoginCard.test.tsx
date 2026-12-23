// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentLogin } from '@madison/core/madison/agent-login';

import { CLAUDE_LOGIN_KEY, SIGN_IN_CHECK_MS, SIGN_IN_LOOK_MS } from './claude-login-api';
import { ClaudeLoginCard } from './ClaudeLoginCard';

const COMMAND = '/srv/madison/scripts/setup --claude-login';
const fetchMock = vi.fn<typeof fetch>();
const login = (over: Partial<AgentLogin> = {}): AgentLogin => ({
  state: 'needed',
  setup: 'docker',
  kind: null,
  setting: null,
  loginSource: null,
  ...over,
});
/** What the agent says now. `null`: it does not answer. */
let now: AgentLogin | null;
const asked = (method: string) =>
  fetchMock.mock.calls.filter(
    ([url, init]) => /^\/api\/claude-login(\?of=claude)?$/.test(String(url)) && (init?.method ?? 'GET') === method,
  ).length;
const show = (props: Parameters<typeof ClaudeLoginCard>[0], client = new QueryClient()) =>
  render(
    <QueryClientProvider client={client}>
      <ClaudeLoginCard {...props} />
    </QueryClientProvider>,
  );
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  now = login();
  fetchMock.mockReset().mockImplementation(async (url) => {
    if (String(url).endsWith('/api-key')) return Response.json({ key: { source: 'none', last4: null, canStore: true, inSettings: false } });
    if (!now) return Response.json({ message: 'madison-agentd is unreachable' }, { status: 502 });
    return Response.json({ login: now, command: now.setup === 'docker' ? COMMAND : 'claude auth login' });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('ClaudeLoginCard', () => {
  it.each([
    ['no login', login()],
    ['a login that has ended', login({ kind: 'login' })],
    ['a saved key that Claude refuses', login({ kind: 'api_key', setting: 'ANTHROPIC_API_KEY', loginSource: 'app' })],
  ])('in Docker with %s, has the key field and the login of a subscription, and no command', async (_name, needed) => {
    now = needed;
    show({ login: needed });
    expect(await screen.findByLabelText('Anthropic API key', { selector: 'input' })).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Use your Claude subscription' })).toBeTruthy();
    expect(screen.queryByText(COMMAND)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it.each([
    [
      'claude auth login',
      'Run this in a terminal on the computer where Madison runs, as the user that runs Claude Code. This page goes on by itself.',
    ],
    // No folder in the command: a folder name that a shell can misread, or a .env from before.
    [
      'scripts/setup --claude-login',
      "Run this in Madison's folder, in a terminal on the computer where Madison runs. This page goes on by itself.",
    ],
  ])('says where %s runs', async (command, line) => {
    const needed = login(command.startsWith('claude') ? { setup: 'computer' } : { kind: 'token', loginSource: 'settings' });
    fetchMock.mockImplementation(async () => Response.json({ login: needed, command }));
    show({ login: needed });
    expect(await screen.findByText(command)).toBeTruthy();
    expect(screen.getByText(line)).toBeTruthy();
  });

  it('goes on once by itself when the login works, also while the agent starts again in between', async () => {
    const onSignedIn = vi.fn();
    show({ login: login(), onSignedIn });
    await screen.findByLabelText('Anthropic API key', { selector: 'input' });
    await pass(SIGN_IN_LOOK_MS);
    now = null;
    await pass(SIGN_IN_LOOK_MS * 2);
    expect(onSignedIn).not.toHaveBeenCalled();
    now = login({ state: 'ok', kind: 'login', proven: true });
    await pass(SIGN_IN_LOOK_MS);
    expect(onSignedIn).toHaveBeenCalledTimes(1);
    expect(onSignedIn).toHaveBeenCalledWith({ auto: true });
    await pass(SIGN_IN_LOOK_MS * 3);
    expect(onSignedIn).toHaveBeenCalledTimes(1);
    expect(asked('POST')).toBe(0);
  });

  it('sends nothing by itself for a login that Claude has not answered with, and goes on once it has', async () => {
    const onSignedIn = vi.fn();
    show({ login: login(), onSignedIn });
    await screen.findByLabelText('Anthropic API key', { selector: 'input' });
    // As a service that has just started: `auth status` says the same of a login that Claude refuses.
    now = login({ state: 'ok', kind: 'login', proven: false });
    await pass(SIGN_IN_LOOK_MS * 2);
    expect(onSignedIn).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Send again' })).toBeTruthy();
    now = login({ state: 'needed', kind: 'login', proven: false });
    await pass(SIGN_IN_LOOK_MS);
    expect(onSignedIn).not.toHaveBeenCalled();
    now = login({ state: 'ok', kind: 'login', proven: true });
    await pass(SIGN_IN_LOOK_MS);
    expect(onSignedIn).toHaveBeenCalledTimes(1);
  });

  it('without Docker, has the agent check its login while the card is open', async () => {
    const onSignedIn = vi.fn();
    const needed = login({ setup: 'computer', loginSource: undefined });
    now = needed;
    show({ login: needed, onSignedIn });
    expect(await screen.findByText('claude auth login')).toBeTruthy();
    expect(screen.queryByLabelText('Anthropic API key', { selector: 'input' })).toBeNull();
    await pass(SIGN_IN_CHECK_MS.computer);
    expect(asked('POST')).toBe(1);
    now = { ...needed, state: 'ok', kind: 'login', proven: true };
    await pass(SIGN_IN_CHECK_MS.computer);
    expect(onSignedIn).toHaveBeenCalledTimes(1);
  });

  it('in Docker, has the agent look again after a check with no clear answer', async () => {
    show({ login: login({ kind: 'login' }) });
    await screen.findByLabelText('Anthropic API key', { selector: 'input' });
    await pass(SIGN_IN_CHECK_MS.docker + 1_000);
    expect(asked('POST')).toBe(1);
  });

  it('has the agent look again when it does not know its login', async () => {
    now = login({ state: 'unknown', setup: 'computer' });
    show({ login: login({ setup: 'computer' }) });
    await pass(SIGN_IN_CHECK_MS.computer + 1_000);
    expect(asked('POST')).toBe(1);
  });

  it('asks for the login of Claude itself, which a chat of Claude needs also on another provider', async () => {
    show({ login: login() });
    await screen.findByLabelText('Anthropic API key', { selector: 'input' });
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toContain('/api/claude-login?of=claude');
  });

  it('sends nothing by itself when the login works already: an old failure after a reload has Send again', async () => {
    const onSignedIn = vi.fn();
    now = login({ state: 'ok', kind: 'login' });
    show({ login: login(), onSignedIn });
    fireEvent.click(await screen.findByRole('button', { name: 'Send again' }));
    expect(onSignedIn).toHaveBeenCalledTimes(1);
    expect(onSignedIn).toHaveBeenCalledWith({ auto: false });
    await pass(SIGN_IN_LOOK_MS * 2);
    expect(onSignedIn).toHaveBeenCalledTimes(1);
  });

  it('does not take what the page knew before the failure for a login that works', async () => {
    const client = new QueryClient();
    // As the hook of another card of this tab left it.
    client.setQueryData(
      ['madison', 'claude-login', 'watch'],
      { login: login({ state: 'ok' }), command: COMMAND },
      { updatedAt: Date.now() - 1_000 },
    );
    expect(CLAUDE_LOGIN_KEY).toEqual(['madison', 'claude-login']);
    const onSignedIn = vi.fn();
    show({ login: login(), onSignedIn }, client);
    expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
    await screen.findByLabelText('Anthropic API key', { selector: 'input' });
    await pass(SIGN_IN_LOOK_MS);
    expect(onSignedIn).not.toHaveBeenCalled();
  });

  it('shows an older failure without steps or a button, and asks nothing', async () => {
    show({ login: login(), past: true });
    await pass(SIGN_IN_LOOK_MS * 2);
    expect(screen.queryByRole('button')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
