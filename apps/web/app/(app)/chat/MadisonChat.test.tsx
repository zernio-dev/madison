// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatEvent } from '@madison/core/madison';
import { LOCAL_OWNER_ID } from '@madison/core/madison/owner-identity';
import { ChatApiError } from './chat-api';
import { applyEvent, emptyTranscript, type Transcript } from './transcript';
import type { ChatState } from './chat-state';
import type { MessageEdit } from './ChatThread';
import type { ModelButtonProps } from './ModelButton';
import type { Attention } from './conversation-attention';
import type { MessageDraft } from './chat-api';

// The edit path only: the conversation list, the stream and the panels around the thread are stand-ins.
const SESSION_ID = '65f0000000000000000000ab';
const h = vi.hoisted(() => ({
  session: {
    current: null as unknown as {
      transcript: Transcript;
      liveSince: number;
      connection: string;
      error: string | null;
      assumeMode: () => void;
    },
  },
  thread: {
    current: null as unknown as {
      transcript: { items: unknown[] };
      state: ChatState;
      edit: MessageEdit;
      onSignedIn: (how: { auto: boolean }) => Promise<void>;
      onTryAgain: (() => Promise<void>) | null;
      onReload: (() => void) | null;
      fix: { label: string; onPress?: () => Promise<void> } | null;
      note: { after: number; message: string } | null;
      owner: boolean;
    },
  },
  composer: {
    current: null as unknown as {
      onSend: (draft: MessageDraft) => Promise<boolean>;
      onPlanMode?: unknown;
      onFollowUp?: unknown;
      onShowMcp?: (id: string) => void;
      sendNow: string | null;
      model: ModelButtonProps;
    },
  },
  active: { current: '65f0000000000000000000ab' as string | null },
  panel: { current: null as unknown as { open: boolean; onReady: () => void; onClose: () => void } },
  keys: undefined as
    | { canChange: boolean; model?: { provider: string; model: string | null }; keys?: { anthropic: { state: string } } }
    | undefined,
  saveModel: vi.fn(),
  setup: undefined as { modelNone?: true } | undefined,
  staged: {
    current: null as unknown as {
      decisionError: string | null;
      conflict: object | null;
      conflictAgain?: boolean;
      deciding: boolean;
      onDecide: (decision: 'approve' | 'reject', over?: object) => void;
    },
  },
  listed: { current: [] as object[] },
  rows: { current: [] as Attention[] },
  decideStaged: vi.fn(),
  sendMessage: vi.fn(),
  createSession: vi.fn(),
  rewindToMessage: vi.fn(),
  draft: vi.fn(),
  models: {
    menu: undefined as
      | { current: { provider: string; model: string | null } | null; chosen: boolean; groups: object[]; connectable: string[] }
      | undefined,
    failed: false,
    refresh: vi.fn(async () => {}),
    choose: vi.fn(async (_choice: object, _options?: object) => {}),
    settled: vi.fn(async () => {}),
    forNewChat: vi.fn(async (): Promise<object | undefined> => undefined),
    adopt: vi.fn(),
  },
}));
vi.mock('../setup/use-setup', () => ({ SETUP_KEY: ['setup'], useSetup: () => ({ data: h.setup }) }));
vi.mock('../settings/CloudKeysNotice', () => ({ AskOwner: ({ to }: { to: string }) => <>Ask the owner to {to}.</> }));
vi.mock('../model-provider/ModelPanel', () => ({
  ModelPanel: (props: typeof h.panel.current) => {
    h.panel.current = props;
    return null;
  },
}));
vi.mock('./use-chat-session', () => ({ useChatSession: () => h.session.current }));
vi.mock('./use-chat-models', () => ({ useChatModels: () => h.models }));
vi.mock('./use-conversations', () => ({
  useConversations: () => ({
    conversations: h.listed.current,
    listed: [],
    activeId: h.active.current,
    drafting: false,
    error: null,
    select: vi.fn(),
    refresh: vi.fn(async () => {}),
    draft: h.draft,
    adopt: vi.fn(),
    rename: vi.fn(),
    remove: vi.fn(),
  }),
}));
vi.mock('../settings/cloud-keys-api', () => ({
  CLOUD_KEYS_KEY: ['keys'],
  useCloudKeys: () => ({ data: h.keys }),
  saveCloudModel: h.saveModel,
}));
vi.mock('./use-routines', () => ({
  useRoutines: () => ({
    routines: [],
    error: null,
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    setEnabled: vi.fn(),
    refresh: vi.fn(async () => {}),
  }),
}));
vi.mock('./use-seen', () => ({ useSeen: () => ({ seen: {}, isMarked: () => false, markUnread: vi.fn(), markRead: vi.fn() }) }));
vi.mock('./use-panel-widths', () => ({ usePanelWidths: () => ({ layoutRef: { current: null }, conversations: 240, staged: 240 }) }));
vi.mock('@/hooks/use-lasting', () => ({ useLasting: () => false }));
vi.mock('./chat-api', async () => ({
  ...(await vi.importActual<typeof import('./chat-api')>('./chat-api')),
  decideStaged: h.decideStaged,
  sendMessage: h.sendMessage,
  createSession: h.createSession,
  rewindToMessage: h.rewindToMessage,
}));
vi.mock('./ChatThread', () => ({
  ChatThread: (props: typeof h.thread.current) => {
    h.thread.current = props;
    return null;
  },
}));
vi.mock('./Composer', () => ({
  Composer: (props: typeof h.composer.current) => {
    h.composer.current = props;
    return null;
  },
}));
vi.mock('./ConversationSidebar', () => ({
  ConversationSidebar: ({ conversations }: { conversations: Attention[] }) => {
    h.rows.current = conversations;
    return <p>The list of chats</p>;
  },
}));
vi.mock('./StagedChangesSidebar', () => ({
  StagedChangesSidebar: (props: typeof h.staged.current) => {
    h.staged.current = props;
    return null;
  },
  StagedChangesBar: () => null,
}));
vi.mock('./FollowUps', () => ({ ChatContextBar: () => <p>The bar of follow-ups</p> }));
vi.mock('./ReportArtifact', () => ({
  ReportsProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  ReportDrawer: () => null,
  reportViewOf: () => null,
}));

import { AccessProvider } from '../access';
import { ModelNeedProvider } from '../model-provider/model-need';
import { MadisonChat } from './MadisonChat';

const stored = (seq: number, type: string, payload: Record<string, unknown>): ChatEvent => ({
  seq,
  sessionId: SESSION_ID,
  ts: '2026-12-07T10:00:00.000Z',
  type,
  payload,
});
const play = (events: ChatEvent[]) => events.reduce(applyEvent, emptyTranscript({ status: 'idle', permissionMode: 'default' }));
const stream = (events: ChatEvent[]) => {
  h.session.current = { ...h.session.current, transcript: play(events) };
};

function show(cloud = false, ofSetup = false, userEmail = 'staff@example.com', role: string | null = null, ownMcp = false) {
  const client = new QueryClient();
  const chat = () => (
    <QueryClientProvider client={client}>
      <ModelNeedProvider>
        <AccessProvider role={role}>
          <MadisonChat userId="user-1" userEmail={userEmail} cloud={cloud} ofSetup={ofSetup} ownMcp={ownMcp} />
        </AccessProvider>
      </ModelNeedProvider>
    </QueryClientProvider>
  );
  const view = render(chat());
  return () => view.rerender(chat());
}

/** This tab sends a message, and the stream brings it back with Madison's answer. */
async function sendAndAnswer(rerender: () => void): Promise<{ events: ChatEvent[]; messageId: string }> {
  await act(async () => {
    await h.composer.current.onSend({ text: 'Check spend', images: [] });
  });
  const messageId = h.sendMessage.mock.calls[0][0].messageId as string;
  const events = [
    stored(1, 'user.message', { messageId, text: 'Check spend', images: [], userEmail: 'staff@example.com' }),
    stored(2, 'assistant.message', { messageId: 'a1', content: [{ type: 'text', text: 'Spend is flat.' }] }),
    stored(3, 'turn.completed', { status: 'success', result: 'Spend is flat.', durationMs: 10, costUsd: 0 }),
  ];
  stream(events);
  rerender();
  return { events, messageId };
}

beforeEach(() => {
  vi.resetAllMocks();
  h.active.current = SESSION_ID;
  h.composer.current = null as never;
  h.keys = undefined;
  h.setup = undefined;
  h.models.menu = undefined;
  h.sendMessage.mockResolvedValue(undefined);
  h.session.current = { transcript: play([]), liveSince: 0, connection: 'live', error: null, assumeMode: vi.fn() };
});
afterEach(cleanup);

describe('MadisonChat in the cloud', () => {
  it('has plan mode, message edit and follow-ups, as a self-hosted install', () => {
    for (const cloud of [true, false]) {
      show(cloud);
      expect(h.composer.current.onPlanMode).toBeDefined();
      expect(h.composer.current.onFollowUp).toBeDefined();
      expect(h.thread.current.edit).not.toBeNull();
      cleanup();
    }
  });
});

describe('MadisonChat and the own MCP servers', () => {
  it('has them in the message box only with the setting, and not in the conversation of the set-up', async () => {
    const fetched = vi.fn(async (_url: string) => Response.json({ servers: [] }));
    vi.stubGlobal('fetch', fetched);
    show();
    expect(h.composer.current.onShowMcp).toBeUndefined();
    cleanup();
    show(false, true, undefined, null, true);
    expect(h.composer.current.onShowMcp).toBeUndefined();
    expect(fetched.mock.calls.filter(([url]) => url.includes('mcp-servers'))).toEqual([]);
    cleanup();
    show(false, false, undefined, null, true);
    act(() => h.composer.current.onShowMcp?.('new'));
    expect(await screen.findByRole('dialog', { name: 'Add an MCP server' })).toBeTruthy();
    vi.unstubAllGlobals();
  });

  it.each(['viewer', 'member', 'approver'])('gives a teammate no way to change them: %s', (role) => {
    const fetched = vi.fn(async (_url: string) => Response.json({ you: role, people: [] }));
    vi.stubGlobal('fetch', fetched);
    show(false, false, 'vera@example.com', role, true);
    expect(h.composer.current?.onShowMcp).toBeUndefined();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fetched.mock.calls.filter(([url]) => url.includes('mcp-servers'))).toEqual([]);
    vi.unstubAllGlobals();
  });
});

describe('MadisonChat and the model of the chat', () => {
  const OPUS = { provider: 'claude', model: 'claude-opus-5-5' } as const;
  const SONNET = { provider: 'claude', model: 'claude-sonnet-5-5' } as const;
  const FLASH = { provider: 'gemini', model: 'gemini-3.8-flash' } as const;
  beforeEach(() => {
    h.models.menu = { current: OPUS, chosen: true, groups: [], connectable: ['codex'] };
  });

  it('starts a chat with the choice of the person, and its first message comes after it', async () => {
    h.active.current = null;
    h.models.forNewChat.mockResolvedValue(FLASH);
    h.createSession.mockResolvedValue({ id: SESSION_ID });
    show();
    expect(h.composer.current.model).toMatchObject({ inChat: false, answered: null });
    await act(async () => void (await h.composer.current.onSend({ text: 'Check spend', images: [] })));
    expect(h.createSession).toHaveBeenCalledExactlyOnceWith({ title: undefined, choice: FLASH });
    expect(h.models.adopt).toHaveBeenCalledExactlyOnceWith(SESSION_ID);
    expect(h.sendMessage).toHaveBeenCalledOnce();
  });

  it('sends each message once when the second one comes just as the first creates the chat', async () => {
    h.active.current = null;
    let create = (_: object) => {};
    h.createSession.mockReturnValueOnce(new Promise((resolve) => (create = resolve)));
    const rerender = show();
    const box = h.composer.current;
    await act(async () => void box.onSend({ text: 'Check spend', images: [] }));
    const waiting = h.composer.current;
    // The chat is there, and the page has not shown it yet: the box still has the function of the new chat.
    h.models.adopt.mockImplementationOnce(() => {
      h.active.current = SESSION_ID;
      queueMicrotask(() => void waiting.onSend({ text: 'And this', images: [] }));
    });
    await act(async () => create({ id: SESSION_ID }));
    rerender();
    const messageId = h.sendMessage.mock.calls[0]![0].messageId as string;
    stream([
      stored(1, 'user.message', { messageId, text: 'Check spend', images: [], userEmail: 'staff@example.com' }),
      stored(2, 'turn.completed', { status: 'success', result: 'Flat.', durationMs: 10, costUsd: 0 }),
    ]);
    rerender();
    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledTimes(2));
    expect(h.sendMessage.mock.calls.map(([{ sessionId, draft }]) => [sessionId, draft.text])).toEqual([
      [SESSION_ID, 'Check spend'],
      [SESSION_ID, 'And this'],
    ]);
    expect(h.createSession).toHaveBeenCalledOnce();
  });

  it('changes the open chat for a model of its provider, and starts a new one for another provider', async () => {
    show();
    await act(async () => h.composer.current.model.onChoose(SONNET));
    expect(h.models.choose).toHaveBeenLastCalledWith(SONNET, { forNewChat: false });
    expect(h.draft).not.toHaveBeenCalled();
    await act(async () => h.composer.current.model.onChoose(FLASH));
    expect(h.models.choose).toHaveBeenLastCalledWith(FLASH, { forNewChat: true });
    expect(h.draft).toHaveBeenCalledOnce();
  });

  it('says why a choice was refused', async () => {
    show();
    h.models.choose.mockRejectedValueOnce(new Error('Madison cannot use this model now.'));
    await act(async () => h.composer.current.model.onChoose(SONNET));
    expect(screen.getByText('Madison cannot use this model now.')).toBeTruthy();
  });

  it('lets a member change the model that a chat chose and that does not work, and an owner not in Settings', async () => {
    h.keys = { canChange: false, model: { provider: 'claude', model: null } };
    const failed = [
      stored(1, 'user.message', { messageId: '65f0000000000000000000cd', text: 'Hi', images: [], userEmail: 'staff@example.com' }),
      stored(2, 'error', { code: 'cloud_notice', message: 'No such model.', kind: 'model', provider: 'claude' }),
      stored(3, 'turn.completed', { status: 'error', result: null }),
    ];
    const rerender = show(true);
    stream(failed);
    rerender();
    const fix = h.thread.current.fix as { label: string; onOpen?: () => void } | null;
    expect(fix?.label).toBe('Change model');
    expect(h.composer.current.model.open).toBe(false);
    await act(async () => fix!.onOpen!());
    expect(h.composer.current.model.open).toBe(true);
    h.models.menu = { ...h.models.menu!, chosen: false };
    rerender();
    expect(h.thread.current.fix).toBeNull();
  });
});

describe('MadisonChat for a teammate', () => {
  it('has no message box for a person who only views, and says whom to ask', () => {
    show(true, false, 'vera@example.com', 'viewer');
    expect(h.composer.current).toBeNull();
    expect(screen.getByRole('note').textContent).toContain('let you send messages');
    expect(h.thread.current.edit).toBeNull();
  });

  it('has the message box for a person who chats', () => {
    show(true, false, 'max@example.com', 'member');
    expect(h.composer.current).not.toBeNull();
    expect(screen.queryByRole('note')).toBeNull();
  });
});

describe('MadisonChat with no model', () => {
  const none = () =>
    new ChatApiError({
      message: 'Madison needs a model first.',
      status: 409,
      param: null,
      details: { reason: 'model_needed', provider: null },
    });
  const send = async () => {
    let accepted: boolean | undefined;
    await act(async () => {
      accepted = await h.composer.current.onSend({ text: 'Check spend', images: [] });
    });
    return accepted;
  };

  it('keeps the message in the box, asks for the model, and has the box send it once a model came', async () => {
    show();
    h.sendMessage.mockRejectedValueOnce(none());
    expect(await send()).toBe(false);
    expect(h.panel.current.open).toBe(true);
    expect(screen.queryByText('Madison needs a model first.')).toBeNull();
    expect(h.composer.current.sendNow).toBeNull();
    await act(async () => h.panel.current.onReady());
    expect(h.panel.current.open).toBe(false);
    expect(h.composer.current.sendNow).toEqual(expect.any(String));
    expect(h.sendMessage).toHaveBeenCalledOnce();
  });

  /** What a second press of Send gives while the first message is on its way. */
  const sendTwo = async (request = h.sendMessage) => {
    let refuse = (_: Error) => {};
    request.mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)));
    let first: Promise<boolean>;
    await act(async () => {
      first = h.composer.current.onSend({ text: 'Check spend', images: [] });
    });
    await act(async () => {
      await h.composer.current.onSend({ text: 'And Google?', images: [] });
    });
    await act(async () => refuse(none()));
    expect(await first!).toBe(false);
  };
  const texts = () => h.sendMessage.mock.calls.map(([{ draft }]) => draft.text);

  it('holds the messages behind the refused one, which goes first once a model came', async () => {
    const rerender = show();
    await sendTwo();
    rerender();
    // The second one does not go alone: it would ask for the model again, and pass the first.
    expect(texts()).toEqual(['Check spend']);
    expect(screen.getByRole('region', { name: 'Queued messages' }).textContent).toContain('And Google?');
    await act(async () => h.panel.current.onReady());
    expect(texts()).toEqual(['Check spend']);
    expect(await send()).toBe(true);
    rerender();
    const messageId = h.sendMessage.mock.calls[1][0].messageId as string;
    stream([
      stored(1, 'user.message', { messageId, text: 'Check spend', images: [], userEmail: 'staff@example.com' }),
      stored(2, 'turn.completed', { status: 'success', result: 'Flat.', durationMs: 10, costUsd: 0 }),
    ]);
    rerender();
    await waitFor(() => expect(texts()).toEqual(['Check spend', 'Check spend', 'And Google?']));
  });

  it('keeps the refused message first when it must wait for the connection, and then sends both with no press', async () => {
    const rerender = show();
    await sendTwo();
    h.session.current = { ...h.session.current, connection: 'reconnecting' };
    rerender();
    await act(async () => h.panel.current.onReady());
    expect(await send()).toBe(true);
    expect(texts()).toEqual(['Check spend']);
    expect(screen.getByRole('region', { name: 'Queued messages' }).textContent).toMatch(/Check spend.*And Google\?/);
    expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
    h.session.current = { ...h.session.current, connection: 'live' };
    rerender();
    await waitFor(() => expect(texts()).toEqual(['Check spend', 'Check spend']));
    const messageId = h.sendMessage.mock.calls[1][0].messageId as string;
    stream([
      stored(1, 'user.message', { messageId, text: 'Check spend', images: [], userEmail: 'staff@example.com' }),
      stored(2, 'turn.completed', { status: 'success', result: 'Flat.', durationMs: 10, costUsd: 0 }),
    ]);
    rerender();
    await waitFor(() => expect(texts()).toEqual(['Check spend', 'Check spend', 'And Google?']));
  });

  const type = async (text: string) => {
    await act(async () => void (await h.composer.current.onSend({ text, images: [] })));
  };
  const waitingTexts = () => screen.queryByRole('region', { name: 'Queued messages' })?.textContent ?? '';
  /** The stream has these messages of the person, and the turn of each is over. */
  const answered = (rerender: () => void, before: ChatEvent[] = []) => {
    const own = h.sendMessage.mock.calls
      .slice(1)
      .flatMap(([{ messageId, draft }], i) => [
        stored(before.length + 2 * i + 1, 'user.message', { messageId, text: draft.text, images: [], userEmail: 'staff@example.com' }),
        stored(before.length + 2 * i + 2, 'turn.completed', { status: 'success', result: 'Flat.', durationMs: 10, costUsd: 0 }),
      ]);
    stream([...before, ...own]);
    rerender();
  };

  it('puts a message that is typed while the refused one goes out again behind the ones that wait', async () => {
    for (const refusedAgain of [false, true]) {
      h.sendMessage.mockReset().mockResolvedValue(undefined);
      stream([]);
      const rerender = show();
      await sendTwo();
      rerender();
      let answer = (_: Error | null) => {};
      h.sendMessage.mockReturnValueOnce(new Promise<void>((resolve, reject) => (answer = (error) => (error ? reject(error) : resolve()))));
      let second: Promise<boolean>;
      await act(async () => void (second = h.composer.current.onSend({ text: 'Check spend', images: [] })));
      await type('And Meta?');
      expect(waitingTexts()).toMatch(/And Google\?.*And Meta\?/);
      await act(async () => answer(refusedAgain ? none() : null));
      expect(await second!).toBe(!refusedAgain);
      // Refused once more, it is in the box again and the others wait for it. It then goes before both.
      if (refusedAgain) {
        expect(texts()).toEqual(['Check spend', 'Check spend']);
        await send();
        h.sendMessage.mock.calls.splice(1, 1);
      }
      answered(rerender);
      await waitFor(() => expect(texts()).toEqual(['Check spend', 'Check spend', 'And Google?']));
      answered(rerender);
      await waitFor(() => expect(texts()).toEqual(['Check spend', 'Check spend', 'And Google?', 'And Meta?']));
      cleanup();
    }
  });

  it('knows the message that goes out again also when the stream has it before the answer of the send', async () => {
    const rerender = show();
    await sendTwo();
    let done = () => {};
    h.sendMessage.mockReturnValueOnce(new Promise<void>((resolve) => (done = resolve)));
    let second: Promise<boolean>;
    await act(async () => void (second = h.composer.current.onSend({ text: 'Check spend', images: [] })));
    const messageId = h.sendMessage.mock.calls[1][0].messageId as string;
    stream([stored(1, 'user.message', { messageId, text: 'Check spend', images: [], userEmail: 'staff@example.com' })]);
    rerender();
    await type('And Meta?');
    expect(waitingTexts()).toMatch(/And Google\?.*And Meta\?/);
    await act(async () => done());
    expect(await second!).toBe(true);
  });

  it('holds the ones that wait while the refused message is still in the box, also when it is not sent for another reason', async () => {
    const rerender = show();
    await sendTwo();
    h.sendMessage.mockRejectedValueOnce(new ChatApiError({ message: 'Madison does not answer.', status: 502, param: null }));
    expect(await send()).toBe(false);
    rerender();
    expect(screen.getByText('Madison does not answer.')).toBeTruthy();
    expect(texts()).toEqual(['Check spend', 'Check spend']);
    expect(waitingTexts()).toContain('And Google?');
    expect(await send()).toBe(true);
    expect(texts()).toEqual(['Check spend', 'Check spend', 'Check spend']);
  });

  it('sends the new text of an earlier message at once, and the ones that wait stay behind the refused one', async () => {
    const rerender = show();
    const { events, messageId } = await sendAndAnswer(rerender);
    h.sendMessage.mockClear();
    await sendTwo();
    rerender();
    h.rewindToMessage.mockImplementation(async () => stream([...events, stored(4, 'session.rewound', { messageId, seq: 1 })]));
    let save: Promise<boolean>;
    await act(async () => void (save = h.thread.current.edit.save(messageId, 'Check Meta spend')));
    expect(await save!).toBe(true);
    await waitFor(() => expect(texts()).toEqual(['Check spend', 'Check Meta spend']));
    const cut = [...events, stored(4, 'session.rewound', { messageId, seq: 1 })];
    answered(rerender, cut);
    await act(async () => {});
    expect(texts()).toEqual(['Check spend', 'Check Meta spend']);
    expect(waitingTexts()).toContain('And Google?');
    // The box sends what it holds, and the one that waits goes after it.
    expect(await send()).toBe(true);
    answered(rerender, cut);
    await waitFor(() => expect(texts()).toEqual(['Check spend', 'Check Meta spend', 'Check spend', 'And Google?']));
  });

  it('keeps the new text of an earlier message before the refused one when both must wait', async () => {
    const rerender = show();
    const { events, messageId } = await sendAndAnswer(rerender);
    h.sendMessage.mockClear();
    await sendTwo();
    rerender();
    h.rewindToMessage.mockImplementation(async () => {
      stream([...events, stored(4, 'session.rewound', { messageId, seq: 1 })]);
      h.session.current = { ...h.session.current, connection: 'reconnecting' };
      rerender();
    });
    await act(async () => void (await h.thread.current.edit.save(messageId, 'Check Meta spend')));
    expect(await send()).toBe(true);
    expect(waitingTexts()).toMatch(/Check Meta spend.*Check spend.*And Google\?/);
  });

  it('holds the queue of its own chat only, also after another chat sent something', async () => {
    const rerender = show();
    await sendTwo();
    h.active.current = '65f0000000000000000000cd';
    rerender();
    expect(await send()).toBe(true);
    h.active.current = SESSION_ID;
    rerender();
    await act(async () => {});
    expect(texts()).toEqual(['Check spend', 'Check spend']);
    expect(waitingTexts()).toContain('And Google?');
    fireEvent.click(screen.getByRole('button', { name: 'Send again' }));
    await waitFor(() => expect(texts()).toEqual(['Check spend', 'Check spend', 'And Google?']));
  });

  it('starts a new chat with the refused message, also with another one behind it', async () => {
    h.active.current = null;
    show();
    await sendTwo(h.createSession);
    h.createSession.mockResolvedValue({ id: SESSION_ID });
    await act(async () => h.panel.current.onReady());
    expect(await send()).toBe(true);
    expect(texts()[0]).toBe('Check spend');
  });

  it('sends nothing when the panel is closed, or another chat is open by then', async () => {
    const rerender = show();
    h.sendMessage.mockRejectedValue(none());
    await send();
    await act(async () => h.panel.current.onClose());
    expect(h.panel.current.open).toBe(false);
    await send();
    expect(h.panel.current.open).toBe(true);
    h.active.current = '65f0000000000000000000cd';
    rerender();
    expect(h.panel.current.open).toBe(false);
    // Back in the first chat the panel does not come up again by itself.
    h.active.current = SESSION_ID;
    rerender();
    expect(h.panel.current.open).toBe(false);
    expect(h.composer.current.sendNow).toBeNull();
    expect(h.sendMessage).toHaveBeenCalledTimes(2);
  });

  const line = () => screen.queryByRole('region', { name: 'No model' });

  it('has the way back to the panel over the box after it is closed, until a key is there', async () => {
    h.keys = { canChange: true };
    h.setup = { modelNone: true };
    show(true);
    expect(line()).toBeNull();
    h.sendMessage.mockRejectedValueOnce(none());
    await send();
    await act(async () => h.panel.current.onClose());
    expect(h.panel.current.open).toBe(false);
    expect(line()?.textContent).toContain('Madison needs an AI key to answer.');
    for (let again = 0; again < 2; again += 1) {
      fireEvent.click(screen.getByRole('button', { name: 'Add AI key' }));
      expect(h.panel.current.open).toBe(true);
      if (again === 0) await act(async () => h.panel.current.onClose());
    }
    // The key goes in: the message that waits in the box goes out, and the line is gone.
    await act(async () => h.panel.current.onReady());
    expect(h.composer.current.sendNow).toEqual(expect.any(String));
    expect([h.panel.current.open, line()]).toEqual([false, null]);
  });

  it('drops that line when a key came from another page, and when a message goes through', async () => {
    h.setup = { modelNone: true };
    const rerender = show(true);
    h.sendMessage.mockRejectedValueOnce(none());
    await send();
    await act(async () => h.panel.current.onClose());
    h.setup = {};
    rerender();
    expect(line()).toBeNull();
    h.setup = { modelNone: true };
    rerender();
    expect(line()).not.toBeNull();
    expect(await send()).toBe(true);
    expect(line()).toBeNull();
  });

  it('shows the line only in the chat of the message, and for a chat that keeps its provider until the key of that one is there', async () => {
    h.setup = {};
    h.keys = { canChange: true, keys: { anthropic: { state: 'none' } } };
    const rerender = show(true);
    const details = { reason: 'model_needed', provider: 'claude' };
    h.sendMessage.mockRejectedValueOnce(new ChatApiError({ message: 'This chat needs a key.', status: 409, param: null, details }));
    await send();
    await act(async () => h.panel.current.onClose());
    expect(line()).not.toBeNull();
    h.active.current = '65f0000000000000000000cd';
    rerender();
    expect(line()).toBeNull();
    expect(await send()).toBe(true);
    h.active.current = SESSION_ID;
    rerender();
    expect(line()).not.toBeNull();
    // Saved somewhere else, not in this panel.
    h.keys = { canChange: true, keys: { anthropic: { state: 'set' } } };
    rerender();
    expect(line()).toBeNull();
  });

  it('says nothing in a chat that can answer, and keeps the line of the other one', async () => {
    h.setup = { modelNone: true };
    const rerender = show(true);
    h.sendMessage.mockRejectedValueOnce(none());
    await send();
    await act(async () => h.panel.current.onClose());
    h.active.current = '65f0000000000000000000cd';
    rerender();
    expect(line()).toBeNull();
    expect(await send()).toBe(true);
    h.active.current = SESSION_ID;
    rerender();
    expect(line()).not.toBeNull();
  });

  it('says to a member who adds the key, with no button', async () => {
    h.keys = { canChange: false };
    show(true);
    h.sendMessage.mockRejectedValueOnce(none());
    await send();
    await act(async () => h.panel.current.onClose());
    expect(line()?.textContent).toBe('Madison needs an AI key to answer. Ask the owner to add it.');
    expect(screen.queryByRole('button', { name: 'Add AI key' })).toBeNull();
  });

  it('asks nothing in another chat for a message that is refused after the person left', async () => {
    const rerender = show();
    let refuse = (_: Error) => {};
    h.sendMessage.mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)));
    let sent: Promise<boolean> | undefined;
    await act(async () => void (sent = h.composer.current.onSend({ text: 'Check spend', images: [] })));
    h.active.current = '65f0000000000000000000cd';
    rerender();
    await act(async () => {
      refuse(none());
      await sent;
    });
    expect(h.panel.current.open).toBe(false);
  });
});

describe('MadisonChat for the brain build of the set-up', () => {
  it('has the way back to the set-up, and nothing that leads to another chat', async () => {
    show(true, true);
    expect(screen.getByRole('link', { name: 'Back to the set-up' }).getAttribute('href')).toBe('/setup');
    expect(screen.queryByText('The list of chats')).toBeNull();
    expect(screen.queryByText('The bar of follow-ups')).toBeNull();
    expect(h.composer.current.onFollowUp).toBeUndefined();
    await act(async () => {
      await h.composer.current.onSend({ text: 'Our shop sells bikes', images: [] });
    });
    expect(h.sendMessage).toHaveBeenCalledTimes(1);
    cleanup();
    show(true);
    expect(screen.queryByRole('link', { name: 'Back to the set-up' })).toBeNull();
    expect(screen.getByText('The list of chats')).toBeTruthy();
    expect(screen.getByText('The bar of follow-ups')).toBeTruthy();
  });
});

describe('MadisonChat message edit', () => {
  it('sends the edited text once the chat has gone back, also when the cut arrives before the answer to the rewind', async () => {
    const rerender = show();
    const { events, messageId } = await sendAndAnswer(rerender);
    expect(h.thread.current.edit.allowed).toBe(true);
    // The service streams the cut before it answers the request: the message this tab sent is gone when the save resolves.
    h.rewindToMessage.mockImplementation(async () => stream([...events, stored(4, 'session.rewound', { messageId, seq: 1 })]));

    let saved = false;
    await act(async () => {
      saved = await h.thread.current.edit.save(messageId, 'Check Meta spend');
    });

    expect(saved).toBe(true);
    expect(h.rewindToMessage).toHaveBeenCalledWith({ sessionId: SESSION_ID, messageId });
    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledTimes(2));
    const resent = h.sendMessage.mock.calls[1][0];
    expect(resent).toMatchObject({ sessionId: SESSION_ID, draft: { text: 'Check Meta spend', images: [] } });
    expect(resent.messageId).not.toBe(messageId);
    expect(screen.queryByRole('region', { name: 'Queued messages' })).toBeNull();
  });

  it("keeps working in a tab whose last message another tab's edit removed", async () => {
    const rerender = show();
    const { events } = await sendAndAnswer(rerender);
    // Another tab edits this tab's message: the cut and the edited message arrive on the stream.
    stream([
      ...events,
      stored(4, 'session.rewound', { messageId: 'other', seq: 1 }),
      stored(5, 'user.message', {
        messageId: '65f0000000000000000000cd',
        text: 'Check Meta spend',
        images: [],
        userEmail: 'staff@example.com',
      }),
      stored(6, 'turn.completed', { status: 'success', result: 'Meta is flat.', durationMs: 10, costUsd: 0 }),
    ]);
    rerender();

    expect(h.thread.current.edit.allowed).toBe(true);
    await act(async () => {
      await h.composer.current.onSend({ text: 'And Google?', images: [] });
    });
    expect(h.sendMessage).toHaveBeenCalledTimes(2);
    expect(h.sendMessage.mock.calls[1][0]).toMatchObject({ draft: { text: 'And Google?' } });
    expect(screen.queryByRole('region', { name: 'Queued messages' })).toBeNull();
  });

  it('asks for the model before the chat goes back, and goes back once it came', async () => {
    const rerender = show();
    const { messageId } = await sendAndAnswer(rerender);
    const { ChatApiError } = await vi.importActual<typeof import('./chat-api')>('./chat-api');
    const none = new ChatApiError({
      message: 'This chat needs your key.',
      status: 409,
      param: null,
      details: { reason: 'model_needed', provider: 'claude' },
    });
    h.rewindToMessage.mockReset().mockRejectedValue(none);
    let saved: Promise<boolean>;
    await act(async () => {
      saved = h.thread.current.edit.save(messageId, 'Check Meta spend');
    });
    expect(h.panel.current.open).toBe(true);
    await act(async () => h.panel.current.onClose());
    // Closed: the edit stays open with its text, and nothing is cut or sent.
    expect(await saved!).toBe(false);
    expect(screen.queryByText('This chat needs your key.')).toBeNull();
    await act(async () => {
      saved = h.thread.current.edit.save(messageId, 'Check Meta spend');
    });
    h.rewindToMessage.mockResolvedValue(undefined);
    await act(async () => h.panel.current.onReady());
    expect(await saved!).toBe(true);
    expect(h.sendMessage.mock.lastCall?.[0]).toMatchObject({ draft: { text: 'Check Meta spend' } });
  });

  it('sends the edited text by itself after an earlier message was refused, and without a key cuts nothing', async () => {
    const rerender = show();
    const { events, messageId } = await sendAndAnswer(rerender);
    const { ChatApiError } = await vi.importActual<typeof import('./chat-api')>('./chat-api');
    const none = new ChatApiError({
      message: 'This chat needs your key.',
      status: 409,
      param: null,
      details: { reason: 'model_needed', provider: 'claude' },
    });
    h.sendMessage.mockRejectedValueOnce(none);
    await act(async () => {
      expect(await h.composer.current.onSend({ text: 'And Google?', images: [] })).toBe(false);
    });
    await act(async () => h.panel.current.onClose());

    // The panel is closed with no key: the service refused before the cut, and this page takes nothing away.
    h.rewindToMessage.mockReset().mockRejectedValue(none);
    let saved: Promise<boolean>;
    await act(async () => {
      saved = h.thread.current.edit.save(messageId, 'Check Meta spend');
    });
    await act(async () => h.panel.current.onClose());
    expect(await saved!).toBe(false);
    rerender();
    expect(h.thread.current.transcript.items).toEqual(play(events).items);
    expect(h.sendMessage).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('region', { name: 'Queued messages' })).toBeNull();

    // With a key the chat goes back, and the new text goes out with no press.
    await act(async () => {
      saved = h.thread.current.edit.save(messageId, 'Check Meta spend');
    });
    h.rewindToMessage.mockResolvedValue(undefined);
    await act(async () => h.panel.current.onReady());
    expect(await saved!).toBe(true);
    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledTimes(3));
    expect(h.sendMessage.mock.lastCall?.[0]).toMatchObject({ draft: { text: 'Check Meta spend' } });
    expect(screen.queryByRole('region', { name: 'Queued messages' })).toBeNull();
  });

  it('removes nothing and sends nothing when the chat cannot go back', async () => {
    const rerender = show();
    const { messageId } = await sendAndAnswer(rerender);
    const { ChatApiError } = await vi.importActual<typeof import('./chat-api')>('./chat-api');
    h.rewindToMessage.mockRejectedValue(new ChatApiError({ message: 'Madison cannot go back to this message.', status: 409, param: null }));

    let saved = true;
    await act(async () => {
      saved = await h.thread.current.edit.save(messageId, 'Check Meta spend');
    });

    expect(saved).toBe(false);
    expect(screen.getByText('Madison cannot go back to this message.')).toBeTruthy();
    expect(h.sendMessage).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('region', { name: 'Queued messages' })).toBeNull();
  });
});

describe('MadisonChat while another chat of the workspace has the turn', () => {
  it('sends an edited message again after a while, with nothing new in the chat', async () => {
    const { ChatApiError } = await vi.importActual<typeof import('./chat-api')>('./chat-api');
    const rerender = show();
    const messageId = '65f0000000000000000000cd';
    stream([
      stored(1, 'user.message', { messageId, text: 'Check spend', images: [], userEmail: 'staff@example.com' }),
      stored(2, 'turn.completed', { status: 'done', result: null, durationMs: 10, costUsd: 0 }),
    ]);
    rerender();
    vi.useFakeTimers();
    try {
      h.rewindToMessage.mockResolvedValue(undefined);
      h.sendMessage.mockRejectedValueOnce(new ChatApiError({ message: 'Madison is busy', status: 409, param: null }));
      await act(async () => void (await h.thread.current.edit.save(messageId, 'Check Meta spend')));
      await act(async () => void (await vi.advanceTimersByTimeAsync(100)));
      expect(h.sendMessage).toHaveBeenCalledTimes(1);
      await act(async () => void (await vi.advanceTimersByTimeAsync(6000)));
      expect(h.sendMessage).toHaveBeenCalledTimes(2);
      expect(h.sendMessage.mock.calls[1]![0].draft.text).toBe('Check Meta spend');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('MadisonChat after a turn that failed', () => {
  const FAILED_ID = '65f0000000000000000000cd';
  const failed = (between: ReturnType<typeof stored>[] = [], message = 'Google is busy now.', images: unknown[] = []) => [
    stored(1, 'user.message', { messageId: FAILED_ID, text: 'Check spend', images, userEmail: 'staff@example.com' }),
    ...between,
    stored(8, 'error', { code: 'notice', message }),
    stored(9, 'turn.completed', { status: 'error', result: null, durationMs: 10, costUsd: 0 }),
  ];
  const said = (content: unknown[]) => stored(2, 'assistant.message', { messageId: 'a1', content });
  const open = (events: ReturnType<typeof stored>[]) => {
    const rerender = show();
    stream(events);
    rerender();
    return h.thread.current.onTryAgain;
  };

  it('goes back to before the message and sends it once more, when Madison had done nothing', async () => {
    const tryAgain = open(failed([said([{ type: 'text', text: 'I look.' }])]));
    h.rewindToMessage.mockImplementation(async () =>
      stream([...failed(), stored(10, 'session.rewound', { messageId: FAILED_ID, seq: 1 })]),
    );
    await act(async () => tryAgain!());
    expect(h.rewindToMessage).toHaveBeenCalledExactlyOnceWith({ sessionId: SESSION_ID, messageId: FAILED_ID, ifNothingDone: true });
    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledOnce());
    expect(h.sendMessage.mock.calls[0]![0].draft.text).toBe('Check spend');
  });

  describe('when the key was removed since', () => {
    const noKey = () =>
      new ChatApiError({
        message: 'This chat needs your OpenAI key. Add it in Settings.',
        status: 409,
        param: null,
        details: { reason: 'model_needed', provider: 'codex' },
      });
    const press = async () => {
      const rerender = show(true);
      stream([...failed().slice(0, -1), stored(9, 'turn.completed', { status: 'error', result: null, didNothing: true })]);
      rerender();
      h.rewindToMessage.mockResolvedValue(undefined);
      h.rewindToMessage.mockRejectedValueOnce(noKey());
      let pressed!: Promise<void>;
      await act(async () => void (pressed = h.thread.current.onTryAgain!()));
      expect(h.panel.current.open).toBe(true);
      expect(h.sendMessage).not.toHaveBeenCalled();
      expect(screen.queryByText(/needs your OpenAI key/)).toBeNull();
      return { pressed, rerender };
    };

    it('asks for the key, and sends the message one time once it came', async () => {
      const { pressed } = await press();
      await act(async () => {
        h.panel.current.onReady();
        await pressed;
      });
      expect(h.rewindToMessage).toHaveBeenCalledTimes(2);
      expect(h.sendMessage.mock.calls.map(([call]) => call.draft.text)).toEqual(['Check spend']);
    });

    it('sends nothing when the person closes the panel, and a new press asks again', async () => {
      const { pressed, rerender } = await press();
      await act(async () => {
        h.panel.current.onClose();
        await pressed;
      });
      rerender();
      expect(h.sendMessage).not.toHaveBeenCalled();
      expect(screen.queryByText(/needs your OpenAI key/)).toBeNull();
      h.rewindToMessage.mockRejectedValueOnce(noKey());
      await act(async () => void h.thread.current.onTryAgain!());
      expect(h.panel.current.open).toBe(true);
    });
  });

  it('sends it also when the person leaves the page while the chat goes back', async () => {
    const tryAgain = open(failed());
    let back = () => {};
    h.rewindToMessage.mockImplementation(() => new Promise<void>((resolve) => (back = resolve)));
    const pressed = tryAgain!();
    await act(async () => {});
    cleanup();
    back();
    await pressed;
    expect(h.sendMessage.mock.calls.map(([call]) => call.draft.text)).toEqual(['Check spend']);
  });

  it('puts what is typed meanwhile behind it', async () => {
    const rerender = show();
    stream(failed());
    rerender();
    let back = () => {};
    h.rewindToMessage.mockImplementation(() => new Promise<void>((resolve) => (back = resolve)));
    let pressed!: Promise<void>;
    await act(async () => void (pressed = h.thread.current.onTryAgain!()));
    await act(async () => void (await h.composer.current.onSend({ text: 'And Google?', images: [] })));
    expect(h.sendMessage).not.toHaveBeenCalled();
    await act(async () => {
      back();
      await pressed;
    });
    expect(h.sendMessage.mock.calls[0]![0].draft.text).toBe('Check spend');
  });

  it('keeps the message for Send again when no answer came and the chat went back after all', async () => {
    const rerender = show();
    stream(failed());
    rerender();
    h.rewindToMessage.mockRejectedValue(new Error('no answer'));
    await act(async () => h.thread.current.onTryAgain!());
    // Nothing is cut so far: the message is still in the chat.
    expect(screen.queryByRole('region', { name: 'Queued messages' })).toBeNull();
    stream([...failed(), stored(10, 'session.rewound', { messageId: FAILED_ID, seq: 1 })]);
    await act(async () => rerender());
    expect(screen.getByRole('region', { name: 'Queued messages' }).textContent).toContain('Check spend');
    expect(h.sendMessage).not.toHaveBeenCalled();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /Send again/ })));
    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledOnce());
  });

  it('keeps the message when a second press finds it gone from the chat', async () => {
    const { ChatApiError } = await vi.importActual<typeof import('./chat-api')>('./chat-api');
    const rerender = show();
    stream(failed());
    rerender();
    h.rewindToMessage.mockRejectedValueOnce(new Error('no answer'));
    await act(async () => h.thread.current.onTryAgain!());
    // The first try reaches the chat while the second one is on its way.
    h.rewindToMessage.mockImplementationOnce(async () => {
      stream([...failed(), stored(10, 'session.rewound', { messageId: FAILED_ID, seq: 1 })]);
      throw new ChatApiError({ message: 'No such message', status: 404, param: null });
    });
    await act(async () => h.thread.current.onTryAgain!());
    await act(async () => rerender());
    expect(screen.getByRole('region', { name: 'Queued messages' }).textContent).toContain('Check spend');
    expect(h.sendMessage).not.toHaveBeenCalled();
  });

  it('keeps the message of one chat while the person edits and sends in another one', async () => {
    const OTHER = '65f0000000000000000000ff';
    const rerender = show();
    stream(failed());
    rerender();
    h.rewindToMessage.mockRejectedValueOnce(new Error('no answer'));
    await act(async () => h.thread.current.onTryAgain!());
    h.active.current = OTHER;
    const there = '65f0000000000000000000ee';
    stream([
      { ...stored(1, 'user.message', { messageId: there, text: 'Other', images: [], userEmail: null }), sessionId: OTHER },
      { ...stored(2, 'turn.completed', { status: 'done', result: null, durationMs: 1, costUsd: 0 }), sessionId: OTHER },
    ]);
    await act(async () => rerender());
    h.rewindToMessage.mockResolvedValue(undefined);
    await act(async () => void (await h.thread.current.edit.save(there, 'Other text')));
    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledOnce());
    h.active.current = SESSION_ID;
    stream([...failed(), stored(10, 'session.rewound', { messageId: FAILED_ID, seq: 1 })]);
    await act(async () => rerender());
    expect(screen.getByRole('region', { name: 'Queued messages' }).textContent).toContain('Check spend');
    expect(h.sendMessage).toHaveBeenCalledOnce();
  });

  it('never sends the old text once the person wrote a new one in its place', async () => {
    const rerender = show();
    stream(failed());
    rerender();
    h.rewindToMessage.mockRejectedValueOnce(new Error('no answer'));
    await act(async () => h.thread.current.onTryAgain!());
    h.rewindToMessage.mockResolvedValue(undefined);
    await act(async () => void (await h.thread.current.edit.save(FAILED_ID, 'Check clicks')));
    stream([...failed(), stored(10, 'session.rewound', { messageId: FAILED_ID, seq: 1 })]);
    await act(async () => rerender());
    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledOnce());
    expect(h.sendMessage.mock.calls[0]![0].draft.text).toBe('Check clicks');
    expect(screen.queryByText(/Check spend/)).toBeNull();
  });

  it('sends no message that waited before the failed one, which left the chat with no answer', async () => {
    const rerender = show();
    stream(failed());
    rerender();
    let noAnswer!: (error: Error) => void;
    h.rewindToMessage.mockImplementationOnce(() => new Promise((_, reject) => (noAnswer = reject)));
    await act(async () => void h.thread.current.onTryAgain!());
    await act(async () => void (await h.composer.current.onSend({ text: 'And Google?', images: [] })));
    stream([...failed(), stored(10, 'session.rewound', { messageId: FAILED_ID, seq: 1 })]);
    await act(async () => rerender());
    await act(async () => noAnswer(new Error('no answer')));
    expect(h.sendMessage).not.toHaveBeenCalled();
    const waiting = screen.getByRole('region', { name: 'Queued messages' }).textContent!;
    expect(waiting.indexOf('Check spend')).toBeGreaterThan(-1);
    expect(waiting.indexOf('Check spend')).toBeLessThan(waiting.indexOf('And Google?'));
  });

  it('keeps the new text of an edit when the second try took the chat back meanwhile', async () => {
    const { ChatApiError } = await vi.importActual<typeof import('./chat-api')>('./chat-api');
    const rerender = show();
    stream(failed());
    rerender();
    h.rewindToMessage.mockRejectedValueOnce(new Error('no answer'));
    await act(async () => h.thread.current.onTryAgain!());
    h.rewindToMessage.mockRejectedValueOnce(new ChatApiError({ message: 'No such message', status: 404, param: null }));
    await act(async () => void (await h.thread.current.edit.save(FAILED_ID, 'Check clicks')));
    stream([...failed(), stored(10, 'session.rewound', { messageId: FAILED_ID, seq: 1 })]);
    await act(async () => rerender());
    expect(h.sendMessage).not.toHaveBeenCalled();
    const waiting = screen.getByRole('region', { name: 'Queued messages' }).textContent!;
    expect(waiting).toContain('Check clicks');
    expect(waiting).not.toContain('Check spend');
  });

  it('gives up the second try once a newer message stands after the failed one', async () => {
    const rerender = show();
    stream(failed());
    rerender();
    h.rewindToMessage.mockRejectedValueOnce(new Error('no answer'));
    await act(async () => h.thread.current.onTryAgain!());
    const newer = stored(10, 'user.message', { messageId: 'u2', text: 'Hi', images: [], userEmail: null });
    stream([...failed(), newer]);
    await act(async () => rerender());
    stream([...failed(), newer, stored(11, 'session.rewound', { messageId: FAILED_ID, seq: 1 })]);
    await act(async () => rerender());
    expect(screen.queryByText(/Check spend/)).toBeNull();
  });

  it('sends nothing in a hosted chat that did not go back', async () => {
    const { ChatApiError } = await vi.importActual<typeof import('./chat-api')>('./chat-api');
    const rerender = show(true);
    stream([...failed().slice(0, -1), stored(9, 'turn.completed', { status: 'error', result: null, didNothing: true })]);
    rerender();
    h.rewindToMessage.mockRejectedValue(new ChatApiError({ message: 'This chat has a new message.', status: 409, param: null }));
    await act(async () => h.thread.current.onTryAgain!());
    expect(h.sendMessage).not.toHaveBeenCalled();
    expect(screen.getByText('This chat has a new message.')).toBeTruthy();
  });

  it('offers an owner the key or the model that failed, and a member nothing', async () => {
    const fixOf = (kind: string, canChange: boolean, cloud = true, ofSetup = false) => {
      h.keys = { canChange };
      const rerender = show(cloud, ofSetup);
      const [asked, reason, end] = failed();
      const ended = { ...end!, payload: { ...(end!.payload as object), didNothing: true } };
      stream([asked!, { ...reason!, payload: { ...(reason!.payload as object), kind, provider: 'codex' } }, ended]);
      rerender();
      const { fix, owner, onTryAgain } = h.thread.current;
      expect(owner).toBe(canChange || !cloud);
      // This chat keeps its provider: with another one only the step of the set-up can try again.
      expect(onTryAgain === null).toBe(ofSetup && kind === 'model');
      cleanup();
      return fix;
    };
    expect(fixOf('key', true)).toMatchObject({ label: 'Change key', onOpen: expect.any(Function) });
    expect(fixOf('no-key', true)).toMatchObject({ label: 'Add key' });
    expect(fixOf('model', true)).toEqual({ label: 'Change model', href: '/settings#keys' });
    // Settings is closed during the set-up.
    expect(fixOf('model', true, true, true)).toMatchObject({ label: 'Change model', onOpen: expect.any(Function) });
    expect(fixOf('key', true, true, true)).toMatchObject({ label: 'Change key' });
    expect(fixOf('key', false)).toBeNull();
    expect(fixOf('busy', true)).toBeNull();
    // Self-hosted, everybody who can open Madison can change it.
    expect(fixOf('login', false, false)).toMatchObject({ label: 'Log in again' });
    expect(fixOf('model', false, false)).toMatchObject({ label: 'Change model', onOpen: expect.any(Function) });
  });

  it('is not offered after a tool call, which would be done twice, and not where only a new chat helps', () => {
    const call = { type: 'tool_use', id: 't1', name: 'mcp__zernio__ads_create_campaign', input: {} };
    expect(open(failed([said([{ type: 'text', text: 'I make it.' }, call])]))).toBeNull();
    cleanup();
    expect(open(failed([], 'This chat is too long for the model. Start a new chat and ask again there.'))).toBeNull();
    cleanup();
    // Something came after it.
    expect(open([...failed(), stored(10, 'user.message', { messageId: 'u2', text: 'Hi', images: [], userEmail: null })])).toBeNull();
  });

  it('asks for the image again instead of sending the message without it', async () => {
    const tryAgain = open(failed([], 'Google is busy now.', [{ mediaType: 'image/png', bytes: 1200 }]));
    await act(async () => tryAgain!());
    expect(h.rewindToMessage).not.toHaveBeenCalled();
    expect(screen.getByText(/^That message had an image, and this page can no longer send it/)).toBeTruthy();
  });
});

describe('MadisonChat after the model is used up for today', () => {
  const FAILED_ID = '65f0000000000000000000cd';
  const LITE = { model: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash-Lite' };
  const LINE = 'The model of this workspace is now Gemini 3.5 Flash-Lite. Change it in Settings.';
  const failed = ({ between = [] as ChatEvent[], didNothing = true, otherModel = LITE as object | null } = {}) => [
    stored(1, 'user.message', { messageId: FAILED_ID, text: 'Check spend', images: [], userEmail: 'staff@example.com' }),
    ...between,
    stored(8, 'error', { code: 'cloud_notice', message: 'Used up for today.', kind: 'day', provider: 'gemini', otherModel }),
    stored(9, 'turn.completed', { status: 'error', result: null, ...(didNothing ? { didNothing } : {}) }),
  ];
  const keys = (over: object = {}) => ({ canChange: true, model: { provider: 'gemini', model: null }, ...over });
  let rerender: () => void;
  const open = (events = failed(), { ofSetup = false } = {}) => {
    rerender = show(true, ofSetup);
    stream(events);
    rerender();
    return h.thread.current;
  };
  beforeEach(() => {
    h.keys = keys();
    h.saveModel.mockImplementation(async (model: object) => (h.keys = keys({ model })));
    h.rewindToMessage.mockImplementation(async () =>
      stream([...failed(), stored(10, 'session.rewound', { messageId: FAILED_ID, seq: 1 })]),
    );
  });

  it('changes the model of the workspace, says it in one line, and sends the message once more', async () => {
    const { fix } = open();
    expect(fix!.label).toBe('Switch to Gemini 3.5 Flash-Lite');
    expect(h.thread.current.note).toBeNull();
    await act(async () => fix!.onPress!());
    expect(h.saveModel).toHaveBeenCalledExactlyOnceWith({ provider: 'gemini', model: LITE.model });
    expect(h.sendMessage.mock.calls.map(([call]) => call.draft.text)).toEqual(['Check spend']);
    expect(h.saveModel.mock.invocationCallOrder[0]).toBeLessThan(h.sendMessage.mock.invocationCallOrder[0]!);
    expect(h.thread.current.note).toEqual({ after: 9, message: LINE });
  });

  it('changes this chat alone when it has a model of its own', async () => {
    h.models.menu = { current: { provider: 'gemini', model: 'gemini-3.8-flash' }, chosen: true, groups: [], connectable: [] };
    h.keys = keys({ canChange: false, model: { provider: 'claude', model: null } });
    const { fix } = open();
    expect(fix!.label).toBe('Switch to Gemini 3.5 Flash-Lite');
    await act(async () => fix!.onPress!());
    expect(h.models.choose).toHaveBeenCalledExactlyOnceWith({ provider: 'gemini', model: LITE.model });
    expect(h.saveModel).not.toHaveBeenCalled();
    expect(h.sendMessage).toHaveBeenCalledOnce();
    expect(h.thread.current.note).toBeNull();
  });

  it('has the button only when the page is connected, so that a press always sends the message', () => {
    h.session.current = { ...h.session.current, connection: 'reconnecting' };
    expect(open().fix).toBeNull();
    h.session.current = { ...h.session.current, connection: 'live' };
    rerender();
    expect(h.thread.current.fix).toMatchObject({ label: 'Switch to Gemini 3.5 Flash-Lite' });
  });

  it('sends it one time after two quick presses', async () => {
    const { fix } = open();
    await act(async () => void (await Promise.all([fix!.onPress!(), fix!.onPress!()])));
    expect(h.saveModel).toHaveBeenCalledOnce();
    expect(h.rewindToMessage).toHaveBeenCalledOnce();
    expect(h.sendMessage).toHaveBeenCalledOnce();
  });

  it.each([
    ['a word', { between: [stored(2, 'assistant.message', { messageId: 'a1', content: [{ type: 'text', text: 'I look.' }] })] }],
    ['a call', { didNothing: false }],
  ])('changes the model and does not send the message again after %s', async (_name, over) => {
    const { fix } = open(failed(over));
    await act(async () => fix!.onPress!());
    expect(h.saveModel).toHaveBeenCalledOnce();
    expect(h.rewindToMessage).not.toHaveBeenCalled();
    expect(h.sendMessage).not.toHaveBeenCalled();
    expect(h.thread.current.note?.message).toBe(LINE);
  });

  it('changes the model and sends nothing when the service says that something was done', async () => {
    const { ChatApiError } = await vi.importActual<typeof import('./chat-api')>('./chat-api');
    h.rewindToMessage.mockRejectedValue(
      new ChatApiError({ message: 'Madison may have worked on this message already.', status: 409, param: null }),
    );
    const { fix } = open();
    await act(async () => fix!.onPress!());
    expect(h.rewindToMessage).toHaveBeenCalledExactlyOnceWith({ sessionId: SESSION_ID, messageId: FAILED_ID, ifNothingDone: true });
    expect(h.sendMessage).not.toHaveBeenCalled();
    expect(h.thread.current.note?.message).toBe(LINE);
    expect(screen.getByText('Madison may have worked on this message already.')).toBeTruthy();
  });

  it('keeps the message for "Send again" when the model changed and the sending fails', async () => {
    const { ChatApiError } = await vi.importActual<typeof import('./chat-api')>('./chat-api');
    h.sendMessage.mockRejectedValue(new ChatApiError({ message: 'Madison did not answer.', status: 500, param: null }));
    const { fix } = open();
    await act(async () => fix!.onPress!());
    expect(h.sendMessage).toHaveBeenCalledOnce();
    expect(h.thread.current.note?.message).toBe(LINE);
    expect(screen.getByText('Madison did not answer.')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Queued messages' }).textContent).toContain('Check spend');
  });

  it('sends nothing and says nothing of a change when the model is not saved', async () => {
    h.saveModel.mockRejectedValue(new Error('The choice is not saved. Try again.'));
    const { fix } = open();
    await act(async () => fix!.onPress!());
    expect(h.rewindToMessage).not.toHaveBeenCalled();
    expect(h.thread.current.note).toBeNull();
    expect(screen.getByText('The choice is not saved. Try again.')).toBeTruthy();
    // The button works again.
    h.saveModel.mockImplementation(async (model: object) => (h.keys = keys({ model })));
    await act(async () => h.thread.current.fix!.onPress!());
    expect(h.sendMessage).toHaveBeenCalledOnce();
  });

  it('goes back to the default model as a workspace that chose none', async () => {
    const otherModel = { model: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', isDefault: true };
    h.keys = keys({ model: { provider: 'gemini', model: LITE.model } });
    const { fix } = open(failed({ otherModel }));
    expect(fix!.label).toBe('Switch to Gemini 3.8 Flash');
    await act(async () => fix!.onPress!());
    expect(h.saveModel).toHaveBeenCalledExactlyOnceWith({ provider: 'gemini', model: null });
    expect(h.thread.current.note?.message).toBe('The model of this workspace is now Gemini 3.8 Flash. Change it in Settings.');
    cleanup();
    // It runs on the default already.
    expect(open(failed({ otherModel })).fix).toBeNull();
  });

  it('sends nothing and says nothing in another chat that the person opened while the model is saved', async () => {
    const { fix } = open();
    let saved!: () => void;
    h.saveModel.mockImplementation((model: object) => new Promise((resolve) => (saved = () => resolve((h.keys = keys({ model }))))));
    let press!: Promise<void>;
    await act(async () => void (press = fix!.onPress!()));
    h.active.current = '65f0000000000000000000ff';
    stream([]);
    await act(async () => rerender());
    await act(async () => {
      saved();
      await press;
    });
    expect(h.sendMessage).not.toHaveBeenCalled();
    expect(h.thread.current.note).toBeNull();
  });

  it('offers no other model when both are used up, to a member, during the set-up, or when the workspace changed meanwhile', () => {
    const fixOf = (...how: Parameters<typeof open>) => {
      const { fix } = open(...how);
      cleanup();
      return fix;
    };
    const settings = { label: 'Change model', href: '/settings#keys' };
    expect(fixOf(failed({ otherModel: null }))).toEqual(settings);
    expect(fixOf(failed(), { ofSetup: true })).toMatchObject({ label: 'Change model' });
    h.keys = keys({ canChange: false });
    expect(fixOf()).toBeNull();
    h.keys = keys({ model: { provider: 'claude', model: null } });
    expect(fixOf()).toEqual(settings);
    // Another chat changed it: "Try again" is enough.
    h.keys = keys({ model: { provider: 'gemini', model: LITE.model } });
    expect(fixOf()).toBeNull();
    expect(h.thread.current.onTryAgain).not.toBeNull();
  });
});

describe('MadisonChat after a missing Claude login', () => {
  const login = { state: 'needed', setup: 'computer', kind: null, setting: null };
  const failed = (messageId: string, images: unknown[] = []) => [
    stored(1, 'user.message', { messageId, text: 'Check spend', images, userEmail: 'staff@example.com' }),
    stored(2, 'error', { code: 'login_needed', message: 'Claude needs a login.', login }),
    stored(3, 'turn.completed', { status: 'error', result: null, durationMs: 10, costUsd: 0 }),
  ];
  const FAILED_ID = '65f0000000000000000000cd';

  it('holds later messages, then sends the failed one again once, ahead of them', async () => {
    const rerender = show();
    // Typed while the first message runs, so it waits in the queue.
    stream(failed(FAILED_ID).slice(0, 1));
    rerender();
    await act(async () => {
      await h.composer.current.onSend({ text: 'And Google?', images: [] });
    });
    stream(failed(FAILED_ID));
    await act(async () => rerender());
    expect(h.sendMessage).not.toHaveBeenCalled();
    // It is only in this page, so the browser asks before the page goes away.
    const leaves = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    expect(leaves()).toBe(false);
    h.rewindToMessage.mockImplementation(async () =>
      stream([...failed(FAILED_ID), stored(4, 'session.rewound', { messageId: FAILED_ID, seq: 1 })]),
    );

    await act(async () => {
      await h.thread.current.onSignedIn({ auto: true });
    });

    expect(h.rewindToMessage).toHaveBeenCalledWith({ sessionId: SESSION_ID, messageId: FAILED_ID, ifNothingDone: true });
    await waitFor(() => expect(h.sendMessage).toHaveBeenCalled());
    expect(h.sendMessage.mock.calls.map(([call]) => call.draft.text)).toEqual(['Check spend']);
    expect(screen.getByRole('region', { name: 'Queued messages' }).textContent).toContain('And Google?');
    fireEvent.click(screen.getByRole('button', { name: 'Remove queued message 1' }));
    expect(leaves()).toBe(true);
  });

  it('sends nothing by itself when Madison made a call before the login failed; the person can', async () => {
    const [user, ...end] = failed(FAILED_ID);
    const call = { type: 'tool_use', id: 't1', name: 'mcp__zernio__ads_list_campaigns', input: {} };
    const rerender = show();
    stream([user!, stored(1.5, 'assistant.message', { content: [call] }), ...end]);
    rerender();
    await act(async () => void (await h.thread.current.onSignedIn({ auto: true })));
    expect(h.rewindToMessage).not.toHaveBeenCalled();
    await act(async () => void (await h.thread.current.onSignedIn({ auto: false })));
    expect(h.rewindToMessage).toHaveBeenCalledExactlyOnceWith({ sessionId: SESSION_ID, messageId: FAILED_ID });
  });

  it.each([
    ['the same person', 'Staff@example.com', 'staff@example.com', true],
    ['another person', 'other@example.com', 'staff@example.com', false],
    ['the one owner of an install', LOCAL_OWNER_ID, LOCAL_OWNER_ID, true],
    ['the one owner, for a message from before the name of the owner changed', LOCAL_OWNER_ID, 'staff@example.com', true],
  ])('on the page of %s, sends the message by itself: %s, %s, %s', async (_name, userEmail, sender, sends) => {
    const rerender = show(false, false, userEmail);
    h.rewindToMessage.mockResolvedValue(undefined);
    const [message, ...end] = failed(FAILED_ID);
    stream([{ ...message!, payload: { ...message!.payload, userEmail: sender } }, ...end]);
    rerender();
    await act(async () => void (await h.thread.current.onSignedIn({ auto: true })));
    expect(h.rewindToMessage).toHaveBeenCalledTimes(sends ? 1 : 0);
    if (sends) return;
    expect(h.sendMessage).not.toHaveBeenCalled();
    // Send again stays, for each person.
    await act(async () => void (await h.thread.current.onSignedIn({ auto: false })));
    expect(h.rewindToMessage).toHaveBeenCalledExactlyOnceWith({ sessionId: SESSION_ID, messageId: FAILED_ID });
  });

  it.each([
    ['another tab or person sent the message again first', 404, false, []],
    ['the chat cannot go back', 409, false, ['Check spend']],
    ['the chat is busy, perhaps with the message that another tab sent', 409, true, []],
    ['the service does not answer', 502, false, []],
  ])('when %s (%i, by itself: %s), sends exactly what is still missing', async (_name, status, auto, sent) => {
    const rerender = show();
    stream(failed(FAILED_ID));
    rerender();
    const { ChatApiError } = await vi.importActual<typeof import('./chat-api')>('./chat-api');
    h.rewindToMessage.mockRejectedValue(new ChatApiError({ message: 'no', status, param: null }));
    await act(async () => {
      await h.thread.current.onSignedIn({ auto });
    });
    expect(h.sendMessage.mock.calls.map(([call]) => call.draft.text)).toEqual(sent);
  });

  it('sends nothing when the failure is gone by the time the check answers', async () => {
    const rerender = show();
    stream(failed(FAILED_ID));
    rerender();
    const clicked = h.thread.current.onSignedIn;
    stream([...failed(FAILED_ID), stored(4, 'session.rewound', { messageId: FAILED_ID, seq: 1 })]);
    rerender();
    await act(async () => {
      await clicked({ auto: true });
    });
    expect(h.rewindToMessage).not.toHaveBeenCalled();
    expect(h.sendMessage).not.toHaveBeenCalled();
  });

  it('sends a text by itself only once: when Claude refuses it again, only the button sends it', async () => {
    const rerender = show();
    h.rewindToMessage.mockResolvedValue(undefined);
    stream(failed(FAILED_ID));
    rerender();
    await act(async () => void (await h.thread.current.onSignedIn({ auto: true })));
    expect(h.rewindToMessage).toHaveBeenCalledTimes(1);
    stream(failed('65f0000000000000000000ce'));
    await act(async () => rerender());
    await act(async () => void (await h.thread.current.onSignedIn({ auto: true })));
    expect(h.rewindToMessage).toHaveBeenCalledTimes(1);
    await act(async () => void (await h.thread.current.onSignedIn({ auto: false })));
    expect(h.rewindToMessage).toHaveBeenCalledTimes(2);
  });

  it('asks for the image again instead of sending the message without it', async () => {
    const rerender = show();
    stream(failed(FAILED_ID, [{ mediaType: 'image/png', bytes: 1200 }]));
    rerender();
    await act(async () => {
      await h.thread.current.onSignedIn({ auto: true });
    });
    expect(h.rewindToMessage).not.toHaveBeenCalled();
    expect(h.sendMessage).not.toHaveBeenCalled();
    expect(screen.getByText(/attach it and send the message again/)).toBeTruthy();
  });

  it('sends a new message at once while the queue stands still', async () => {
    const rerender = show();
    stream(failed(FAILED_ID).slice(0, 1));
    rerender();
    await act(async () => {
      await h.composer.current.onSend({ text: 'And Google?', images: [] });
    });
    stream(failed(FAILED_ID));
    await act(async () => rerender());
    await act(async () => {
      await h.composer.current.onSend({ text: 'Check spend, with the image', images: [] });
    });
    expect(h.sendMessage.mock.calls.map(([call]) => call.draft.text)).toEqual(['Check spend, with the image']);
  });
});

describe('MadisonChat staged decision', () => {
  it('sends a decision at once while the browser is offline, so that it fails now and is not published later by itself', async () => {
    show();
    h.decideStaged.mockRejectedValue(new Error('no network'));
    onlineManager.setOnline(false);
    try {
      await act(async () => {
        h.staged.current.onDecide('approve');
      });
      await waitFor(() => expect(h.staged.current.decisionError).toBe('no network'));
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('gives a refused publish to the sidebar, also when a message goes out before the answer, and clears it on the next message', async () => {
    const rerender = show();
    let refuse: (error: Error) => void = () => {};
    h.decideStaged.mockImplementation(
      () =>
        new Promise<void>((_resolve, reject) => {
          refuse = reject;
        }),
    );
    await act(async () => {
      h.staged.current.onDecide('approve');
    });
    await sendAndAnswer(rerender);
    expect(h.staged.current.decisionError).toBeNull();

    await act(async () => {
      refuse(new Error('over the limit of 40,000'));
    });
    await waitFor(() => expect(h.staged.current.decisionError).toBe('over the limit of 40,000'));

    await act(async () => {
      await h.composer.current.onSend({ text: 'Move the detail', images: [] });
    });
    await waitFor(() => expect(h.staged.current.decisionError).toBeNull());
  });

  it('shows the comparison of a refused publish, publishes over it, and drops it once a turn stages another set', async () => {
    h.session.current = { ...h.session.current, transcript: { ...h.session.current.transcript, stagedVersion: 'm1' } };
    const rerender = show();
    const conflictOver = (now: string) =>
      new ChatApiError({
        message: 'knowledge/a.md changed',
        status: 409,
        param: null,
        details: { conflict: { version: 'm1', files: [{ path: 'knowledge/a.md', now }] } },
      });
    h.decideStaged.mockRejectedValueOnce(conflictOver('e2')).mockRejectedValueOnce(conflictOver('e3'));
    await act(async () => h.staged.current.onDecide('approve'));
    await waitFor(() => expect(h.staged.current.conflict).toMatchObject({ files: [{ now: 'e2' }] }));
    expect(h.staged.current.conflictAgain).toBe(false);

    const seen = h.staged.current.conflict!;
    await act(async () => h.staged.current.onDecide('approve', seen));
    expect(h.decideStaged.mock.calls[0]![0]).toMatchObject({ decision: 'approve', version: 'm1' });
    expect(h.decideStaged.mock.calls[1]![0]).toMatchObject({ decision: 'approve', over: seen });
    await waitFor(() => expect(h.staged.current.conflict).toMatchObject({ files: [{ now: 'e3' }] }));
    expect(h.staged.current.conflictAgain).toBe(true);

    // Another tab's turn staged a new set: the old comparison says nothing about it.
    h.session.current = { ...h.session.current, transcript: { ...h.session.current.transcript, staged: [] } };
    rerender();
    expect(h.staged.current.conflict).toBeNull();
  });
});

it('gives the open chat and its row in the list the same state, from the click to the end, and also with a lost connection', async () => {
  const row = { id: SESSION_ID, title: 'Spend', status: 'idle', lastTurn: null, lastSeq: 0 };
  h.listed.current = [
    row,
    { ...row, id: 'other', status: 'idle', lastTurn: 'error' },
    { ...row, id: 'asks', status: 'running', asks: true },
  ];
  const rerender = show();
  const states = () => [h.thread.current.state, h.rows.current[0].state];
  const go = (events: ChatEvent[], connection = 'live') => {
    h.session.current = { ...h.session.current, transcript: play(events), connection } as typeof h.session.current;
    rerender();
    return states();
  };
  expect(states()).toEqual([null, null]);
  expect(h.rows.current[1].state).toBe('failed');
  // Hosted, the card of another chat is open before its status says so.
  expect(h.rows.current[2].state).toBe('waiting');
  await act(async () => void (await h.composer.current.onSend({ text: 'Check spend', images: [] })));
  expect(states()).toEqual(['working', 'working']);
  const messageId = h.sendMessage.mock.calls[0][0].messageId as string;
  const asked = stored(1, 'user.message', { messageId, text: 'Check spend', images: [], userEmail: null });
  const running = stored(2, 'session.status', { status: 'running' });
  expect(go([asked])).toEqual(['working', 'working']);
  expect(go([asked, running])).toEqual(['working', 'working']);
  expect(go([asked, running], 'reconnecting')).toEqual(['working', 'working']);
  const card = stored(3, 'request.opened', { requestId: 'q1', kind: 'question', toolUseId: 't1', questions: [] });
  expect(go([asked, running, card])).toEqual(['waiting', 'waiting']);
  const ended = stored(4, 'turn.completed', { status: 'interrupted', result: null, durationMs: 1, costUsd: 0 });
  expect(go([asked, running, card, ended, stored(5, 'session.status', { status: 'idle' })])).toEqual(['stopped', 'stopped']);
  // The chat cannot be read any more: the page does not say that it works, and the list goes by what it knows itself.
  expect(go([asked, running], 'failed')).toEqual([null, null]);
  h.listed.current = [];
});

it('opens a chat again whose history did not load, back in the address; a chat with messages keeps them and has no such button', () => {
  const kept = h.session.current;
  const reload = vi.fn();
  const failed = { ...kept, connection: 'failed', error: 'Madison does not answer right now.', reload };
  h.session.current = { ...failed, transcript: play([]) } as typeof kept;
  const rerender = show();
  expect(new URLSearchParams(window.location.search).get('conversation')).toBeNull();
  act(() => h.thread.current.onReload?.());
  expect(reload).toHaveBeenCalledOnce();
  expect(new URLSearchParams(window.location.search).get('conversation')).toBe(SESSION_ID);

  // It fails again, and loads by itself when the network is back.
  h.session.current = { ...failed, connection: 'loading' } as typeof kept;
  rerender();
  h.session.current = { ...failed, transcript: play([]) } as typeof kept;
  rerender();
  expect(new URLSearchParams(window.location.search).get('conversation')).toBeNull();
  h.session.current = { ...kept, connection: 'live' } as typeof kept;
  rerender();
  expect(new URLSearchParams(window.location.search).get('conversation')).toBe(SESSION_ID);

  h.session.current = {
    ...failed,
    transcript: play([stored(1, 'user.message', { messageId: 'm1', text: 'Hi', images: [] })]),
  } as typeof kept;
  rerender();
  expect(h.thread.current.onReload).toBeNull();
  h.session.current = kept;
  window.history.replaceState(null, '', '/');
});
