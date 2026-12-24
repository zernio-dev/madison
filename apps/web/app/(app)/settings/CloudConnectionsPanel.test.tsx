// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AdsConnection, SetupAnswer } from '@madison/core/madison';
import type { CloudKeys } from '@madison/core/madison/setup/cloud-keys-contract';

import { CloudConnectionsPanel } from './CloudConnectionsPanel';

const google: AdsConnection = {
  platform: 'google',
  state: 'connected',
  customerId: '1234567890',
  name: 'mia@example.com',
  adAccountName: 'Acme Bikes',
  issues: [],
};
const setupOf = (changes: Partial<SetupAnswer> = {}): SetupAnswer => ({
  claude: null,
  claudeCode: null,
  agentDown: false,
  agentHasKey: true,
  zernio: 'connected',
  ads: [google, { ...google, platform: 'meta', state: 'missing', customerId: null, name: null, adAccountName: null }],
  complete: true,
  attention: false,
  cloud: true,
  zernioKey: { source: 'stored', last4: 'wxyz', canStore: true },
  company: null,
  earlierData: null,
  story: null,
  nextRuns: null,
  ...changes,
});
const none = { state: 'none', last4: null } as const;
const set = { state: 'set', last4: 'abcd' } as const;
const keysOf = (changes: Partial<CloudKeys> = {}): CloudKeys => ({
  keys: { zernio: set, anthropic: set, openai: none, gemini: none },
  model: { provider: 'claude', model: null },
  canStore: true,
  canChange: true,
  ...changes,
});

let setup = setupOf();
let keys = keysOf();
const asked: string[] = [];

function show() {
  asked.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      asked.push(url);
      return url.endsWith('/api/setup') ? Response.json(setup) : Response.json(keys);
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CloudConnectionsPanel />
    </QueryClientProvider>,
  );
}
const row = async (name: string) => within(await screen.findByRole('group', { name }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setup = setupOf();
  keys = keysOf();
});

describe('the connections in the cloud Settings', () => {
  it('shows Zernio, the model and the ad account that Madison works on, with nothing to press while they work', async () => {
    show();

    expect((await row('Zernio')).getByText('Connected')).toBeTruthy();
    expect((await row('Claude')).getByText('Key saved')).toBeTruthy();
    const ads = await row('Google Ads');
    expect(ads.getByText('Acme Bikes')).toBeTruthy();
    expect(ads.getByText('Connected')).toBeTruthy();
    // A platform that nobody chose is not a connection of this workspace.
    expect(screen.queryByRole('group', { name: 'Meta Ads' })).toBeNull();
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });

  it('gives an owner the way to each thing that needs them', async () => {
    setup = setupOf({ zernio: 'wrong_key', ads: [{ ...google, state: 'reconnect' }] });
    keys = keysOf({ keys: { zernio: set, anthropic: none, openai: none, gemini: none } });
    show();

    expect((await row('Zernio')).getByRole('link').getAttribute('href')).toBe('/settings#key-zernio');
    expect((await row('Claude')).getByRole('link', { name: 'Add key' }).getAttribute('href')).toBe('/settings#key-anthropic');
    expect((await row('Google Ads')).getByRole('link', { name: 'Open Ad accounts' }).getAttribute('href')).toBe('/ad-accounts');
  });

  it('marks a problem by its word, a mark and weight, with no colour for any state', async () => {
    setup = setupOf({ zernio: 'wrong_key', ads: [google, { ...google, platform: 'meta', state: 'reconnect' }] });
    keys = keysOf({ keys: { zernio: set, anthropic: none, openai: none, gemini: none } });
    show();

    for (const [name, word] of [
      ['Zernio', 'Key refused'],
      ['Claude', 'No key'],
      ['Meta Ads', 'Connection ended'],
    ] as const) {
      const pill = (await row(name)).getByText(word);
      expect(pill.querySelector('svg')).toBeTruthy();
      expect(pill.className).toContain('font-semibold');
    }
    expect((await row('Google Ads')).getByText('Connected').className).not.toContain('font-semibold');
    expect(document.body.innerHTML).not.toMatch(/\b(text|bg|border)-(danger|warning|success)/);
  });

  it('offers no way to fix a state that Madison does not know', async () => {
    setup = setupOf({ zernio: 'unknown', ads: [{ ...google, state: 'unknown' }] });
    show();
    expect(await row('Google Ads')).toBeTruthy();
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });

  it('says that it checks while the first look did not wait for Zernio', async () => {
    const ads = [{ ...google, state: 'unknown' as const, checking: true as const }];
    setup = setupOf({ zernio: 'unknown', ads });
    show();
    expect((await row('Google Ads')).getByText('Checking…')).toBeTruthy();
    expect((await row('Zernio')).getByText('Checking…')).toBeTruthy();
    expect(screen.queryByText('No answer')).toBeNull();
    cleanup();
    keys = keysOf({
      zernioLogin: {
        state: 'connected',
        workspaceName: 'Acme',
        mayWrite: true,
        readOnlyChosen: false,
        barClosed: false,
        connectedBy: 'u1',
      },
    });
    show();
    expect((await row('Zernio')).getByText('Checking…')).toBeTruthy();
  });

  it('sends an owner to connect Zernio again where Zernio is a login', async () => {
    setup = setupOf({ zernio: 'no_key' });
    keys = keysOf({
      zernioLogin: {
        state: 'reconnect',
        workspaceName: 'Acme',
        mayWrite: true,
        readOnlyChosen: false,
        barClosed: false,
        connectedBy: 'u1',
      },
    });
    show();

    expect((await row('Zernio')).getByText('Connection ended')).toBeTruthy();
    expect((await row('Zernio')).getByRole('link', { name: 'Connect again' }).getAttribute('href')).toBe('/settings#zernio-login');
    cleanup();
    const none = { state: 'none', last4: null } as const;
    keys = keysOf({
      keys: { zernio: none, anthropic: set, openai: none, gemini: none },
      zernioLogin: { state: 'none', workspaceName: null, mayWrite: false, readOnlyChosen: false, barClosed: false, connectedBy: null },
    });
    show();
    const connect = (await row('Zernio')).getByRole('link', { name: 'Connect Zernio' });
    expect(connect.getAttribute('href')).toBe('/settings#zernio-login');
    expect(connect.textContent).toBe('Connect');
  });

  it('gives an owner the button to allow changes beside "View only", and a member none', async () => {
    const views = {
      state: 'connected',
      workspaceName: 'Acme',
      mayWrite: false,
      readOnlyChosen: false,
      barClosed: true,
      connectedBy: 'u1',
    } as const;
    const zernio = async () => (await row('Zernio')).queryByRole('button', { name: 'Allow changes' });
    for (const readOnlyChosen of [false, true]) {
      keys = keysOf({ zernioLogin: { ...views, readOnlyChosen } });
      show();
      expect((await row('Zernio')).getByText('View only')).toBeTruthy();
      expect(await zernio()).toBeTruthy();
      cleanup();
    }
    keys = keysOf({ canChange: false, zernioLogin: views });
    show();
    expect((await row('Zernio')).getByText('View only')).toBeTruthy();
    expect(await zernio()).toBeNull();
    cleanup();
    keys = keysOf({ zernioLogin: { ...views, mayWrite: true } });
    show();
    expect((await row('Zernio')).getByText('Connected')).toBeTruthy();
    expect(await zernio()).toBeNull();
  });

  it('goes to Zernio for the right from the row, and says there when Zernio does not open', async () => {
    keys = keysOf({
      zernioLogin: {
        state: 'connected',
        workspaceName: 'Acme',
        mayWrite: false,
        readOnlyChosen: true,
        barClosed: false,
        connectedBy: 'u1',
      },
    });
    show();
    const zernio = await row('Zernio');
    const posts: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        posts.push([String(input), init?.method, JSON.parse(String(init?.body))]);
        return Response.json({ error: 'Zernio does not answer. Try again.' }, { status: 502 });
      }),
    );
    await userEvent.click(zernio.getByRole('button', { name: 'Allow changes' }));
    expect(await zernio.findByText('Zernio does not answer. Try again.')).toBeTruthy();
    expect(posts).toEqual([['/api/settings/zernio-login', 'POST', { from: 'settings', wish: 'allow' }]]);
    expect(zernio.getByRole<HTMLButtonElement>('button', { name: 'Allow changes' }).disabled).toBe(false);
  });

  it('goes to the key of a workspace that works with one and has no login', async () => {
    setup = setupOf({ zernio: 'wrong_key' });
    keys = keysOf({
      zernioLogin: { state: 'none', workspaceName: null, mayWrite: false, readOnlyChosen: false, barClosed: false, connectedBy: null },
    });
    show();
    expect((await row('Zernio')).getByRole('link', { name: 'Change key' }).getAttribute('href')).toBe('/settings#key-zernio');
  });

  it('shows a member the same states, and no way to change them', async () => {
    setup = setupOf({ zernio: 'wrong_key', ads: [] });
    keys = keysOf({ canChange: false, keys: { zernio: set, anthropic: none, openai: none, gemini: none } });
    show();

    expect((await row('Claude')).getByText('No key')).toBeTruthy();
    expect((await row('Ad accounts')).getByText('None chosen')).toBeTruthy();
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });

  it('reads the connections again on Check again, and says when it could not', async () => {
    show();
    await row('Zernio');
    setup = setupOf({ zernio: 'unknown' });
    asked.length = 0;
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }));

    expect(await (await row('Zernio')).findByText('No answer')).toBeTruthy();
    expect(asked.toSorted()).toEqual(['/api/settings/keys', '/api/setup']);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ error: { message: 'no' } }, { status: 500 })),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect((await row('Zernio')).getByText('No answer')).toBeTruthy();
  });
});
