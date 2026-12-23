// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ pathname: '/chat' }));
vi.mock('next/navigation', () => ({ usePathname: () => h.pathname }));
vi.mock('@/libs/auth/client', () => ({ authClient: { signOut: vi.fn() } }));
const crisp = vi.hoisted(() => ({ openCrisp: vi.fn(async () => true), forgetSupportChat: vi.fn(), dropChatOfOthers: vi.fn() }));
vi.mock('@/libs/support-chat/crisp', () => crisp);

import userEvent from '@testing-library/user-event';
import { toast } from '@/components/ui/sonner';
import { authClient } from '@/libs/auth/client';
import { ZERNIO_SUPPORT } from '@/libs/site-links';
import { AppShell } from '../AppShell';
import { SupportChatProvider, useSupportChat } from '../SupportChat';
import { ThemeProvider } from '../ThemeProvider';
import { initialsOf } from '../UserMenu';

const user = { name: 'Staff Member', email: 'staff@example.com' };
const shell = () => (
  <AppShell user={user}>
    <p>Page</p>
  </AppShell>
);

function setWidth(width: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  window.matchMedia = vi.fn().mockReturnValue({ matches: width < 1024, addEventListener: vi.fn(), removeEventListener: vi.fn() });
}

beforeEach(() => {
  h.pathname = '/chat';
});

afterEach(() => {
  setWidth(1024);
});

describe('AppShell top bar', () => {
  it('names the page and folds the sidebar on a desktop', () => {
    setWidth(1440);
    render(shell());
    const breadcrumb = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(breadcrumb.textContent).toBe('Chat');
    const toggle = screen.getByRole('button', { name: 'Toggle sidebar' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('opens the nav on a phone, where the sidebar is a sheet, and closes it when a link moves to another page', () => {
    setWidth(375);
    const { rerender } = render(shell());
    expect(screen.queryByRole('link', { name: 'Brain' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Toggle sidebar' }));
    expect(screen.getByRole('link', { name: 'Brain' })).toBeTruthy();
    h.pathname = '/brain';
    act(() => rerender(shell()));
    expect(screen.queryByRole('link', { name: 'Brain' })).toBeNull();
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' }).textContent).toBe('Brain');
  });

  it('links a report back to Chat', () => {
    setWidth(1440);
    h.pathname = '/reports/0123456789abcdef01234567';
    render(shell());
    const breadcrumb = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(breadcrumb.textContent).toBe('Chat/Report');
    expect(within(breadcrumb).getByRole('link', { name: 'Chat' }).getAttribute('href')).toBe('/chat');
  });
});

describe('AppShell until the set-up is finished', () => {
  it('has no page of the app, but the menu of the person with Log out and no Settings', async () => {
    setWidth(1440);
    h.pathname = '/setup';
    render(
      <AppShell user={user} setupOnly setupTab accountsTab settingsTab settingsBadge={<b>To do</b>}>
        <p>Page</p>
      </AppShell>,
    );
    for (const name of ['Set up', 'Monitoring', 'Chat', 'Rules', 'Brain', 'Ad accounts'])
      expect(screen.queryByRole('link', { name })).toBeNull();
    expect(screen.queryByText('To do')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /^Account of / }));
    expect(await screen.findByRole('menuitem', { name: 'Log out' })).toBeTruthy();
    // Who is logged in, and the way to support, also with no support chat.
    expect(within(screen.getByRole('menu')).getByText(user.email)).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Contact support' }).getAttribute('href')).toBe(ZERNIO_SUPPORT);
    expect(screen.queryByRole('menuitem', { name: 'Settings' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Your data' })).toBeNull();
  });

  it('gives the owner of a hosted workspace the way to its export and delete, only until Settings is there', async () => {
    setWidth(1440);
    h.pathname = '/setup';
    for (const setupOnly of [true, false]) {
      render(
        <AppShell user={user} setupOnly={setupOnly} settingsTab yourData>
          <p>Page</p>
        </AppShell>,
      );
      await userEvent.click(screen.getByRole('button', { name: /^Account of / }));
      await screen.findByRole('menuitem', { name: 'Log out' });
      expect(screen.queryByRole('menuitem', { name: 'Your data' })?.getAttribute('href') ?? null).toBe(
        setupOnly ? '/setup/your-data' : null,
      );
      expect(screen.queryByRole('menuitem', { name: 'Settings' }) !== null).toBe(!setupOnly);
      cleanup();
    }
  });
});

describe('AppShell nav sheet on a phone', () => {
  it('opens from the page name too', () => {
    setWidth(375);
    render(shell());
    const name = within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('button', { name: 'Chat' });
    expect(name.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(name);
    expect(screen.getByRole('link', { name: 'Brain' })).toBeTruthy();
  });

  it('closes on a tap on the link of the page already open', () => {
    setWidth(375);
    render(shell());
    fireEvent.click(screen.getByRole('button', { name: 'Toggle sidebar' }));
    fireEvent.click(screen.getByRole('link', { name: 'Chat' }));
    expect(screen.queryByRole('link', { name: 'Brain' })).toBeNull();
  });
});

describe('AppShell nav', () => {
  it('has no Proposals link, and every other area', () => {
    setWidth(1440);
    render(shell());
    expect(screen.queryByRole('link', { name: 'Proposals' })).toBeNull();
    for (const name of ['Monitoring', 'Rules', 'Chat', 'Brain']) expect(screen.getByRole('link', { name })).toBeTruthy();
  });
});

describe('AppShell Set up tab', () => {
  it('shows Set up first while the set-up was never done', () => {
    setWidth(1440);
    h.pathname = '/';
    render(
      <AppShell user={user} settingsBadge={<span />} setupTab>
        <p>Page</p>
      </AppShell>,
    );
    const links = screen.getAllByRole('link').map((link) => link.textContent);
    expect(links.indexOf('Set up')).toBe(links.indexOf('Monitoring') - 1);
    expect(screen.getByRole('link', { name: 'Set up' }).getAttribute('href')).toBe('/setup');
  });

  it('has no app around the set-up page, and a way back to the app once it is open', () => {
    setWidth(1440);
    h.pathname = '/setup';
    const shellOf = (setupOnly: boolean) => (
      <AppShell user={user} setupTab setupOnly={setupOnly} companyName="Example Co">
        <p>Page</p>
      </AppShell>
    );
    const { rerender } = render(shellOf(false));
    expect(screen.getByText('Page')).toBeTruthy();
    expect(screen.getByTestId('company-name').textContent).toBe('Example Co');
    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Toggle sidebar' })).toBeNull();
    for (const name of ['Set up', 'Monitoring', 'Chat']) expect(screen.queryByRole('link', { name })).toBeNull();
    expect(screen.getByRole('link', { name: 'Close the set-up' }).getAttribute('href')).toBe('/');
    // Not finished: there is no app to go back to.
    rerender(shellOf(true));
    expect(screen.queryByRole('link', { name: 'Close the set-up' })).toBeNull();
    expect(screen.getByRole('button', { name: /^Account of / })).toBeTruthy();
  });

  it('shows Ad accounts after Brain, for the product app only', () => {
    setWidth(1440);
    h.pathname = '/ad-accounts';
    const shell = (accountsTab: boolean) => (
      <AppShell user={user} settingsTab accountsTab={accountsTab} accountsBadge={<span>!</span>}>
        <p>Page</p>
      </AppShell>
    );
    const { rerender } = render(shell(true));
    const links = screen.getAllByRole('link').map((link) => link.textContent);
    expect(links.indexOf('Ad accounts!')).toBe(links.indexOf('Brain') + 1);
    expect(screen.getByRole('link', { name: /Ad accounts/ }).getAttribute('aria-current')).toBe('page');
    rerender(shell(false));
    expect(screen.queryByRole('link', { name: /Ad accounts/ })).toBeNull();
  });

  it('has no Set up tab once the set-up was done', () => {
    setWidth(1440);
    render(shell());
    expect(screen.queryByRole('link', { name: 'Set up' })).toBeNull();
  });
});

describe('AppShell Settings', () => {
  const mark = <span role="img" aria-label="Needs attention" />;
  const withSettings = (props: Partial<Parameters<typeof AppShell>[0]> = { settingsTab: true }) => (
    <AppShell user={user} {...props}>
      <p>Page</p>
    </AppShell>
  );
  const account = (name = 'Account of Staff Member') => screen.getByRole('button', { name });
  const row = (name = 'Settings') => within(screen.getByRole('menu')).getByRole('menuitem', { name });

  it('is the first row of the account menu and not in the nav, and its page marks no other area', async () => {
    setWidth(1440);
    h.pathname = '/settings';
    render(withSettings());
    expect(screen.queryByRole('link', { name: /Settings/ })).toBeNull();
    expect(screen.getAllByRole('link').filter((link) => link.hasAttribute('aria-current'))).toEqual([]);
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' }).textContent).toBe('Settings');
    await userEvent.click(account());
    expect(
      Array.from(
        screen.getByRole('menu', { name: 'Account of Staff Member' }).querySelectorAll('[role^="menuitem"]'),
        (item) => item.getAttribute('aria-label') ?? item.textContent?.trim(),
      ),
    ).toEqual(['Settings', 'Light', 'Dark', 'System', 'Log out']);
    expect(row().getAttribute('href')).toBe('/settings');
  });

  it('is not there for a person who has no Settings page', async () => {
    setWidth(1440);
    render(withSettings({}));
    await userEvent.click(account());
    expect(within(screen.getByRole('menu')).queryByRole('menuitem', { name: /Settings/ })).toBeNull();
  });

  it.each([false, true])('marks the avatar and the row when Settings needs the person (folded: %s)', async (folded) => {
    setWidth(1440);
    render(withSettings({ settingsBadge: mark }));
    if (folded) fireEvent.click(screen.getByRole('button', { name: 'Toggle sidebar' }));
    // On a desktop the avatar shows, so the toggle has no mark.
    expect(screen.getByRole('button', { name: 'Toggle sidebar' })).toBeTruthy();
    await userEvent.click(account('Account of Staff Member Needs attention'));
    expect(row('Settings Needs attention')).toBeTruthy();
  });

  it('marks the menu button on a phone, where the avatar is in the sheet, and closes the sheet on a tap', async () => {
    setWidth(390);
    // Also on the page already open: the path does not change then.
    h.pathname = '/settings';
    render(withSettings({ settingsBadge: mark }));
    await userEvent.click(screen.getByRole('button', { name: 'Toggle sidebar Needs attention' }));
    await userEvent.click(account('Account of Staff Member Needs attention'));
    await userEvent.click(row('Settings Needs attention'));
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('works with the keyboard: Enter opens the menu, the arrows reach Settings, Enter follows it, Escape gives the focus back', async () => {
    setWidth(1440);
    render(withSettings());
    account().focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(document.activeElement).toBe(row()));
    await userEvent.keyboard('{ArrowDown}');
    expect(document.activeElement).not.toBe(row());
    await userEvent.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(row());
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(document.activeElement).toBe(account()));
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(document.activeElement).toBe(row()));
    const followed = vi.fn((event: Event) => event.preventDefault());
    row().addEventListener('click', followed);
    await userEvent.keyboard('{Enter}');
    expect(followed).toHaveBeenCalledOnce();
  });
});

describe('AppShell company name', () => {
  it('shows the company name under the Madison name, outside the link', () => {
    setWidth(1440);
    render(
      <AppShell user={user} companyName="Nord Cycles">
        <p>Page</p>
      </AppShell>,
    );
    const home = screen.getByRole('link', { name: 'Madison' });
    const name = screen.getByTestId('company-name');
    expect(name.textContent).toBe('Nord Cycles');
    expect(name.getAttribute('title')).toBe('Nord Cycles');
    expect(home.contains(name)).toBe(false);
    // Below the link, in the same header.
    expect(home.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows nothing in its place when there is no name', () => {
    setWidth(1440);
    render(shell());
    expect(screen.queryByTestId('company-name')).toBeNull();
    render(
      <AppShell user={user} companyName={null}>
        <p>Page</p>
      </AppShell>,
    );
    expect(screen.queryByTestId('company-name')).toBeNull();
  });
});

describe('AppShell logged-in staff member', () => {
  it('shows the initials, the name and the email at the foot of the sidebar, in one button that opens the menu with log out', async () => {
    setWidth(1440);
    vi.mocked(authClient.signOut).mockClear();
    render(shell());
    expect(screen.getByText('SM')).toBeTruthy();
    expect(screen.getByText('Staff Member')).toBeTruthy();
    expect(screen.getByText('staff@example.com')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Log out' })).toBeNull();
    sessionStorage.setItem('madison-brain-form', '{"website":"shop.example"}');
    await userEvent.click(screen.getByRole('button', { name: 'Account of Staff Member' }));
    await userEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Log out' }));
    expect(authClient.signOut).toHaveBeenCalled();
    // The next person on this browser does not see this person's support chat.
    await waitFor(() => expect(crisp.forgetSupportChat).toHaveBeenCalled());
    // "Open Monitoring" past an unreadable set-up ends with the session, and what was typed for the brain goes.
    expect(sessionStorage.getItem('madison-brain-form')).toBeNull();
    expect(document.cookie).not.toContain('madison-setup-skip=1');
  });

  it('leaves to the login page, or to the public site of the cloud app', async () => {
    setWidth(1440);
    const real = window.location;
    const assign = vi.fn();
    Object.defineProperty(window, 'location', { configurable: true, value: { ...real, assign } });
    try {
      for (const [to, expected] of [
        [undefined, '/'],
        ['https://example.org', 'https://example.org'],
      ] as const) {
        const { unmount } = render(
          <AppShell user={user} signedOutTo={to}>
            <p>Page</p>
          </AppShell>,
        );
        await userEvent.click(screen.getByRole('button', { name: 'Account of Staff Member' }));
        await userEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Log out' }));
        await waitFor(() => expect(assign).toHaveBeenLastCalledWith(expected));
        unmount();
      }
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: real });
    }
  });

  it('has the theme row and Log out in the account menu, and no theme control in the sidebar', async () => {
    setWidth(1440);
    render(shell());
    expect(screen.queryByRole('radiogroup', { name: 'Theme' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Theme' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Account of Staff Member' }));
    const menu = within(screen.getByRole('menu'));
    expect(menu.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Log out']);
    expect(menu.getAllByRole('menuitemradio').map((item) => item.getAttribute('aria-label'))).toEqual(['Light', 'Dark', 'System']);
  });

  it('has Chat with support where there is a chat: it opens the chat as this person, and on a phone closes the nav sheet first', async () => {
    const person = { userId: 'user-1', name: user.name, email: user.email, role: 'member' as const };
    for (const width of [1440, 390]) {
      setWidth(width);
      crisp.openCrisp.mockClear();
      const { unmount } = render(
        <SupportChatProvider websiteId="site-id" person={person}>
          {shell()}
        </SupportChatProvider>,
      );
      if (width === 390) await userEvent.click(screen.getByRole('button', { name: 'Toggle sidebar' }));
      await userEvent.click(screen.getByRole('button', { name: 'Account of Staff Member' }));
      expect(within(screen.getByRole('menu')).getAllByRole('menuitem')).toHaveLength(2);
      await userEvent.click(screen.getByRole('menuitem', { name: 'Chat with support' }));
      expect(crisp.openCrisp).toHaveBeenCalledExactlyOnceWith('site-id', person, undefined, expect.any(Function));
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
      if (width === 390) await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      unmount();
    }
  });

  it('gives no chat without a Crisp id, and passes an error id with one', async () => {
    setWidth(1440);
    crisp.dropChatOfOthers.mockClear();
    crisp.openCrisp.mockClear();
    const person = { userId: 'user-1', name: user.name, email: user.email, role: 'owner' as const };
    function ErrorNotice() {
      const open = useSupportChat();
      return open ? <button onClick={() => open({ errorId: 'err_1' })}>Contact support</button> : <p>No chat</p>;
    }
    const page = (id: string | null) => (
      <SupportChatProvider websiteId={id} person={person}>
        <ErrorNotice />
      </SupportChatProvider>
    );
    const { rerender } = render(page(null));
    expect(screen.getByText('No chat')).toBeTruthy();
    expect(crisp.dropChatOfOthers).not.toHaveBeenCalled();
    rerender(page('site-id'));
    // An earlier person's chat goes as soon as this person has a page open.
    expect(crisp.dropChatOfOthers).toHaveBeenCalledExactlyOnceWith('user-1');
    await userEvent.click(screen.getByRole('button', { name: 'Contact support' }));
    expect(crisp.openCrisp).toHaveBeenCalledExactlyOnceWith('site-id', person, { errorId: 'err_1' }, expect.any(Function));
  });

  it('shows the name alone when there is no email to show, and never an internal id', () => {
    setWidth(1440);
    const { container } = render(
      <AppShell user={{ name: 'Ana Example', email: '' }}>
        <p>Page</p>
      </AppShell>,
    );
    expect(screen.getByText('Ana Example')).toBeTruthy();
    expect(container.textContent).not.toContain('@');
    expect(screen.getByRole('button', { name: 'Account of Ana Example' }).getAttribute('title')).toBe('Ana Example');
  });

  it('shows the profile picture when the session has one', () => {
    setWidth(1440);
    const { container } = render(
      <AppShell user={{ ...user, image: 'https://example.com/me.png' }}>
        <p>Page</p>
      </AppShell>,
    );
    expect(container.querySelector('img[src="https://example.com/me.png"]')).not.toBeNull();
  });

  it('says that the logout failed, stays on the page, and can be pressed again', async () => {
    setWidth(1440);
    const assign = vi.fn();
    const says = vi.spyOn(toast, 'error');
    vi.stubGlobal('location', { ...window.location, assign });
    vi.mocked(authClient.signOut).mockClear().mockRejectedValueOnce(new Error('offline'));
    render(shell());
    for (const times of [1, 2]) {
      await userEvent.click(screen.getByRole('button', { name: 'Account of Staff Member' }));
      await userEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Log out' }));
      await waitFor(() => expect(authClient.signOut).toHaveBeenCalledTimes(times));
      if (times === 1) {
        await waitFor(() => expect(says).toHaveBeenCalledWith('Madison could not log you out. Try again.'));
        expect(assign).not.toHaveBeenCalled();
      }
    }
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/'));
    says.mockRestore();
    vi.unstubAllGlobals();
  });

  it('logs out from the avatar menu, which is all a folded sidebar shows', async () => {
    setWidth(1440);
    vi.mocked(authClient.signOut).mockClear();
    document.cookie = 'madison-setup-skip=1; path=/';
    render(shell());
    fireEvent.click(screen.getByRole('button', { name: 'Toggle sidebar' }));
    await userEvent.click(screen.getByRole('button', { name: 'Account of Staff Member' }));
    const menu = screen.getByRole('menu');
    expect(within(menu).getByText('staff@example.com')).toBeTruthy();
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Log out' }));
    expect(authClient.signOut).toHaveBeenCalled();
  });

  it('shows the account in the nav sheet on a phone', () => {
    setWidth(375);
    render(shell());
    fireEvent.click(screen.getByRole('button', { name: 'Toggle sidebar' }));
    expect(screen.getByRole('button', { name: 'Account of Staff Member' })).toBeTruthy();
    expect(screen.getByText('staff@example.com')).toBeTruthy();
  });

  it.each([
    [{ name: 'Ben Adams', email: 'b@example.com' }, 'BA'],
    [{ name: 'staff', email: 's@example.com' }, 'S'],
    [{ name: '', email: 'jane.doe@example.com' }, 'JD'],
  ])('reads %o as the initials %s', (who, initials) => expect(initialsOf(who)).toBe(initials));
});

describe('AppShell theme choice', () => {
  const themed = () => (
    <ThemeProvider>
      <AppShell user={user}>
        <p>Page</p>
      </AppShell>
    </ThemeProvider>
  );
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = '';
  });

  it('shows Light, Dark and System in the account menu; a pick sets the look and the browser keeps it', async () => {
    setWidth(1440);
    window.matchMedia = vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    });
    render(themed());
    await userEvent.click(screen.getByRole('button', { name: 'Account of Staff Member' }));
    const group = within(screen.getByRole('menu')).getByRole('group', { name: 'Theme' });
    await vi.waitFor(() => expect(within(group).getByRole('menuitemradio', { name: 'System' }).getAttribute('aria-checked')).toBe('true'));
    await userEvent.click(within(group).getByRole('menuitemradio', { name: 'Dark' }));
    expect(within(group).getByRole('menuitemradio', { name: 'Dark' }).getAttribute('aria-checked')).toBe('true');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(localStorage.getItem('madison-look')).toBe('dark');
    // The menu stays open: a second pick goes back to the system's look.
    await userEvent.click(within(group).getByRole('menuitemradio', { name: 'System' }));
    expect(localStorage.getItem('madison-look')).toBe('system');
  });
});
