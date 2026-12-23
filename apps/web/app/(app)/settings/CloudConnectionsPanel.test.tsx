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
    expect((await row('Claude')).getByRole('link', { name: 'Add the key' }).getAttribute('href')).toBe('/settings#key-anthropic');
    expect((await row('Google Ads')).getByRole('link', { name: 'Open Ad accounts' }).getAttribute('href')).toBe('/ad-accounts');
  });

  it('offers no way to fix a state that Madison does not know', async () => {
    setup = setupOf({ zernio: 'unknown', ads: [{ ...google, state: 'unknown' }] });
    show();
    expect(await row('Google Ads')).toBeTruthy();
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });

  it('sends an owner to connect Zernio again where Zernio is a login', async () => {
    setup = setupOf({ zernio: 'no_key' });
    keys = keysOf({ zernioLogin: { state: 'reconnect', workspaceName: 'Acme', mayWrite: true, connectedBy: 'u1' } });
    show();

    const connect = (await row('Zernio')).getByRole('link', { name: 'Connect Zernio' });
    expect(connect.getAttribute('href')).toBe('/settings#zernio-login');
    expect(connect.textContent).toBe('Connect');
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
