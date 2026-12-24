// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ getJson: vi.fn(), left: vi.fn() }));
vi.mock('@/libs/auth/signed-out', () => ({ leaveWhenSignedOut: (response: Response) => void (response.status === 401 && api.left()) }));
vi.mock('../paged-list', () => ({ getJson: api.getJson }));
const ask = vi.fn<(url: string) => Promise<Response>>();

import { NoAnswerError } from '@/libs/timed-fetch';
import { openChatState } from './transcript';
import { useChatSession } from './use-chat-session';

class FakeStream extends EventTarget {
  static last: FakeStream;
  onopen: (() => void) | null = null;
  close = vi.fn();
  constructor(readonly url = '') {
    super();
    FakeStream.last = this;
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('EventSource', FakeStream);
  vi.stubGlobal('fetch', ask);
  ask.mockReset().mockImplementation(async () => Response.json({}));
  api.getJson.mockReset().mockResolvedValue({ session: { status: 'idle', model: null }, events: [] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const drop = () =>
  act(async () => {
    FakeStream.last.dispatchEvent(new Event('error'));
    await vi.advanceTimersByTimeAsync(0);
  });
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

it('says that Madison is away once the stream does not open again and again, and takes it back when it does', async () => {
  const { result } = renderHook(() => useChatSession('s1'));
  await wait(0);
  act(() => FakeStream.last.onopen?.());
  expect(result.current).toMatchObject({ connection: 'live', error: null });
  ask.mockRejectedValue(new TypeError('Failed to fetch'));
  for (const ms of [1000, 2000]) {
    await drop();
    expect(result.current).toMatchObject({ connection: 'reconnecting', error: null });
    await wait(ms);
  }
  await drop();
  expect(result.current).toMatchObject({
    connection: 'reconnecting',
    error: 'Madison does not answer. This chat goes on by itself when Madison is back.',
  });
  await wait(5000);
  act(() => FakeStream.last.onopen?.());
  expect(result.current).toMatchObject({ connection: 'live', error: null });
});

it('goes on at once from the last event when the server ends the stream, also after events that it does not know', async () => {
  const { result } = renderHook(() => useChatSession('s1'));
  await wait(0);
  act(() => FakeStream.last.onopen?.());
  const say = (type: string, data: object) =>
    act(() => void FakeStream.last.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) })));
  const ended = async (data: object) => {
    const stream = FakeStream.last;
    say('rotate', data);
    expect(stream.close).toHaveBeenCalled();
    expect(FakeStream.last).not.toBe(stream);
    expect(result.current).toMatchObject({ connection: 'live', error: null });
    return FakeStream.last.url;
  };
  say('session.status', {
    seq: 4,
    sessionId: 's1',
    ts: '2026-12-21T10:00:00.000Z',
    type: 'session.status',
    payload: { status: 'running' },
  });
  expect(await ended({})).toMatch(/after=4$/);
  expect(await ended({ after: 9 })).toMatch(/after=9$/);
  expect(await ended({ after: 2 })).toMatch(/after=9$/);
  expect(await ended({ after: 'all' })).toMatch(/after=9$/);
});

it('keeps the state and the time of a turn while the connection is lost, and goes on with what came meanwhile', async () => {
  const event = (seq: number, type: string, payload: object) => ({ seq, sessionId: 's1', ts: '2026-12-21T10:00:00.000Z', type, payload });
  const events = [event(1, 'user.message', { messageId: 'u1', text: 'Why?' }), event(2, 'session.status', { status: 'running' })];
  // The clock of this computer is a minute ahead of the server's.
  const now = new Date(Date.now() - 60_000).toISOString();
  api.getJson.mockResolvedValue({ session: { status: 'running', model: null }, events, now });
  const { result } = renderHook(() => useChatSession('s1'));
  await wait(0);
  act(() => FakeStream.last.onopen?.());
  expect(result.current.clockAhead).toBe(60_000);
  const state = () => openChatState({ ...result.current, sending: false });
  const { time } = result.current.transcript;
  expect(time?.since).toBe(Date.parse('2026-12-21T10:00:00.000Z'));
  await drop();
  expect(result.current.connection).toBe('reconnecting');
  expect(state()).toBe('working');
  expect(result.current.transcript.time).toEqual(time);
  await wait(1000);
  act(() => FakeStream.last.onopen?.());
  const ended = event(3, 'turn.completed', { status: 'interrupted' });
  act(() => void FakeStream.last.dispatchEvent(new MessageEvent('turn.completed', { data: JSON.stringify(ended) })));
  const idle = event(4, 'session.status', { status: 'idle' });
  act(() => void FakeStream.last.dispatchEvent(new MessageEvent('session.status', { data: JSON.stringify(idle) })));
  expect(state()).toBe('stopped');
});

it('opens a chat again whose history did not load', async () => {
  api.getJson.mockRejectedValueOnce(new Error('Madison does not answer right now. Try again in a minute.'));
  const { result } = renderHook(() => useChatSession('s1'));
  await wait(0);
  expect(result.current).toMatchObject({ connection: 'failed', error: 'Madison does not answer right now. Try again in a minute.' });
  act(() => result.current.reload());
  await wait(0);
  act(() => FakeStream.last.onopen?.());
  expect(result.current).toMatchObject({ connection: 'live', error: null });
});

it('asks for the history again by itself after a dropped connection, and tells the person when it stays away', async () => {
  const dropped = new NoAnswerError('The connection to Madison dropped. Try again.', false, null);
  api.getJson.mockRejectedValueOnce(dropped);
  const { result } = renderHook(() => useChatSession('s1'));
  await wait(0);
  expect(result.current).toMatchObject({ connection: 'loading', error: null });
  await wait(1000);
  act(() => FakeStream.last.onopen?.());
  expect(result.current).toMatchObject({ connection: 'live', error: null });
  cleanup();

  api.getJson.mockReset().mockRejectedValue(dropped);
  const away = renderHook(() => useChatSession('s2'));
  await wait(7999);
  expect(away.result.current).toMatchObject({ connection: 'loading', error: null });
  await wait(1);
  expect(away.result.current).toMatchObject({ connection: 'failed', error: 'The connection to Madison dropped. Try again.' });
  await wait(60_000);
  expect(api.getJson).toHaveBeenCalledTimes(4);
  // The network is back.
  api.getJson.mockResolvedValue({ session: { status: 'idle', model: null }, events: [] });
  act(() => void window.dispatchEvent(new Event('online')));
  await wait(0);
  act(() => FakeStream.last.onopen?.());
  expect(away.result.current).toMatchObject({ connection: 'live', error: null });
  cleanup();

  // A chat that was left is not asked for again.
  api.getJson.mockReset().mockRejectedValue(dropped);
  const left = renderHook(() => useChatSession('s3'));
  await wait(0);
  left.unmount();
  await wait(60_000);
  expect(api.getJson).toHaveBeenCalledTimes(1);
});

it('reads the next chat once when the network is back after one that did not load', async () => {
  api.getJson.mockRejectedValue(new NoAnswerError('The connection to Madison dropped. Try again.', false, null));
  const { result, rerender } = renderHook(({ id }) => useChatSession(id), { initialProps: { id: 's1' } });
  await wait(8000);
  expect(result.current.connection).toBe('failed');
  api.getJson.mockReset().mockResolvedValue({ session: { status: 'idle', model: null }, events: [] });
  rerender({ id: 's2' });
  await wait(0);
  act(() => FakeStream.last.onopen?.());
  act(() => void window.dispatchEvent(new Event('online')));
  await wait(0);
  expect(result.current.connection).toBe('live');
  expect(api.getJson).toHaveBeenCalledTimes(1);
});

it('does not ask a slow Madison again by itself', async () => {
  api.getJson.mockRejectedValue(new NoAnswerError('Madison did not answer in time. Try again.', true, null));
  const { result } = renderHook(() => useChatSession('s1'));
  await wait(60_000);
  expect(result.current).toMatchObject({ connection: 'failed', error: 'Madison did not answer in time. Try again.' });
  expect(api.getJson).toHaveBeenCalledTimes(1);
});

it('shows no error while Madison answers and only the stream is closed', async () => {
  const { result } = renderHook(() => useChatSession('s1'));
  await wait(0);
  for (const ms of [1000, 2000, 5000]) {
    await drop();
    await wait(ms);
  }
  expect(ask.mock.calls.slice(-2).map(([url]) => url)).toEqual(['/api/chat/sessions/s1?limit=1', '/api/chat/sessions/s1/stream?after=0']);
  expect(result.current).toMatchObject({ connection: 'reconnecting', error: null });
});

it('says that too many chats are open, and goes on by itself when there is room', async () => {
  const words = 'You have too many chats open in Madison. Close some of them, and this chat goes on by itself.';
  ask.mockImplementation(async (url) => (url.includes('/stream') ? Response.json({ error: words }, { status: 429 }) : Response.json({})));
  const { result } = renderHook(() => useChatSession('s1'));
  await wait(0);
  for (const ms of [1000, 2000]) {
    await drop();
    await wait(ms);
  }
  await drop();
  await wait(0);
  expect(result.current).toMatchObject({ connection: 'reconnecting', error: words });
  await wait(5000);
  act(() => FakeStream.last.onopen?.());
  expect(result.current).toMatchObject({ connection: 'live', error: null });
});

it('ends the tries for a chat that is deleted meanwhile, and never says that Madison is away', async () => {
  const { result } = renderHook(() => useChatSession('s1'));
  await wait(0);
  ask.mockImplementation(async () => Response.json({ error: 'This conversation is not here any more.' }, { status: 404 }));
  for (const ms of [1000, 2000]) {
    await drop();
    await wait(ms);
  }
  await drop();
  const last = FakeStream.last;
  expect(result.current).toMatchObject({ connection: 'failed', error: 'This conversation is not here any more.' });
  await wait(60_000);
  expect(FakeStream.last).toBe(last);
});

it('stays live when an old question fails after the stream opened', async () => {
  const { result } = renderHook(() => useChatSession('s1'));
  await wait(0);
  let fail = (_error: Error) => {};
  ask.mockImplementation(() => new Promise((_resolve, reject) => (fail = reject)));
  for (const ms of [1000, 2000, 5000]) {
    await drop();
    await wait(ms);
  }
  act(() => FakeStream.last.onopen?.());
  fail(new TypeError('Failed to fetch'));
  await wait(0);
  expect(result.current).toMatchObject({ connection: 'live', error: null });
});

it('drops the answer of an old question when a newer one is out', async () => {
  const { result } = renderHook(() => useChatSession('s1'));
  await wait(0);
  let fail = (_error: Error) => {};
  ask.mockImplementation(() => new Promise((_resolve, reject) => (fail = reject)));
  for (const ms of [1000, 2000, 5000]) {
    await drop();
    await wait(ms);
  }
  act(() => FakeStream.last.onopen?.());
  // The stream drops again as often as before, and this time Madison answers.
  ask.mockImplementation(async () => Response.json({}));
  await drop();
  await wait(1000);
  await drop();
  await wait(2000);
  await drop();
  fail(new TypeError('Failed to fetch'));
  await wait(0);
  expect(result.current).toMatchObject({ connection: 'reconnecting', error: null });
});

it('takes a logged-out person to the login page', async () => {
  api.left.mockReset();
  renderHook(() => useChatSession('s1'));
  await wait(0);
  ask.mockImplementation(async () => Response.json({ error: 'Log in first' }, { status: 401 }));
  for (const ms of [1000, 2000, 0]) {
    await drop();
    await wait(ms);
  }
  expect(api.left).toHaveBeenCalledOnce();
});

it('goes on after a refusal that is not of Madison, such as a page of a firewall', async () => {
  const { result } = renderHook(() => useChatSession('s1'));
  await wait(0);
  ask.mockImplementation(async () => new Response('<h1>403 Forbidden</h1>', { status: 403 }));
  for (const ms of [1000, 2000]) {
    await drop();
    await wait(ms);
  }
  await drop();
  const third = FakeStream.last;
  await wait(5000);
  // It tried again.
  expect(FakeStream.last).not.toBe(third);
  expect(result.current.connection).toBe('reconnecting');
});
