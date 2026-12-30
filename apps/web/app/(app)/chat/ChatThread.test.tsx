// @vitest-environment jsdom
import type { ComponentProps, ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatEvent } from '@madison/core/madison';
import { messageRefusal, pausedText } from '@madison/errors/paused';
import { applyEvent, emptyTranscript, openChatState } from './transcript';

// The scroll container and the token renderer are not what these tests are about.
vi.mock('@/components/ai-elements/conversation', () => ({
  Conversation: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ConversationContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ConversationEmptyState: () => null,
  ConversationScrollButton: () => null,
}));
vi.mock('./CatalogMenu', () => ({ CatalogText: ({ text }: { text: string }) => <p>{text}</p> }));

import { ChatThread, type MessageEdit } from './ChatThread';

/** The thread with its state, as MadisonChat gives it. */
const Thread = (props: Omit<ComponentProps<typeof ChatThread>, 'state'>) => (
  <ChatThread
    {...props}
    state={openChatState({ transcript: props.transcript, sending: props.outgoing !== null, liveSince: props.liveSince })}
  />
);

afterEach(cleanup);

const SESSION_ID = '65f0000000000000000000ab';
const stored = (seq: number, type: string, payload: Record<string, unknown>): ChatEvent => ({
  seq,
  sessionId: SESSION_ID,
  ts: '2026-12-07T10:00:00.000Z',
  type,
  payload,
});
const transcript = [
  stored(1, 'user.message', { messageId: 'u1', text: 'Check spend', images: [], userEmail: 'staff@example.com' }),
  stored(2, 'assistant.message', { messageId: 'a1', content: [{ type: 'text', text: 'Spend is flat.' }] }),
  stored(3, 'turn.completed', { status: 'success', result: 'Spend is flat.', durationMs: 10, costUsd: 0 }),
].reduce(applyEvent, emptyTranscript({ status: 'idle', permissionMode: 'default' }));

const show = (edit: MessageEdit | null, outgoing: { messageId: string; text: string } | null = null) =>
  render(
    <Thread
      transcript={transcript}
      loading={false}
      liveSince={3}
      outgoing={outgoing ? { ...outgoing, images: [], planMode: false } : null}
      respondingTo={null}
      onRespond={vi.fn()}
      edit={edit}
    />,
  );

it('names on the card of a change the person that the call acts for: the one the card says, else who sent the last message', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ error: 'x' }, { status: 500 })),
  );
  const input = { routineId: '65f0000000000000000000d1', prompt: 'Report CPA' };
  const card = { requestId: 'r1', kind: 'permission', toolUseId: 'r1', toolName: 'mcp__madison__edit_routine', input };
  try {
    for (const [actsFor, person] of [
      ['colleague@example.com', 'colleague@example.com'],
      [undefined, 'staff@example.com'],
    ]) {
      const events = [stored(4, 'request.opened', { ...card, actsFor })];
      render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <Thread
            transcript={events.reduce(applyEvent, transcript)}
            loading={false}
            liveSince={3}
            outgoing={null}
            respondingTo={null}
            onRespond={vi.fn()}
          />
        </QueryClientProvider>,
      );
      expect(await screen.findByText(`After this change it runs for ${person}, who asked for it.`)).toBeTruthy();
      cleanup();
    }
    // Null: the call acts for nobody, so the card names nobody.
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <Thread
          transcript={applyEvent(transcript, stored(4, 'request.opened', { ...card, actsFor: null }))}
          loading={false}
          liveSince={3}
          outgoing={null}
          respondingTo={null}
          onRespond={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('button', { name: 'Allow' })).toBeTruthy();
    expect(screen.queryByText(/it runs for staff@example.com/)).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('says that a conversation did not load, and never shows it as a new one', () => {
  const reload = vi.fn();
  render(
    <Thread
      transcript={emptyTranscript({ status: 'idle', permissionMode: 'default' })}
      loading={false}
      onReload={reload}
      liveSince={0}
      outgoing={null}
      respondingTo={null}
      onRespond={vi.fn()}
    />,
  );
  expect(screen.queryByText('Start a conversation with Madison')).toBeNull();
  screen.getByText('This conversation did not load');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(reload).toHaveBeenCalledOnce();
});

it('keeps a message on its way on screen when the conversation did not load, with a button and not as one that is still being sent', () => {
  const reload = vi.fn();
  render(
    <Thread
      transcript={emptyTranscript({ status: 'idle', permissionMode: 'default' })}
      loading={false}
      onReload={reload}
      liveSince={0}
      outgoing={{ messageId: 'm1', text: 'Pause it', images: [], planMode: false }}
      respondingTo={null}
      onRespond={vi.fn()}
    />,
  );
  screen.getByText('Pause it');
  expect(screen.queryByText('Working')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(reload).toHaveBeenCalledOnce();
});

describe('ChatThread message edit', () => {
  it('opens a sent message for editing and saves it under its own id', async () => {
    const save = vi.fn(async () => true);
    show({ allowed: true, save });
    fireEvent.click(screen.getByRole('button', { name: 'Edit message' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Message text' }), { target: { value: 'Check Meta spend' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save and send' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith('u1', 'Check Meta spend'));
  });
  it('offers no edit while Madison answers or a message waits to go out', () => {
    show({ allowed: false, save: vi.fn() });
    expect(screen.queryByRole('button', { name: 'Edit message' })).toBeNull();
  });
  it('offers no edit on the message this tab is still sending', () => {
    show({ allowed: true, save: vi.fn() }, { messageId: 'u2', text: 'And Google?' });
    expect(screen.getAllByRole('button', { name: 'Edit message' })).toHaveLength(1);
  });
});

describe('ChatThread images', () => {
  const withImages = (images: Record<string, unknown>[]) =>
    render(
      <Thread
        transcript={[stored(1, 'user.message', { messageId: 'u1', text: 'See', images, userEmail: 'staff@example.com' })].reduce(
          applyEvent,
          emptyTranscript({ status: 'idle', permissionMode: 'default' }),
        )}
        loading={false}
        liveSince={1}
        outgoing={null}
        respondingTo={null}
        onRespond={vi.fn()}
        sessionId={SESSION_ID}
      />,
    );
  it('shows an image that this install kept from the signed-in route of its chat, after a reload too', () => {
    const { container } = withImages([{ mediaType: 'image/png', bytes: 2048, stored: true }]);
    expect(container.querySelector('img')?.getAttribute('src')).toBe(`/api/chat/sessions/${SESSION_ID}/images/u1/0`);
  });
  it('shows only the type and the size of an image that was not kept', () => {
    const { container } = withImages([{ mediaType: 'image/png', bytes: 2048 }]);
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText('Image attached (PNG, 2 KB)')).toBeTruthy();
  });
});

describe('the line of a chat that works', () => {
  const START = Date.parse('2026-12-07T10:00:00.000Z');
  const thread = (events: ChatEvent[], props: Partial<ComponentProps<typeof ChatThread>> = {}) => (
    <Thread
      transcript={events.reduce(applyEvent, emptyTranscript({ status: 'idle', permissionMode: 'default' }))}
      loading={false}
      liveSince={0}
      outgoing={null}
      respondingTo={null}
      onRespond={vi.fn()}
      {...props}
    />
  );
  const asked = stored(1, 'user.message', { messageId: 'u1', text: 'Check spend', images: [], userEmail: 'staff@example.com' });
  const running = stored(2, 'session.status', { status: 'running' });
  const uses = (seq: number, id: string, name: string) =>
    stored(seq, 'assistant.message', { messageId: `a${seq}`, content: [{ type: 'tool_use', id, name, input: { command: 'cat /srv/x' } }] });
  const done = (seq: number, id: string) => stored(seq, 'tool.result', { toolUseId: id, content: 'ok' });
  const line = () => screen.getByRole('status').textContent;
  beforeEach(() => void vi.useFakeTimers({ now: START + 65_000 }));
  afterEach(() => void vi.useRealTimers());

  it('goes on with the time of the turn after a reload, and counts each second', () => {
    render(thread([asked, running], { liveSince: 2 }));
    expect(line()).toBe('Working1:05');
    act(() => void vi.advanceTimersByTime(3000));
    expect(line()).toBe('Working1:08');
  });
  it('counts by the clock of the server when the one of the computer is wrong', () => {
    render(thread([asked, running], { clockAhead: 60_000 }));
    expect(line()).toBe('Working0:05');
  });
  it('is there from the click, and has its time as soon as the message is stored', () => {
    const outgoing = { messageId: 'u1', text: 'Check spend', images: [], planMode: false };
    const view = render(thread([], { outgoing }));
    expect(line()).toBe('Working');
    view.rerender(thread([{ ...asked, ts: new Date(START + 65_000).toISOString() }]));
    expect(line()).toBe('Working0:00');
  });
  it('never shows the step of another chat', () => {
    const view = render(thread([asked, running, uses(3, 't1', 'mcp__madison__list_routines')], { sessionId: 'chat-1' }));
    expect(line()).toContain('Reading your routines');
    view.rerender(thread([asked, running], { sessionId: 'chat-2' }));
    expect(line()).toBe('Working1:05');
  });
  it('keeps a step for a moment, so that a quick one does not flash past', () => {
    const view = render(thread([asked, running]));
    const go = (events: ChatEvent[], ms: number) => {
      view.rerender(thread([asked, running, ...events]));
      act(() => void vi.advanceTimersByTime(ms));
    };
    go([uses(3, 't1', 'WebSearch')], 10);
    expect(line()).toContain('Searching the web');
    go([uses(3, 't1', 'WebSearch'), done(4, 't1')], 1000);
    expect(line()).toContain('Searching the web');
    go([uses(3, 't1', 'WebSearch'), done(4, 't1'), uses(5, 't2', 'Read')], 600);
    expect(line()).toContain('Reading a file');
    // A command has no plain words: the line says that it works, and nothing of the command.
    go([uses(3, 't1', 'WebSearch'), done(4, 't1'), uses(5, 't2', 'Read'), done(6, 't2'), uses(7, 't3', 'Bash')], 1600);
    expect(line()).toMatch(/^Working1:\d\d$/);
  });
  it('says the place in the line, and after a while why', () => {
    const place = (seq: number, position: number) => stored(seq, 'session.status', { status: 'queued', position });
    const view = render(thread([asked, place(2, 2)], { cloud: true }));
    expect(line()).toContain('Number 2 in line');
    act(() => void vi.advanceTimersByTime(16_000));
    expect(line()).toMatch(/This one starts by itself when one of them ends\./);
    view.rerender(thread([asked, place(2, 2), stored(3, 'session.status', { status: 'running' })], { cloud: true }));
    act(() => void vi.advanceTimersByTime(2000));
    expect(line()).toMatch(/^Working1:\d\d$/);
  });
  it('gives way to "Waiting for you" when a question is open, also while background work goes on', () => {
    const background = stored(3, 'session.subagents', {
      tasks: [{ taskId: 'a', description: 'Write a', status: 'running', background: true }],
      replyDone: true,
    });
    const question = stored(4, 'request.opened', { requestId: 'q1', kind: 'question', toolUseId: 't1', questions: [] });
    render(
      <QueryClientProvider client={new QueryClient()}>
        {thread([asked, running, background, question, stored(5, 'session.status', { status: 'waiting' })])}
      </QueryClientProvider>,
    );
    expect(screen.getByText('Waiting for you')).toBeTruthy();
    expect(screen.queryByText('Working')).toBeNull();
    expect(screen.getByRole('region', { name: 'Subagents' })).toBeTruthy();
  });
  it('ends with nothing when the turn is done, and with "Stopped" when a person stopped it', () => {
    const end = (status: string) => [
      stored(3, 'turn.completed', { status, result: null, durationMs: 10, costUsd: 0 }),
      stored(4, 'session.status', { status: 'idle' }),
    ];
    render(thread([asked, running, ...end('success')]));
    expect(screen.queryByText(/Working|Stopped|Failed/)).toBeNull();
    cleanup();
    render(thread([asked, running, ...end('interrupted')]));
    expect(screen.getByText('Stopped')).toBeTruthy();
    expect(screen.queryByText(/Working|Failed/)).toBeNull();
  });
});

describe('ChatThread with a missing Claude login', () => {
  const login = { state: 'needed', setup: 'computer', kind: null, setting: null };
  const failure = (seq: number, messageId: string) => [
    stored(seq, 'user.message', { messageId, text: 'Check spend', images: [], userEmail: 'staff@example.com' }),
    stored(seq + 1, 'error', { code: 'login_needed', message: 'RAW ERROR', login }),
    stored(seq + 2, 'turn.completed', { status: 'error', result: null, durationMs: 10, costUsd: 0 }),
  ];
  it('shows the login card in place of the error, with steps only on the newest', () => {
    const events = [...failure(1, 'u1'), ...failure(4, 'u2')];
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Thread
          transcript={events.reduce(applyEvent, emptyTranscript({ status: 'idle', permissionMode: 'default' }))}
          loading={false}
          liveSince={0}
          outgoing={null}
          respondingTo={null}
          onRespond={vi.fn()}
          onSignedIn={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(screen.getAllByRole('group', { name: 'Log in to Claude' })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByText(/RAW ERROR/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('ChatThread with a failed turn', () => {
  const showEvents = (events: ChatEvent[], props: Partial<ComponentProps<typeof Thread>> = {}) =>
    render(
      <Thread
        {...props}
        transcript={events.reduce(applyEvent, emptyTranscript({ status: 'idle', permissionMode: 'default' }))}
        loading={false}
        liveSince={0}
        outgoing={null}
        respondingTo={null}
        onRespond={vi.fn()}
      />,
    );
  const ended = (seq: number) => stored(seq, 'turn.completed', { status: 'error', result: 'RAW ERROR', durationMs: 10, costUsd: 0 });
  it('a message that did not run in a paused workspace: the reason, and the way to support', () => {
    const paused = messageRefusal(pausedText(new Date('2026-12-22T00:00:00.000Z')));
    showEvents([
      stored(1, 'user.message', { messageId: 'u1', text: 'Check spend', images: [], userEmail: 'staff@example.com' }),
      stored(2, 'error', { code: 'cloud_notice', message: paused }),
      stored(3, 'turn.completed', { status: 'error', result: null, durationMs: 10, costUsd: 0 }),
    ]);
    screen.getByText(/^Your message did not run\. Madison is paused/);
    expect(screen.getByRole('link', { name: 'Contact support' }).getAttribute('href')).toBe('https://zernio.com/support');
  });

  it('says once what happened: the end of the turn adds no second line', () => {
    showEvents([
      stored(1, 'error', { code: 'cloud_notice', message: 'Madison has no OpenAI API key yet. The owner can add it in Settings.' }),
      ended(2),
    ]);
    expect(screen.getByRole('alert').textContent).toBe('FailedMadison has no OpenAI API key yet. The owner can add it in Settings.');
    expect(screen.queryByText(/stopped before the answer/)).toBeNull();
  });
  it('says to an owner what to do, and to a member who can do it', () => {
    const message = 'Anthropic refused the key that Madison uses. The owner can change it in Settings.';
    const events = [stored(1, 'error', { code: 'cloud_notice', kind: 'key', provider: 'claude', message }), ended(2)];
    const said = (props: Partial<ComponentProps<typeof Thread>>) => {
      showEvents(events, props);
      const text = screen.getByRole('alert').textContent;
      cleanup();
      return text;
    };
    expect(said({})).toBe(`Failed${message}`);
    expect(said({ owner: true })).toBe('FailedAnthropic refused your key. Change it in Settings.');
    const fix = { label: 'Change key', onOpen: vi.fn() };
    // Self-hosted, the key of Claude is only in Settings.
    expect(said({ owner: true, fix })).toBe('FailedAnthropic refused your key. Change it in Settings.Change key');
    expect(said({ owner: true, ofSetup: true, fix })).toBe('FailedAnthropic refused your key. Change it.Change key');
    expect(said({ owner: true, cloud: true, fix })).toBe('FailedAnthropic refused your key. Change it.Change key');
  });
  it('shows a plain line of Madison as information, in the time of the reader, and no alert', () => {
    const line = 'Madison works in another chat now. It starts again at 2027-01-01 00:00 UTC.';
    showEvents([stored(1, 'error', { code: 'cloud_notice', message: line, info: true }), ended(2)]);
    const shown = screen.getByText(/^Madison works in another chat now\. It starts again/);
    expect(shown.textContent).not.toContain('UTC');
    expect(shown.closest('[role="alert"]')).toBeNull();
    // It is not the reason of a turn that failed.
    expect(screen.getByText(/stopped before the answer/)).toBeTruthy();
  });
  it('has a button that changes the model, and works while the change runs', async () => {
    let end = () => {};
    const onPress = vi.fn(() => new Promise<void>((resolve) => (end = resolve)));
    const message =
      "Your Google key has used all its calls to this model for today. Wait until Google's limit starts again, or the owner can choose another model in Settings.";
    showEvents([stored(1, 'error', { code: 'cloud_notice', kind: 'day', provider: 'gemini', message }), ended(2)], {
      owner: true,
      cloud: true,
      fix: { label: 'Switch to Gemini 3.5 Flash-Lite', onPress },
    });
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Switch to Gemini 3.5 Flash-Lite' });
    // Under the text, in its column: beside it, the name of the model leaves the text no room on a phone.
    const text = screen.getByText(/^Your Google key has used all its calls/);
    expect([...screen.getByRole('alert').children].some((column) => column.contains(text) && column.contains(button))).toBe(true);
    fireEvent.click(button);
    fireEvent.click(button);
    expect(onPress).toHaveBeenCalledOnce();
    expect(button.disabled).toBe(true);
    await act(async () => end());
    expect(button.disabled).toBe(false);
  });
  it('puts the line of a press after the entry where it was, and before what came later', () => {
    const message = 'The model of this workspace is now Gemini 3.5 Flash-Lite. Change it in Settings.';
    const asked = (seq: number, text: string) => stored(seq, 'user.message', { messageId: `u${seq}`, text, images: [], userEmail: null });
    const { container } = showEvents([asked(1, 'Before'), asked(12, 'After')], { note: { after: 9, message } });
    expect(container.textContent).toMatch(
      /Before.*The model of this workspace is now Gemini 3\.5 Flash-Lite\. Change it in Settings\..*After/,
    );
    expect(screen.getByText(message).closest('[role="alert"]')).toBeNull();
  });
  it('says what to do when the turn failed with no line of its own', () => {
    const { container } = showEvents([ended(1)]);
    expect(screen.getByRole('alert').textContent).toBe('FailedMadison stopped before the answer was complete. Send your message again.');
    expect(container.textContent).not.toContain('RAW ERROR');
  });
  it('shows a failed step in plain words, and nothing but "Denied" for a step that the person refused', () => {
    const step = (id: string) => ({ type: 'tool_use', id, name: 'Bash', input: { command: `run ${id}` } });
    const request = { kind: 'permission', requestId: 'r1', toolUseId: 't2', toolName: 'Bash', input: {} };
    const { container } = showEvents([
      stored(1, 'assistant.message', { messageId: 'a1', content: [step('t1')] }),
      stored(2, 'tool.result', { toolUseId: 't1', isError: true, content: 'RAW ERROR one' }),
      stored(3, 'assistant.message', { messageId: 'a2', content: [{ type: 'text', text: 'Next.' }, step('t2')] }),
      stored(4, 'request.opened', request),
      stored(5, 'request.resolved', { requestId: 'r1', resolution: { decision: 'deny' }, resolvedBy: null }),
      stored(6, 'tool.result', { toolUseId: 't2', isError: true, content: 'RAW ERROR two' }),
    ]);
    expect(screen.getAllByText('This step did not work.')).toHaveLength(1);
    fireEvent.click(screen.getByText('Denied'));
    expect(screen.getAllByText('This step did not work.')).toHaveLength(1);
    expect(container.textContent).not.toContain('RAW ERROR');
  });
});
