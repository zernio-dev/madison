// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ZernioKeyStatus } from '@madison/core/madison';

import { describeKey, zernioText } from './connection-text';
import { ZernioKey } from './ZernioKey';

const h = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: h.refresh }) }));

const KEY = 'sk_typed_by_a_person_wxyz';
const fetchMock = vi.fn<typeof fetch>();
const key = (over: Partial<ZernioKeyStatus> = {}): ZernioKeyStatus => ({ source: 'none', last4: null, canStore: true, ...over });
const open = (status: ZernioKeyStatus) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ZernioKey status={status} from="settings" />
    </QueryClientProvider>,
  );
const press = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }));
const type = (value = KEY) => fireEvent.change(screen.getByLabelText('Zernio API key'), { target: { value } });

beforeEach(() => {
  h.refresh.mockReset();
  fetchMock.mockReset().mockImplementation(async () => Response.json({ ok: true }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the Zernio key in the page', () => {
  it('is typed in a password field and sent once', async () => {
    open(key());
    await press('Use an API key');
    expect((screen.getByLabelText('Zernio API key') as HTMLInputElement).type).toBe('password');
    expect(screen.getByRole('link', { name: 'Make a key in Zernio' }).getAttribute('href')).toBe('https://zernio.com/dashboard/api-keys');
    type();
    await press('Add API key');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect(fetchMock.mock.calls[0][0]).toBe('/api/setup/zernio-key');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'PUT', body: JSON.stringify({ key: KEY }) });
  });
  it('has the page read again after a save (the name in the sidebar)', async () => {
    open(key());
    await press('Use an API key');
    type();
    await press('Add API key');
    await vi.waitFor(() => expect(h.refresh).toHaveBeenCalledOnce());
  });
  it('does not have the page read again after a refusal', async () => {
    fetchMock.mockImplementation(async () => Response.json({ error: 'Zernio does not accept this key' }, { status: 400 }));
    open(key());
    await press('Use an API key');
    type();
    await press('Add API key');
    await screen.findByText(/Zernio does not accept this key/);
    expect(h.refresh).not.toHaveBeenCalled();
  });
  it('says why it is not saved, and lets the person try again', async () => {
    fetchMock.mockImplementation(async () => Response.json({ error: 'Zernio does not accept this key' }, { status: 400 }));
    open(key());
    await press('Use an API key');
    type();
    await press('Add API key');
    expect(await screen.findByText(/Zernio does not accept this key/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Add API key' }) as HTMLButtonElement).disabled).toBe(false);
  });
  it('keeps a replacement that is refused in the form, and says meanwhile that it is checked', async () => {
    let answer: (response: Response) => void = () => {};
    fetchMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    open(key({ source: 'stored', last4: 'wxyz' }));
    await press('Change');
    type();
    await press('Add API key');
    expect(await screen.findByRole('button', { name: 'Checking…' })).toBeTruthy();
    answer(Response.json({ error: 'Zernio does not accept this key' }, { status: 400 }));
    expect(await screen.findByText(/Zernio does not accept this key/)).toBeTruthy();
    expect((screen.getByLabelText('Zernio API key') as HTMLInputElement).value).toBe(KEY);
  });
  it('can be changed, and cannot be removed: the key is how the owner logs in', async () => {
    open(key({ source: 'stored', last4: 'wxyz' }));
    expect(screen.queryByLabelText('Zernio API key')).toBeNull();
    expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull();
    await press('Change');
    expect(screen.getByLabelText('Zernio API key')).toBeTruthy();
    await press('Cancel');
    expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it.each([key({ source: 'env' }), key({ canStore: false }), key({ source: 'unreadable', needsOldSecret: true })])(
    'has no input when the settings have the key, when Madison can store none, or when neither a key nor a login would be taken',
    (status) => {
      const { container } = open(status);
      expect(container.textContent).toBe('');
    },
  );
  it('says which of the two is in use', () => {
    expect(describeKey(key({ source: 'stored', last4: 'wxyz' }))).toBe('API key');
    expect(describeKey(key({ source: 'login' }))).toBe('Your Zernio login');
    expect(describeKey(key({ source: 'env' }))).toBe('Key from Madison’s settings');
    expect(describeKey(null)).toBeNull();
  });
  it.each([
    ['login', ['Connect again', 'Use an API key']],
    ['stored', ['Use your Zernio login', 'Change']],
    ['reconnect', ['Reconnect Zernio', 'Use an API key']],
    ['none', ['Log in with Zernio', 'Use an API key']],
    ['unreadable', ['Log in with Zernio', 'Use an API key']],
  ] as const)('offers the other way with "%s"', (source, buttons) => {
    open(key({ source }));
    expect(screen.getAllByRole('button').map(({ textContent }) => textContent)).toEqual(buttons);
  });
  it('offers no login next to a key of the settings for the rules, which the login cannot replace', () => {
    open(key({ source: 'stored', noLogin: true }));
    expect(screen.getAllByRole('button').map(({ textContent }) => textContent)).toEqual(['Change']);
  });
  it('has a button that works again when the person presses Back at Zernio', async () => {
    fetchMock.mockImplementation(async () => Response.json({ url: '#zernio' }));
    open(key({ source: 'stored' }));
    await press('Use your Zernio login');
    const button = () => screen.getByRole('button', { name: /Zernio/ }) as HTMLButtonElement;
    await vi.waitFor(() => expect(window.location.hash).toBe('#zernio'));
    expect(button().disabled).toBe(true);
    const shown = (persisted: boolean) => fireEvent(window, Object.assign(new Event('pageshow'), { persisted }));
    shown(false);
    expect(button().disabled).toBe(true);
    shown(true);
    expect(button().disabled).toBe(false);
  });
  it('lets the owner of a login that works connect again, for example to give the right to write', async () => {
    fetchMock.mockImplementation(async () => Response.json({ url: '#zernio' }));
    open(key({ source: 'login' }));
    await press('Connect again');
    await vi.waitFor(() => expect(window.location.hash).toBe('#zernio'));
    expect(String(fetchMock.mock.calls[0]![1]?.body)).toBe(JSON.stringify({ from: 'settings' }));
  });
  it('goes to Zernio from here, and says why when it cannot', async () => {
    fetchMock.mockImplementation(async () => Response.json({ code: 'key_not_checked', message: 'x' }, { status: 503 }));
    open(key({ source: 'stored' }));
    await press('Use your Zernio login');
    expect(await screen.findByText('Madison cannot reach Zernio. Try again in a moment.')).toBeTruthy();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain('/api/auth/zernio/start');
    expect(String(init?.body)).toBe(JSON.stringify({ from: 'settings' }));
  });
  it('a login that ended says Reconnect', () => {
    expect(zernioText('no_key', key({ source: 'reconnect' }))).toMatchObject({ label: 'Reconnect', variant: 'danger' });
    // With a key for the rules in the settings there is no button to reconnect.
    expect(zernioText('no_key', key({ source: 'reconnect', noLogin: true })).help).toContain('ZERNIO_RULES_API_KEY');
    // Zernio gave no token now: nothing for the person to do.
    expect(zernioText('no_key', key({ source: 'login' })).label).toBe('No answer');
  });
  it('the help asks for a key only where it cannot be typed in the page', () => {
    expect(zernioText('no_key', key())).toMatchObject({ label: 'Not connected', help: null });
    expect(zernioText('no_key', key({ canStore: false })).help).toContain('turn on key storage');
    expect(zernioText('no_key', null).help).toContain('Ask whoever runs this Madison');
    expect(zernioText('wrong_key', key({ source: 'env' })).help).toContain('Ask whoever runs this Madison to replace it');
    expect(zernioText('no_key', key({ source: 'unreadable', last4: 'wxyz' })).label).toBe('Key not readable');
    expect(zernioText('no_key', key({ source: 'unreadable', needsOldSecret: true })).help).toContain('Put the old one back');
    expect(zernioText('connected', key({ source: 'stored', last4: 'wxyz' }), true).help).toBeNull();
    expect(zernioText('connected', key({ source: 'stored', last4: 'wxyz' }), false).help).toContain('cannot read your ads');
  });
  it('in the cloud, sends nobody to "whoever runs this Madison": the owner types the key, and a store that fails is Madison’s', () => {
    const cloud = { cloud: true };
    expect(zernioText('no_key', key(), null, cloud).help).toBeNull();
    expect(zernioText('no_key', null, null, cloud).help).toBeNull();
    expect(zernioText('no_key', key({ canStore: false }), null, cloud).help).toBe(
      'Madison cannot save keys right now. Try again in a few minutes.',
    );
    expect(zernioText('wrong_key', key({ source: 'stored', last4: 'wxyz' }), null, cloud).help).toBe('Replace it with a key that works.');
    for (const state of ['no_key', 'wrong_key'] as const)
      expect(zernioText(state, key({ canStore: false }), null, cloud).help ?? '').not.toContain('whoever runs');
  });
});
