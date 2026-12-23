// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => ({
  ChatboxColors: { Black: 'black' },
  Crisp: {
    configure: vi.fn(),
    setColorTheme: vi.fn(),
    session: { setSegments: vi.fn(), setData: vi.fn() },
    user: { setEmail: vi.fn(), setNickname: vi.fn() },
    chat: { hide: vi.fn(), show: vi.fn(), open: vi.fn(), onChatClosed: vi.fn(), onChatOpened: vi.fn() },
  },
}));
vi.mock('crisp-sdk-web', () => sdk);
/** The person that the server says is logged in. */
const auth = vi.hoisted(() => ({ getSession: vi.fn() }));
vi.mock('@/libs/auth/client', () => ({ authClient: auth }));
const signIn = (id: string | null) => auth.getSession.mockImplementation(async () => ({ data: id && { user: { id } }, error: null }));

const ID = '00000000-0000-4000-8000-000000000000';
const ana = { userId: 'user-ana', name: 'Ana Example', email: 'ana@example.com', role: 'owner' as const };

/** What the pages of a test listen to. A real page takes its listeners with it when it goes. */
let pageListeners: [string, EventListener][] = [];
const listen = window.addEventListener.bind(window);
window.addEventListener = ((type: string, listener: EventListener) => {
  if (type === 'storage' || type === 'pageshow') pageListeners.push([type, listener]);
  listen(type, listener);
}) as typeof window.addEventListener;

/** A fresh module, as on a new page: it loads Crisp once per page. */
const freshPage = () => {
  for (const [type, listener] of pageListeners) window.removeEventListener(type, listener);
  pageListeners = [];
  vi.resetModules();
  return import('../crisp');
};

const chatOpens = (isOpen: boolean) => {
  window.$crisp = { is: (name: string) => name === 'chat:opened' && isOpen };
};

/** What Crisp keeps in the browser: a session cookie and stored items. */
function earlierChat() {
  document.cookie = 'crisp-client%2Fsession%2Fsite=session_of_somebody; path=/';
  window.localStorage.setItem('crisp-client/session/site', 'session_of_somebody');
  window.sessionStorage.setItem('crisp-client/state', '1');
}

const chatInBrowser = () =>
  document.cookie.includes('crisp-client') ||
  [...Object.keys(window.localStorage), ...Object.keys(window.sessionStorage)].some((key) => key.startsWith('crisp-client'));

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
  chatOpens(true);
  signIn(ana.userId);
});

afterEach(async () => {
  (await freshPage()).forgetSupportChat();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('openCrisp', () => {
  it("gives Crisp the person's own name, email and role, the source and the error id, and nothing else", async () => {
    const { openCrisp } = await freshPage();
    await expect(openCrisp(ID, ana, { errorId: 'err_1' })).resolves.toBe(true);
    expect(sdk.Crisp.configure).toHaveBeenCalledExactlyOnceWith(ID, { cookieDomain: window.location.hostname });
    expect(sdk.Crisp.user.setEmail).toHaveBeenCalledExactlyOnceWith('ana@example.com');
    expect(sdk.Crisp.user.setNickname).toHaveBeenCalledExactlyOnceWith('Ana Example');
    expect(sdk.Crisp.session.setSegments).toHaveBeenCalledExactlyOnceWith(['madison']);
    expect(sdk.Crisp.session.setData.mock.calls).toEqual([[{ source: 'madison-cloud', role: 'owner' }], [{ error_id: 'err_1' }]]);
    const sent = JSON.stringify(
      Object.values(sdk.Crisp).flatMap((part) =>
        typeof part === 'function' ? part.mock.calls : Object.values(part).map((call) => call.mock.calls),
      ),
    );
    expect(sent).not.toContain('user-ana');
  });

  it('says Do Not Track before Crisp loads: no live view of the page, no preview of unsent text', async () => {
    Reflect.deleteProperty(navigator, 'doNotTrack');
    sdk.Crisp.configure.mockImplementationOnce(() => expect(navigator.doNotTrack).toBe('1'));
    await (await freshPage()).openCrisp(ID, ana);
    expect(sdk.Crisp.configure).toHaveBeenCalledOnce();
    expect(navigator.doNotTrack).toBe('1');
  });

  it('loads Crisp once, and never shows the bubble of a closed chat', async () => {
    const { openCrisp } = await freshPage();
    await openCrisp(ID, ana);
    await openCrisp(ID, ana);
    expect(sdk.Crisp.configure).toHaveBeenCalledOnce();
    expect(sdk.Crisp.chat.open).toHaveBeenCalledTimes(2);
    sdk.Crisp.chat.hide.mockClear();
    sdk.Crisp.chat.onChatClosed.mock.calls[0]![0]();
    expect(sdk.Crisp.chat.hide).toHaveBeenCalledOnce();
  });

  it('answers false when the load fails, and tries again at the next click', async () => {
    sdk.Crisp.configure.mockImplementationOnce(() => {
      throw new Error('no script');
    });
    const { openCrisp } = await freshPage();
    await expect(openCrisp(ID, ana)).resolves.toBe(false);
    await expect(openCrisp(ID, ana)).resolves.toBe(true);
  });

  it('answers false when an ad blocker stops the script, and leaves no bubble', async () => {
    vi.useFakeTimers();
    window.$crisp = [];
    const { openCrisp } = await freshPage();
    const whenOpened = vi.fn();
    const answer = openCrisp(ID, ana, {}, whenOpened);
    await vi.advanceTimersByTimeAsync(5_500);
    await expect(answer).resolves.toBe(false);
    expect(sdk.Crisp.chat.hide).toHaveBeenCalledTimes(2);
    // On a very slow network the script can still arrive: the chat then shows, and the notice goes.
    sdk.Crisp.chat.show.mockClear();
    sdk.Crisp.chat.onChatOpened.mock.calls[0]![0]();
    expect(sdk.Crisp.chat.show).toHaveBeenCalledOnce();
    expect(whenOpened).toHaveBeenCalledOnce();
  });
});

/** `location.reload` of a page. jsdom has no navigation. */
function stubReload() {
  const reload = vi.fn();
  const { hostname } = window.location;
  vi.stubGlobal('location', { hostname, reload });
  return reload;
}

describe('the chat of the person before', () => {
  it("is removed before another person's chat opens, also when nobody logged out", async () => {
    await (await freshPage()).openCrisp(ID, ana);
    earlierChat();
    sdk.Crisp.configure.mockImplementationOnce(() => expect(chatInBrowser()).toBe(false));
    signIn('user-bob');
    await (await freshPage()).openCrisp(ID, { ...ana, userId: 'user-bob', name: 'Bob', email: 'bob@example.com' });
    expect(sdk.Crisp.configure).toHaveBeenCalledTimes(2);
    expect(chatInBrowser()).toBe(false);
  });

  it('is removed by a page of another person, also when that person opens no chat', async () => {
    await (await freshPage()).openCrisp(ID, ana);
    earlierChat();
    const { dropChatOfOthers } = await freshPage();
    dropChatOfOthers(ana.userId);
    expect(chatInBrowser()).toBe(true);
    dropChatOfOthers('user-bob');
    expect(chatInBrowser()).toBe(false);
  });

  it('never goes on for another person on the same page: the page loads again, and nothing goes to Crisp', async () => {
    const reload = stubReload();
    const { openCrisp } = await freshPage();
    await openCrisp(ID, ana);
    sdk.Crisp.chat.open.mockClear();
    sdk.Crisp.session.setData.mockClear();
    signIn('user-bob');
    await expect(openCrisp(ID, { ...ana, userId: 'user-bob' })).resolves.toBe(false);
    expect(reload).toHaveBeenCalledOnce();
    expect(sdk.Crisp.chat.open).not.toHaveBeenCalled();
    expect(sdk.Crisp.session.setData).not.toHaveBeenCalled();
  });

  it.each([
    ['another person', 'user-bob'],
    ['nobody', null],
  ])('sends nothing from an old page of Ana when %s is logged in now: it loads again', async (_name, id) => {
    const reload = stubReload();
    const { openCrisp } = await freshPage();
    signIn(id);
    window.localStorage.setItem('madison.support-chat.person', 'user-bob');
    await expect(openCrisp(ID, ana)).resolves.toBe(false);
    expect(reload).toHaveBeenCalledOnce();
    expect(sdk.Crisp.configure).not.toHaveBeenCalled();
    // The chat of the person who is logged in now stays.
    expect(window.localStorage.getItem('madison.support-chat.person')).toBe('user-bob');
  });

  it('does not go on with a load that another person started', async () => {
    const reload = stubReload();
    const { openCrisp } = await freshPage();
    sdk.Crisp.configure.mockImplementationOnce(() => {
      throw new Error('no script');
    });
    await openCrisp(ID, ana);
    signIn('user-bob');
    await expect(openCrisp(ID, { ...ana, userId: 'user-bob' })).resolves.toBe(false);
    expect(reload).toHaveBeenCalledOnce();
    expect(sdk.Crisp.configure).toHaveBeenCalledOnce();
  });

  it('sends nothing when the server does not say who is logged in', async () => {
    const reload = stubReload();
    auth.getSession.mockResolvedValue({ data: null, error: { status: 500 } });
    await expect((await freshPage()).openCrisp(ID, ana)).resolves.toBe(false);
    expect(sdk.Crisp.configure).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it('opens again for the same person in a browser that cannot store', async () => {
    const reload = stubReload();
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full');
    });
    const { openCrisp } = await freshPage();
    await expect(openCrisp(ID, ana)).resolves.toBe(true);
    await expect(openCrisp(ID, ana)).resolves.toBe(true);
    expect(reload).not.toHaveBeenCalled();
    setItem.mockRestore();
  });

  it('ends in this tab when a second tab logs out, and stays when nothing changed', async () => {
    const reload = stubReload();
    const { openCrisp } = await freshPage();
    await openCrisp(ID, ana);
    const person = 'madison.support-chat.person';
    window.dispatchEvent(new StorageEvent('storage', { key: 'theme' }));
    window.dispatchEvent(new StorageEvent('storage', { key: person }));
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    expect(reload).not.toHaveBeenCalled();
    window.localStorage.removeItem(person);
    window.dispatchEvent(new StorageEvent('storage', { key: person }));
    expect(reload).toHaveBeenCalledOnce();
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('stays for the same person', async () => {
    await (await freshPage()).openCrisp(ID, ana);
    earlierChat();
    await (await freshPage()).openCrisp(ID, ana);
    expect(chatInBrowser()).toBe(true);
  });

  it('is removed at the logout, and the other stored items stay', async () => {
    const { forgetSupportChat, openCrisp } = await freshPage();
    await openCrisp(ID, ana);
    earlierChat();
    window.localStorage.setItem('theme', 'dark');
    forgetSupportChat();
    expect(chatInBrowser()).toBe(false);
    expect(Object.keys(window.localStorage)).toEqual(['theme']);
  });
});
