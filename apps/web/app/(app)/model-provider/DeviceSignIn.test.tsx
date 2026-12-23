// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEVICE_POLL_MS, DeviceSignIn } from './DeviceSignIn';
import type { ModelStatus } from './model-api';

const DEVICE = '/api/setup/model/codex-login/device';
const fetchMock = vi.fn<typeof fetch>();
const waiting = {
  state: 'waiting',
  url: 'https://auth.openai.com/codex/device',
  code: 'AB12-CD345',
  expiresAt: '2026-12-20T23:00:00.000Z',
};
const model = (codexLogin: string) =>
  ({ codexLogin, codexSignIn: 'CODEX_HOME=/d/codex codex login --device-auth' }) as unknown as ModelStatus;

/** What the agent says, in order: the next GET gets the next one. */
let reads: unknown[];
let start: unknown;
const calls = (url: string, method: string) =>
  fetchMock.mock.calls.filter(([to, init]) => String(to) === url && (init?.method ?? 'GET') === method);

beforeEach(() => {
  reads = [{ signIn: { state: 'idle' } }];
  start = { signIn: waiting };
  fetchMock.mockReset().mockImplementation(async (url, init) => {
    const to = String(url);
    if (to === DEVICE && init?.method === 'POST') return Response.json(start);
    if (to === `${DEVICE}/cancel`) return Response.json({ signIn: { state: 'idle' } });
    if (to === DEVICE) return Response.json(reads.length > 1 ? reads.shift() : reads[0]);
    return Response.json({});
  });
  vi.stubGlobal('fetch', fetchMock);
  Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => undefined) } });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the ChatGPT login button', () => {
  it('starts the login, shows the link and the code, copies the code, and says logged in when Codex is', async () => {
    const onChange = vi.fn();
    render(<DeviceSignIn model={model('none')} onChange={onChange} />);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Log in with ChatGPT' }));

    const link = await screen.findByRole('link', { name: /auth\.openai\.com\/codex\/device/ });
    expect(link.getAttribute('href')).toBe('https://auth.openai.com/codex/device');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(screen.getByLabelText('One-time code').textContent).toBe('AB12-CD345');
    fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('AB12-CD345');
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Log in with ChatGPT' })).toBeNull();
    expect(calls(DEVICE, 'POST')).toHaveLength(1);

    // It asks by itself, and stops asking once signed in.
    reads = [{ signIn: waiting }, { signIn: { state: 'signed_in' }, model: model('chatgpt') }];
    await act(async () => void (await vi.advanceTimersByTimeAsync(DEVICE_POLL_MS)));
    expect(screen.getByLabelText('One-time code')).toBeTruthy();
    await act(async () => void (await vi.advanceTimersByTimeAsync(DEVICE_POLL_MS)));
    expect(await screen.findByText('Logged in with ChatGPT.')).toBeTruthy();
    expect(onChange).toHaveBeenCalledWith(model('chatgpt'));
    const asked = calls(DEVICE, 'GET').length;
    await act(async () => void (await vi.advanceTimersByTimeAsync(DEVICE_POLL_MS * 3)));
    expect(calls(DEVICE, 'GET')).toHaveLength(asked);
  });

  it('says that Madison does not answer while it asks, and goes on when it does', async () => {
    reads = [{ signIn: waiting }];
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<DeviceSignIn model={model('none')} onChange={vi.fn()} />);
    await screen.findByText(/Waiting for you to finish/);
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await act(async () => void (await vi.advanceTimersByTimeAsync(DEVICE_POLL_MS)));
    expect(screen.getByText('Madison does not answer now. This page asks again by itself.')).toBeTruthy();
    expect(screen.getByLabelText('One-time code')).toBeTruthy();
    await act(async () => void (await vi.advanceTimersByTimeAsync(DEVICE_POLL_MS)));
    expect(screen.getByText(/Waiting for you to finish/)).toBeTruthy();
  });

  it('cancels, and shows the button again', async () => {
    reads = [{ signIn: waiting }];
    render(<DeviceSignIn model={model('none')} onChange={vi.fn()} />);
    // A sign-in that runs already shows its code again.
    expect(await screen.findByLabelText('One-time code')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('button', { name: 'Log in with ChatGPT' })).toBeTruthy();
    expect(calls(`${DEVICE}/cancel`, 'POST')).toHaveLength(1);
    expect(screen.queryByLabelText('One-time code')).toBeNull();
  });

  it('says why a login failed, and keeps the button for another try', async () => {
    start = { signIn: { state: 'failed', reason: 'expired' } };
    render(<DeviceSignIn model={model('none')} onChange={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Log in with ChatGPT' }));
    expect(await screen.findByText('The code ran out. Try again to get a new one.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Log in with ChatGPT' })).toBeTruthy();
  });

  it('shows an error of the page, and an old result is not news', async () => {
    reads = [{ signIn: { state: 'failed', reason: 'ended' } }];
    fetchMock.mockImplementation(async (url, init) => {
      if (String(url) === DEVICE && init?.method === 'POST')
        return Response.json({ message: 'Make this change from the Settings page of Madison' }, { status: 403 });
      return Response.json(reads[0]);
    });
    render(<DeviceSignIn model={model('chatgpt')} onChange={vi.fn()} />);
    const again = await screen.findByRole('button', { name: 'Log in again' });
    expect(screen.queryByText('The login did not finish, or its code ran out. Try again.')).toBeNull();
    fireEvent.click(again);
    expect(await screen.findByText('Make this change from the Settings page of Madison')).toBeTruthy();
  });

  it('an expired ChatGPT login (refused): says so in one line, with the button to log in', async () => {
    render(<DeviceSignIn model={model('refused')} onChange={vi.fn()} />);
    expect(await screen.findByText('Your ChatGPT login has expired. Log in again.')).toBeTruthy();
    expect(screen.getByText('Login expired')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Log in with ChatGPT' })).toBeTruthy();
    cleanup();
    render(<DeviceSignIn model={model('chatgpt')} onChange={vi.fn()} />);
    await screen.findByText('Logged in with ChatGPT');
    expect(screen.queryByText(/login has expired/)).toBeNull();
  });

  it('a refused key of codex login (refused, api_key): a key refused, never an expired ChatGPT login (ZERNIO-4989)', async () => {
    render(<DeviceSignIn model={{ ...model('refused'), codexLoginRefused: 'api_key' }} onChange={vi.fn()} />);
    expect(await screen.findByText(/OpenAI refused the API key that Codex logged in with \(codex login\)/)).toBeTruthy();
    expect(screen.getByText('Key refused')).toBeTruthy();
    expect(screen.queryByText(/login has expired/)).toBeNull();
  });

  it('offers only the other ways when the agent service has no button', async () => {
    reads = [{ signIn: null }];
    render(<DeviceSignIn model={model('none')} onChange={vi.fn()} />);
    expect(await screen.findByText(/cannot start the login from the page now/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Log in with ChatGPT' })).toBeNull();
    expect(screen.getByText('CODEX_HOME=/d/codex codex login --device-auth').tagName).toBe('CODE');
  });
});
