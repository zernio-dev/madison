// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AccountsProvider } from '../platform';
import { ConversationSidebar } from './ConversationSidebar';

type Props = Parameters<typeof ConversationSidebar>[0];
type Listed = Props['conversations'][number];

const chat = (id: string, title: string, more: Partial<Listed> = {}): Listed => ({
  id,
  title,
  status: 'idle',
  lastTurn: null,
  lastSeq: 0,
  routineId: null,
  routineName: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  state: null,
  unread: false,
  ...more,
});

const ROUTINE: Props['routines'][number] = {
  id: 'r1',
  name: 'Weekly look',
  prompt: 'Look at last week',
  userEmail: 'mia@example.com',
  createdAt: '2026-12-01T09:00:00.000Z',
  updatedAt: '2026-12-01T09:00:00.000Z',
  kind: 'routine',
  scope: null,
  schedule: null,
  thread: 'new',
  threadSessionId: null,
  enabled: true,
  nextRunAt: null,
  lastRunAt: null,
  lastSessionId: null,
  lastError: null,
};

const did = {
  onCreate: vi.fn(),
  onSelect: vi.fn(),
  onRename: vi.fn(),
  onMarkUnread: vi.fn(),
  onMarkRead: vi.fn(),
  onDelete: vi.fn(),
  onRunRoutine: vi.fn(),
  onCreateRoutine: vi.fn(),
  onEditRoutine: vi.fn(),
  onDeleteRoutine: vi.fn(),
  onSetRoutineEnabled: vi.fn(),
};

function show(conversations: Listed[], more: Partial<Props> = {}) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AccountsProvider value={[{ customerId: '111', platform: 'google' }]}>
        <ConversationSidebar
          userId="user-1"
          conversations={conversations}
          activeId={null}
          drafting={false}
          routines={[]}
          width={{ width: 256, minWidth: 208, maxWidth: 480, resize: () => {}, reset: () => {} }}
          {...did}
          {...more}
        />
      </AccountsProvider>
    </QueryClientProvider>,
  );
}

const opener = () => screen.getByRole('button', { name: /^Conversations/ });
const openDrawer = async () => {
  opener().focus();
  fireEvent.click(opener());
  return within(await screen.findByRole('dialog', { name: 'Conversations' }));
};
const openMenu = async (drawer: Awaited<ReturnType<typeof openDrawer>>, title: string) => {
  fireEvent.pointerDown(drawer.getByRole('button', { name: `More for ${title}` }), { button: 0, ctrlKey: false });
  return within(await screen.findByRole('menu'));
};

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ accounts: [], items: [], commands: [], references: [] })),
  );
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('the list of chats where it has no room beside the chat', () => {
  it('opens in a drawer, and choosing a chat closes it and gives the focus back', async () => {
    show([chat('a', 'Brand campaign'), chat('b', 'Search terms')]);
    const drawer = await openDrawer();
    expect(screen.getAllByText('Search terms')).toHaveLength(1);
    fireEvent.click(drawer.getByRole('button', { name: 'Search terms' }));
    expect(did.onSelect).toHaveBeenCalledWith('b');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener()));
  });

  it('says with no chat that there is none', async () => {
    show([]);
    expect((await openDrawer()).getByText('No conversations yet.')).toBeTruthy();
  });

  it('shows on its button that another chat waits, and not the open one', () => {
    show([chat('a', 'Brand campaign', { state: 'working' }), chat('b', 'Search terms', { state: 'waiting' })], { activeId: 'a' });
    expect(opener().textContent).toContain('Waiting for you');
    cleanup();
    show([chat('a', 'Brand campaign', { state: 'waiting' })], { activeId: 'a' });
    expect(opener().textContent?.trim()).toBe('Conversations');
  });

  it('asks before a delete, and the drawer stays open after it', async () => {
    show([chat('a', 'Brand campaign')]);
    const drawer = await openDrawer();
    fireEvent.click((await openMenu(drawer, 'Brand campaign')).getByRole('menuitem', { name: 'Delete' }));
    const question = within(await screen.findByRole('dialog', { name: /Delete conversation\?/ }));
    expect(did.onDelete).not.toHaveBeenCalled();
    fireEvent.click(question.getByRole('button', { name: 'Delete' }));
    expect(did.onDelete).toHaveBeenCalledWith(['a']);
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Conversations' })).toBeTruthy());
  });

  it('renames in the row; Escape leaves the field and not the drawer', async () => {
    show([chat('a', 'Brand campaign')]);
    const drawer = await openDrawer();
    fireEvent.click((await openMenu(drawer, 'Brand campaign')).getByRole('menuitem', { name: 'Rename' }));
    fireEvent.keyDown(await drawer.findByRole('textbox', { name: 'Conversation name' }), { key: 'Escape' });
    await waitFor(() => expect(drawer.queryByRole('textbox')).toBeNull());
    expect(screen.getByRole('dialog', { name: 'Conversations' })).toBeTruthy();
    expect(did.onRename).not.toHaveBeenCalled();
    fireEvent.click((await openMenu(drawer, 'Brand campaign')).getByRole('menuitem', { name: 'Rename' }));
    const field = await drawer.findByRole('textbox', { name: 'Conversation name' });
    fireEvent.change(field, { target: { value: 'Brand, December' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(did.onRename).toHaveBeenCalledWith('a', 'Brand, December');
  });

  it('starts a new chat from the line and from the drawer, which closes', async () => {
    show([chat('a', 'Brand campaign')]);
    fireEvent.click(screen.getAllByRole('button', { name: 'New chat' }).at(-1)!);
    expect(did.onCreate).toHaveBeenCalledTimes(1);
    fireEvent.click((await openDrawer()).getByRole('button', { name: 'New chat' }));
    expect(did.onCreate).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  describe('the back button of the phone', () => {
    const id = 'a'.repeat(24);
    const address = () => window.location.pathname + window.location.search;
    /** The place in the history that is on top now, which a browser with a back button would go to. */
    const back = async () => {
      const moved = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
      window.history.back();
      await moved;
    };
    beforeEach(() => window.history.pushState(null, '', '/chat'));

    it('closes the list and stays on the page, with the address of the chat that is open', async () => {
      show([chat(id, 'Brand campaign')], { activeId: id });
      await openDrawer();
      await back();
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(address()).toBe(`/chat?conversation=${id}`);
    });

    it('closes the field of a name first and then the list, and makes no place in the history without a tap', async () => {
      show([chat(id, 'Brand campaign')], { activeId: id });
      const drawer = await openDrawer();
      fireEvent.click((await openMenu(drawer, 'Brand campaign')).getByRole('menuitem', { name: 'Rename' }));
      await drawer.findByRole('textbox', { name: 'Conversation name' });
      const push = vi.spyOn(window.history, 'pushState');
      await back();
      await waitFor(() => expect(drawer.queryByRole('textbox')).toBeNull());
      expect(screen.getByRole('dialog', { name: 'Conversations' })).toBeTruthy();
      await back();
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(push).not.toHaveBeenCalled();
      expect(did.onRename).not.toHaveBeenCalled();
      push.mockRestore();
    });

    it('is no yes to the question before a delete', async () => {
      show([chat(id, 'Brand campaign')]);
      const drawer = await openDrawer();
      fireEvent.click((await openMenu(drawer, 'Brand campaign')).getByRole('menuitem', { name: 'Delete' }));
      await screen.findByRole('dialog', { name: /Delete conversation/ });
      await back();
      await waitFor(() => expect(screen.queryByRole('dialog', { name: /Delete conversation/ })).toBeNull());
      expect(did.onDelete).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog', { name: 'Conversations' })).toBeTruthy();
    });

    it('keeps a form that saves, and gives it its place in the history again at the next tap', async () => {
      did.onEditRoutine.mockReturnValueOnce(new Promise(() => {}));
      show([chat(id, 'Brand campaign')], { routines: [ROUTINE] });
      const drawer = await openDrawer();
      fireEvent.pointerDown(drawer.getByRole('button', { name: 'More for Weekly look' }), { button: 0, ctrlKey: false });
      fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Edit' }));
      const form = (await drawer.findByLabelText(/^Name/)).closest('form')!;
      fireEvent.submit(form);
      await waitFor(() => expect(did.onEditRoutine).toHaveBeenCalledTimes(1));
      const push = vi.spyOn(window.history, 'pushState');
      await back();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(form.isConnected).toBe(true);
      // A place that is made with no tap does not hold a phone on the page: the next tap makes it.
      expect(push).not.toHaveBeenCalled();
      fireEvent.click(form);
      await waitFor(() => expect(push).toHaveBeenCalledTimes(1));
      fireEvent.click(form);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(push).toHaveBeenCalledTimes(1);
      push.mockRestore();
    });

    it('does not move in the history when one tap leaves the field of a name and opens a form', async () => {
      show([chat(id, 'Brand campaign')]);
      const drawer = await openDrawer();
      fireEvent.click((await openMenu(drawer, 'Brand campaign')).getByRole('menuitem', { name: 'Rename' }));
      const field = await drawer.findByRole('textbox', { name: 'Conversation name' });
      const moves = [vi.spyOn(window.history, 'go'), vi.spyOn(window.history, 'pushState')];
      const button = drawer.getByRole('button', { name: 'New routine' });
      fireEvent.blur(field);
      fireEvent.click(button);
      await drawer.findByLabelText(/^Name/);
      await new Promise((resolve) => setTimeout(resolve, 20));
      for (const move of moves) {
        expect(move).not.toHaveBeenCalled();
        move.mockRestore();
      }
    });

    it('leaves the page at the next press once the list was closed in another way', async () => {
      window.history.replaceState(null, '', '/rules');
      window.history.pushState(null, '', '/chat');
      show([chat(id, 'Brand campaign')]);
      const drawer = await openDrawer();
      const own = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
      fireEvent.click(drawer.getByRole('button', { name: 'Brand campaign' }));
      await own;
      expect(window.location.pathname).toBe('/chat');
      await back();
      // Another page has its own address: nothing of the chat is written in it.
      expect(address()).toBe('/rules');
    });

    it('names the open chat also in an older place of the page', async () => {
      window.history.replaceState(null, '', `/chat?conversation=${'b'.repeat(24)}`);
      window.history.pushState(null, '', `/chat?conversation=${id}`);
      show([chat(id, 'Brand campaign')], { activeId: id });
      await back();
      expect(address()).toBe(`/chat?conversation=${id}`);
    });
  });

  it('a phone that is turned keeps an open form, and closes the list once the form is closed', async () => {
    const heard = new Set<() => void>();
    const wide = {
      matches: false,
      addEventListener: (_: string, listener: () => void) => heard.add(listener),
      removeEventListener: (_: string, listener: () => void) => heard.delete(listener),
    };
    vi.stubGlobal('matchMedia', () => wide);
    show([chat('a', 'Brand campaign')]);
    const drawer = await openDrawer();
    fireEvent.click((await openMenu(drawer, 'Brand campaign')).getByRole('menuitem', { name: 'Rename' }));
    const field = await drawer.findByRole('textbox', { name: 'Conversation name' });
    fireEvent.change(field, { target: { value: 'Brand, Dec' } });
    wide.matches = true;
    act(() => heard.forEach((listener) => listener()));
    expect((drawer.getByRole('textbox', { name: 'Conversation name' }) as HTMLInputElement).value).toBe('Brand, Dec');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(did.onRename).toHaveBeenCalledWith('a', 'Brand, Dec');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a routine that starts closes the list at the press, and not later over a form that the person has opened', async () => {
    let started = () => {};
    did.onRunRoutine.mockReturnValueOnce(new Promise<void>((resolve) => (started = resolve)));
    show([chat('a', 'Brand campaign')], { routines: [ROUTINE] });
    fireEvent.click((await openDrawer()).getByRole('button', { name: 'Run Weekly look' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await openDrawer();
    await act(async () => started());
    expect(screen.getByRole('dialog', { name: 'Conversations' })).toBeTruthy();
  });
});
