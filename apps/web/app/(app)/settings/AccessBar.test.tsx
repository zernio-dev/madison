// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CloudZernioLogin } from '@madison/core/madison/setup/cloud-keys-contract';

// The one bar over every page of a hosted workspace: which one, for whom, and where its button leads.

const nav = vi.hoisted(() => ({ path: '/', search: '', replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: nav.replace, refresh: vi.fn() }),
  usePathname: () => nav.path,
  useSearchParams: () => new URLSearchParams(nav.search),
}));

import { ReadsOnly } from '../unwatched';
import { AccessBar } from './AccessBar';
import { accessNeedOf } from './access-need';

const LOGIN_API = '/api/settings/zernio-login';
const WORKS: CloudZernioLogin = {
  state: 'connected',
  workspaceName: 'Acme',
  mayWrite: true,
  readOnlyChosen: false,
  barClosed: false,
  connectedBy: 'u-olga',
};
const READS = { ...WORKS, mayWrite: false };
const ENDED = { ...WORKS, state: 'reconnect' as const };
const NO_ALERTS = 'Madison can see your ads, but can’t create alerts or change anything.';
const google = (over: object = {}) => ({ platform: 'google', state: 'connected', customerId: '123', name: 'Shop', ...over });

let login: CloudZernioLogin | undefined;
let setup: { zernio: string; attention?: boolean; ads: object[] };
let canChange: boolean;
let sent: { method: string; url: string; body?: unknown }[];
let start: () => Response;
const assign = vi.fn();

const show = (page: React.ReactNode = <p>The page</p>) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AccessBar>{page}</AccessBar>
    </QueryClientProvider>,
  );
/** Once the page has both answers. */
async function settled() {
  await waitFor(() => expect(['/api/settings/keys', '/api/setup'].every((path) => sent.some(({ url }) => url === path))).toBe(true));
  await new Promise((done) => setTimeout(done, 20));
}
const buttons = () => screen.queryAllByRole('button').map(({ textContent }) => textContent);
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));
const changes = () => sent.filter(({ method }) => method !== 'GET');

beforeEach(() => {
  nav.path = '/';
  nav.search = '';
  nav.replace.mockReset();
  assign.mockReset();
  login = WORKS;
  setup = { zernio: 'connected', attention: false, ads: [google()] };
  canChange = true;
  sent = [];
  start = () => Response.json({ url: 'https://zernio.test/oauth/authorize?state=s' });
  vi.stubGlobal('location', { ...window.location, assign });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      sent.push({ method, url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      if (url === '/api/setup') return Response.json(setup);
      if (url === '/api/workspace/members')
        return Response.json({ members: [{ userId: 'u-olga', role: 'owner', name: 'Olga', email: 'olga@a.example' }] });
      if (url === LOGIN_API) return start();
      if (url === `${LOGIN_API}/bar`) login = { ...login!, barClosed: true };
      return Response.json({ keys: {}, model: { provider: 'claude', model: null }, canStore: true, canChange, zernioLogin: login });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('which bar', () => {
  const none = { rightIsSaid: false };
  const ended = google({ state: 'reconnect' });
  it.each([
    ['nothing is wrong', WORKS, [google()], none, null],
    ['an ended Zernio login goes first', { ...ENDED, mayWrite: false }, [ended], none, { kind: 'zernio' }],
    ['then the login of a watched ad account', READS, [ended], none, { kind: 'ads', platform: 'google' }],
    ['then the right', READS, [google()], none, { kind: 'right' }],
    ['no ad account is chosen on the ended login', READS, [google({ state: 'reconnect', customerId: null })], none, { kind: 'right' }],
    ['the right is said already', READS, [google()], { rightIsSaid: true }, null],
    ['a closed bar hides no ended login', { ...ENDED, barClosed: true }, [google()], { rightIsSaid: true }, { kind: 'zernio' }],
    ['a login that Madison cannot read now', { ...READS, state: 'unavailable' }, [google()], none, null],
    ['no login, as with an API key', { ...READS, state: 'none' }, [google()], none, null],
    ['no answer yet', undefined, [google()], none, null],
  ])('%s', (_name, zernioLogin, ads, options, need) => {
    const keys = zernioLogin === undefined ? undefined : { zernioLogin };
    expect(accessNeedOf(keys as never, { ads, zernio: 'connected' } as never, options)).toEqual(need);
  });

  it('does not say that a login may only read when Zernio refuses it', () => {
    expect(accessNeedOf({ zernioLogin: READS }, { ads: [], zernio: 'wrong_key' } as never, none)).toBeNull();
  });
});

describe('the bar over the page', () => {
  it('is not there while all works', async () => {
    show();
    await settled();
    expect(document.body.textContent).toBe('The page');
  });

  it.each([
    ['/', 'monitoring'],
    ['/chat/123', 'chat'],
    ['/rules', 'rules'],
    ['/brain', 'brain'],
    ['/ad-accounts', 'accounts'],
    ['/any-other-page', 'monitoring'],
  ])('of a login that may only read, on %s: one press goes to Zernio, and back to that page', async (path, from) => {
    nav.path = path;
    login = READS;
    show();
    expect(await screen.findByText(NO_ALERTS)).toBeTruthy();
    expect(buttons()).toEqual(['Allow changes', 'Close']);
    await press('Allow changes');
    await waitFor(() => expect(assign).toHaveBeenCalledExactlyOnceWith('https://zernio.test/oauth/authorize?state=s'));
    expect(changes()).toEqual([{ method: 'POST', url: LOGIN_API, body: { from, wish: 'allow' } }]);
  });

  it('says so when Zernio’s page cannot be opened, and the button is ready again', async () => {
    login = READS;
    start = () => new Response('{}', { status: 500 });
    show();
    await screen.findByText(NO_ALERTS);
    await press('Allow changes');
    expect((await screen.findByRole('alert')).textContent!.length).toBeGreaterThan(10);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Allow changes' }).disabled).toBe(false);
  });

  it('closes for good, and asks Zernio for nothing', async () => {
    login = READS;
    show();
    await screen.findByText(NO_ALERTS);
    await press('Close');
    await waitFor(() => expect(screen.queryByText(NO_ALERTS)).toBeNull());
    expect(changes()).toEqual([{ method: 'DELETE', url: `${LOGIN_API}/bar` }]);
    cleanup();
    show();
    await settled();
    expect(screen.queryByText(NO_ALERTS)).toBeNull();
  });

  it('comes back for a person who was at Zernio for the right and did not give it', async () => {
    login = { ...READS, barClosed: true };
    nav.search = 'zernio=still-read-only';
    show();
    expect(await screen.findByText('Nothing changed. Madison can still only view your ads.')).toBeTruthy();
    expect(screen.getByText(/^To allow changes, choose “Read and write” for “Ads” and “Accounts and profiles” in Zernio\.$/)).toBeTruthy();
    expect(screen.queryByText(NO_ALERTS)).toBeNull();
    expect(buttons()).toEqual(['Allow changes', 'Close']);
    await press('Close');
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/', { scroll: false }));
  });

  it('has the button in Settings too, for an owner who came back there without the right', async () => {
    for (const readOnlyChosen of [false, true]) {
      login = { ...READS, readOnlyChosen, barClosed: true };
      nav.path = '/settings';
      nav.search = 'zernio=still-read-only';
      show();
      expect(await screen.findByText('Nothing changed. Madison can still only view your ads.')).toBeTruthy();
      expect(buttons()).toEqual(['Allow changes', 'Close']);
      await press('Allow changes');
      await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
      expect(changes()).toEqual([{ method: 'POST', url: LOGIN_API, body: { from: 'settings', wish: 'allow' } }]);
      cleanup();
      assign.mockClear();
      sent = [];
    }
    canChange = false;
    show();
    expect(await screen.findByText('Nothing changed. Madison can still only view your ads.')).toBeTruthy();
    expect(buttons()).toEqual([]);
  });

  it('is not of the right in Settings, which has the row, nor in the set-up', async () => {
    login = READS;
    for (const path of ['/settings', '/setup']) {
      nav.path = path;
      show();
      await settled();
      expect(document.body.textContent).toBe('The page');
      cleanup();
      sent = [];
    }
    nav.path = '/settings';
    login = ENDED;
    show();
    expect(await screen.findByText('Your Zernio connection has ended. Madison can’t see your ads.')).toBeTruthy();
  });

  it('of an ended Zernio login has one way on, and does not close', async () => {
    nav.path = '/rules';
    login = { ...ENDED, mayWrite: false };
    show();
    expect(await screen.findByText('Your Zernio connection has ended. Madison can’t see your ads.')).toBeTruthy();
    expect(screen.queryByText(NO_ALERTS)).toBeNull();
    expect(buttons()).toEqual(['Connect again']);
    await press('Connect again');
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(changes()).toEqual([{ method: 'POST', url: LOGIN_API, body: { from: 'rules', wish: 'connect' } }]);
  });

  it('of an ended ad platform login names the platform', async () => {
    setup.ads = [google({ state: 'reconnect' })];
    login = READS;
    show();
    expect(await screen.findByText('Your Google Ads connection has ended. Madison can’t check these ads.')).toBeTruthy();
    expect(screen.queryByText(NO_ALERTS)).toBeNull();
    expect(buttons()).toEqual(['Connect again']);
  });

  it('tells a member who does it, with no button', async () => {
    canChange = false;
    for (const [is, ads, text] of [
      [READS, google(), 'Ask Olga (olga@a.example), the owner of the workspace, to allow it.'],
      [ENDED, google(), 'Ask Olga (olga@a.example), the owner of the workspace, to connect it again.'],
      [WORKS, google({ state: 'reconnect' }), 'Ask Olga (olga@a.example), the owner of the workspace, to connect it again.'],
    ] as const) {
      login = is;
      setup.ads = [ads];
      show();
      expect(await screen.findByText(text)).toBeTruthy();
      expect(buttons()).toEqual([]);
      cleanup();
    }
  });

  it('says what came of the way to Zernio in its place, and once', async () => {
    login = READS;
    nav.search = 'zernio=denied';
    show();
    await settled();
    expect(screen.getByText('You did not finish at Zernio.', { exact: false })).toBeTruthy();
    expect(screen.queryByText(NO_ALERTS)).toBeNull();
    expect(buttons()).toEqual(['Close']);
  });

  it('leaves the button to the bar where a page under it says the same', async () => {
    login = READS;
    show(<ReadsOnly by="owner" from="rules" />);
    expect(await screen.findByText('Madison can only view your ads.')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Allow changes' })).toHaveLength(1);
    cleanup();
    // The bar is closed: the page has the way on.
    login = { ...READS, barClosed: true };
    show(<ReadsOnly by="owner" from="rules" />);
    await settled();
    expect(screen.getAllByRole('button', { name: 'Allow changes' })).toHaveLength(1);
    expect(screen.queryByText(NO_ALERTS)).toBeNull();
  });
});
