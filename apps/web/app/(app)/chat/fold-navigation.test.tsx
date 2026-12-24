// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from '@/components/shell/AppShell';
import { ConfirmProvider } from '@/components/ui/confirm-dialog';
import { DEMO_AD_CHANGES } from './demo-ad-changes';
import { StagedChangesSidebar } from './StagedChangesSidebar';

vi.mock('next/navigation', () => ({ usePathname: () => '/chat' }));
vi.mock('@/libs/auth/client', () => ({ authClient: { signOut: vi.fn() } }));
vi.mock('@/components/ui/resize-handle', () => ({ ResizeHandle: () => null }));

/** The window: a new width tells every media query that now has another answer. */
const listeners = new Set<() => void>();
function setWidth(width: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  act(() => listeners.forEach((listener) => listener()));
}
const matches = (query: string) => {
  const width = /\((min|max)-width: ([\d.]+)(px|rem)\)/.exec(query);
  if (!width) return false;
  const [, side, size, unit] = width;
  const px = Number(size) * (unit === 'rem' ? 16 : 1);
  return side === 'min' ? window.innerWidth >= px : window.innerWidth <= px;
};

/** What each chat has staged; `held` keeps the answers back until they are let go. */
const staged: Record<string, unknown[]> = {};
let held: (() => void)[] | null = null;
const letGo = async () => {
  const waiting = held ?? [];
  held = null;
  await act(async () => waiting.forEach((answer) => answer()));
};

beforeEach(() => {
  held = null;
  Object.assign(staged, { full: [DEMO_AD_CHANGES.budget], other: [DEMO_AD_CHANGES.budget], bare: [] });
  setWidth(1440);
  document.cookie = 'sidebar_state=; max-age=0; path=/';
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return matches(query);
    },
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  }));
  vi.stubGlobal('fetch', async (url: string) => {
    if (held) await new Promise<void>((go) => held!.push(go));
    if (String(url).includes('/lost')) return Response.json({ error: 'Not found' }, { status: 404 });
    const chat = /sessions\/([^/]+)/.exec(String(url))![1]!;
    return Response.json(
      String(url).includes('/pushed-changes') ? { changes: [], more: false } : { changes: staged[chat], canDecide: true },
    );
  });
});
afterEach(() => {
  cleanup();
  listeners.clear();
  vi.unstubAllGlobals();
});

type Chat = { id: string; loading?: boolean; unread?: boolean; busy?: boolean; files?: boolean };
const FILE = { path: 'knowledge/a.md', status: 'modified' as const, additions: 1, deletions: 0, diff: '' };

/** The app with a chat in it, or a page with no chat; `open` moves to another one. */
function app(first: Chat | null) {
  const client = new QueryClient();
  const page = (chat: Chat | null) => (
    <QueryClientProvider client={client}>
      <ConfirmProvider>
        <AppShell user={{ name: 'Staff Member', email: 'staff@example.com' }}>
          {chat ? (
            <StagedChangesSidebar
              key={chat.id}
              sessionId={chat.id}
              loading={chat.loading}
              unread={chat.unread}
              staged={chat.files ? [FILE] : []}
              lastDecision={null}
              busy={chat.busy ?? false}
              deciding={false}
              decisionError={null}
              width={{ width: 320 } as never}
              onDecide={() => {}}
              plan={null}
              reports={[]}
              onOpenReport={() => {}}
            />
          ) : (
            <p>Another page</p>
          )}
        </AppShell>
      </ConfirmProvider>
    </QueryClientProvider>
  );
  const { rerender } = render(page(first));
  return { open: (chat: Chat | null) => act(async () => rerender(page(chat))) };
}
const toggle = () => screen.getByRole('button', { name: 'Toggle sidebar' });
const navigation = () => (toggle().getAttribute('aria-expanded') === 'true' ? 'open' : 'folded');
const panel = () => screen.findByRole('button', { name: 'Confirm 1 change' });
/** The answers that came are drawn, and what they changed in the navigation too: it opens a moment after the panel went. */
const settle = () => act(() => new Promise((done) => setTimeout(done, 500)));
/** Every state of the navigation from now on, one after the other. */
function record() {
  const seen = [navigation()];
  const observer = new MutationObserver(() => {
    if (seen.at(-1) !== navigation()) seen.push(navigation());
  });
  observer.observe(toggle(), { attributes: true });
  return seen;
}

describe('the navigation beside the changes panel', () => {
  it('folds when the panel comes and opens when it goes, and the saved choice does not change', async () => {
    const { open } = app({ id: 'full' });
    expect(navigation()).toBe('open');
    await panel();
    expect(navigation()).toBe('folded');
    await open(null);
    await settle();
    expect(navigation()).toBe('open');
    expect(document.cookie).toBe('');
  });

  it('stays open in a chat with no panel', async () => {
    app({ id: 'bare' });
    const seen = record();
    await settle();
    expect(seen).toEqual(['open']);
  });

  it('opens again for a chat that cannot be read, and stays folded beside the error of a list in one that can', async () => {
    const { open } = app({ id: 'full' });
    await panel();
    await open({ id: 'lost', unread: true });
    await settle();
    expect(screen.queryByRole('complementary', { name: 'Changes' })).toBeNull();
    expect(navigation()).toBe('open');
    await open({ id: 'lost', unread: false });
    await settle();
    expect(screen.getByRole('complementary', { name: 'Changes' })).toBeTruthy();
    expect(navigation()).toBe('folded');
  });

  it('stays folded after the panel for a person who had folded it', async () => {
    const { open } = app(null);
    fireEvent.click(toggle());
    await open({ id: 'full' });
    await panel();
    expect(navigation()).toBe('folded');
    await open(null);
    await settle();
    expect(navigation()).toBe('folded');
    expect(document.cookie).toBe('sidebar_state=false');
  });

  it.each([
    ['the toggle', () => fireEvent.click(toggle())],
    ['Ctrl+B', () => fireEvent.keyDown(window, { key: 'b', ctrlKey: true })],
    ['Cmd+B', () => fireEvent.keyDown(window, { key: 'b', metaKey: true })],
  ])('goes by the person after %s, until the panel goes and comes again', async (_name, press) => {
    const { open } = app({ id: 'full' });
    await panel();
    press();
    expect(navigation()).toBe('open');
    // Another chat with the panel is no new panel.
    await open({ id: 'other' });
    await panel();
    expect(navigation()).toBe('open');
    // Folded by the person: it does not open by itself.
    press();
    await open({ id: 'bare' });
    await settle();
    expect(navigation()).toBe('folded');
    press();
    // A new panel for a person who has the navigation open: it folds again.
    await open({ id: 'full' });
    await panel();
    expect(navigation()).toBe('folded');
  });

  it('does not move from one chat with the panel to another, also while the other one is read', async () => {
    const { open } = app({ id: 'full' });
    await panel();
    const seen = record();
    held = [];
    await open({ id: 'other', loading: true });
    await settle();
    expect(screen.queryByRole('complementary', { name: 'Changes' })).toBeNull();
    await letGo();
    await settle();
    await open({ id: 'other' });
    await panel();
    await open({ id: 'full' });
    await panel();
    expect(seen).toEqual(['folded']);
  });

  it('opens one time from a chat with the panel to one without, when that one is read', async () => {
    const { open } = app({ id: 'full' });
    await panel();
    const seen = record();
    await open({ id: 'bare', loading: true });
    await settle();
    expect(seen).toEqual(['folded']);
    await open({ id: 'bare' });
    await settle();
    expect(seen).toEqual(['folded', 'open']);
  });

  it('moves one time in a turn, also when the panel comes and goes while Madison works', async () => {
    const { open } = app({ id: 'bare', busy: true });
    await settle();
    const seen = record();
    for (const files of [true, false, true, false]) {
      await open({ id: 'bare', busy: true, files });
      await settle();
    }
    expect(seen).toEqual(['open', 'folded']);
    // The files come a while after the turn.
    await open({ id: 'bare' });
    await settle();
    await settle();
    await open({ id: 'bare', files: true });
    await settle();
    expect(seen).toEqual(['open', 'folded']);
    // The next turn leaves nothing.
    await open({ id: 'bare', busy: true });
    await open({ id: 'bare' });
    await settle();
    expect(seen).toEqual(['open', 'folded']);
    await waitFor(() => expect(seen).toEqual(['open', 'folded', 'open']), { timeout: 5000 });
  }, 15_000);

  it('opens in a busy chat that never had the panel, from one that has it', async () => {
    const { open } = app({ id: 'full' });
    await panel();
    await open({ id: 'bare', busy: true });
    await settle();
    expect(navigation()).toBe('open');
  });

  it('moves only while the window is wide enough to have the panel beside the chat', async () => {
    setWidth(1279);
    app({ id: 'full' });
    await panel();
    expect(navigation()).toBe('open');
    setWidth(1280);
    expect(navigation()).toBe('folded');
    setWidth(1100);
    await settle();
    expect(navigation()).toBe('open');
  });

  it('does not touch the sheet of a phone', async () => {
    setWidth(390);
    app({ id: 'full' });
    await panel();
    expect(navigation()).toBe('folded');
    fireEvent.click(toggle());
    expect(within(screen.getByRole('dialog')).getByRole('link', { name: 'Chat' })).toBeTruthy();
    expect(document.cookie).toBe('');
  });

  it('keeps the focus on the link that has it', async () => {
    app({ id: 'full' });
    const link = screen.getByRole('link', { name: 'Brain' });
    link.focus();
    await panel();
    await waitFor(() => expect(navigation()).toBe('folded'));
    expect(document.activeElement).toBe(link);
  });
});
