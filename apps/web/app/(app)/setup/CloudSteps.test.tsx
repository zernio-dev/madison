// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdsConnection, SetupAnswer } from '@madison/core/madison';
import type { CloudKeys } from '@madison/core/madison/setup/cloud-keys-contract';

import { CheckAgain, ZERNIO_LINKS } from './CloudSteps';
import { Connections } from './Connections';

// The first steps in a workspace of the cloud: the workspace's Zernio key and model key, with the fields of Settings (CLOUDKEYS),
// and the ad accounts without the ad platform login, which only returns to an address of one computer.

vi.mock('next/navigation', () => ({
  usePathname: () => '/setup',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const fetchMock = vi.fn<typeof fetch>();
const missing = (platform: 'google' | 'meta'): AdsConnection => ({
  platform,
  state: 'missing',
  customerId: null,
  name: null,
  adAccountName: null,
  issues: [],
});
const notChosen = (platform: 'google' | 'meta'): AdsConnection => ({ ...missing(platform), state: 'not_chosen', name: 'Acme Ads' });

const answer = (over: Partial<SetupAnswer> = {}): SetupAnswer => ({
  cloud: true,
  claude: { state: 'needed', setup: 'computer', kind: 'api_key', setting: null, loginSource: null },
  model: { runtime: 'claude', needed: true },
  claudeCode: null,
  agentDown: false,
  agentHasKey: null,
  zernio: 'connected',
  ads: [notChosen('google'), missing('meta')],
  complete: false,
  attention: true,
  zernioKey: { source: 'stored', last4: 'wxyz', canStore: true },
  company: null,
  earlierData: null,
  story: null,
  nextRuns: null,
  ...over,
});

const none = { state: 'none', last4: null } as const;
let keys: CloudKeys;

const show = (setup: SetupAnswer, part: 'connect', unread = false, rests = false) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Connections setup={setup} unread={unread} rests={rests} guided part={part} />
    </QueryClientProvider>,
  );

beforeEach(() => {
  keys = {
    keys: { zernio: { state: 'set', last4: 'wxyz' }, anthropic: none, openai: none, gemini: none },
    model: { provider: 'claude', model: null },
    canStore: true,
    canChange: true,
  };
  fetchMock.mockReset().mockImplementation(async (input) => {
    const url = String(input);
    if (url.endsWith('/api/settings/keys')) return Response.json(keys);
    if (url.includes('/api/setup/rules')) return Response.json({ rules: [] });
    return Response.json({ error: { message: `unexpected ${url}` } }, { status: 500 });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Connections in the cloud', () => {
  it("step 1: the workspace's Zernio key field, and the ad accounts with no login of an ad platform", async () => {
    keys = { ...keys, keys: { ...keys.keys, zernio: none } };
    show(answer({ zernio: 'no_key', zernioKey: { source: 'none', last4: null, canStore: true } }), 'connect');
    expect(await screen.findByText('Zernio API key')).toBeTruthy();
    cleanup();
    show(answer(), 'connect');
    expect(await screen.findByRole('button', { name: 'Choose ad account' })).toBeTruthy();
    // Meta is not connected in Zernio: its row starts Zernio's login from here, as on a self-hosted install.
    expect(screen.getByRole('button', { name: 'Connect Meta Ads' })).toBeTruthy();
    // No call to a route of one computer: the self-hosted key and the model logins.
    for (const [input] of fetchMock.mock.calls) expect(String(input)).not.toMatch(/\/api\/setup\/(zernio-key|model)/);
  });

  it('reconnects from here an ad account whose login ended', async () => {
    show(answer({ ads: [{ ...notChosen('google'), state: 'reconnect', customerId: '123' }, missing('meta')] }), 'connect');
    expect(await screen.findByRole('button', { name: 'Reconnect Google Ads' })).toBeTruthy();
  });

  it('step 1 shows a person with no Zernio account the way to a key: sign up, then create the key', async () => {
    keys = { ...keys, keys: { ...keys.keys, zernio: none } };
    show(answer({ zernio: 'no_key', zernioKey: { source: 'none', last4: null, canStore: true } }), 'connect');
    expect(await screen.findByText(/Madison reads your Google Ads and Meta ads through Zernio, with this key/)).toBeTruthy();
    const links = [
      ['Sign up at zernio.com', ZERNIO_LINKS.signUp],
      ['API keys', ZERNIO_LINKS.apiKeys],
    ] as const;
    for (const [name, href] of links) {
      const link = screen.getAllByRole('link', { name }).find((element) => element.getAttribute('href') === href);
      expect(link?.getAttribute('target')).toBe('_blank');
      expect(link?.getAttribute('rel')).toContain('noopener');
    }
  });

  it('step 1 drops the how-to once the workspace has a key, and for a member who cannot add one', async () => {
    // The key works: the step shrinks to its line, and the ad accounts come next.
    show(answer(), 'connect');
    expect(await screen.findByRole('button', { name: 'Choose ad account' })).toBeTruthy();
    expect(screen.queryByText(/No Zernio account yet/)).toBeNull();
    cleanup();
    keys = { ...keys, keys: { ...keys.keys, zernio: none }, canChange: false };
    show(answer({ zernio: 'no_key', zernioKey: { source: 'none', last4: null, canStore: true } }), 'connect');
    expect(await screen.findByText(/Only the owner of the workspace can change this/)).toBeTruthy();
    expect(screen.queryByText(/No Zernio account yet/)).toBeNull();
  });

  it('under the ad accounts: Check again only while Zernio gives no answer or the last look failed, with no link away', async () => {
    show(answer(), 'connect');
    expect(await screen.findByRole('button', { name: 'Choose ad account' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Connections' })).toBeNull();
    cleanup();
    show(answer({ zernio: 'unknown' }), 'connect');
    expect(await screen.findByRole('button', { name: 'Check again' })).toBeTruthy();
    cleanup();
    show(answer(), 'connect', true);
    expect(await screen.findByRole('button', { name: 'Check again' })).toBeTruthy();
    cleanup();
    // Zernio answered for one platform only.
    show(answer({ ads: [notChosen('google'), { ...missing('meta'), state: 'unknown' }] }), 'connect');
    expect(await screen.findByRole('button', { name: 'Check again' })).toBeTruthy();
    expect(screen.getByText('Madison could not check your ad accounts.')).toBeTruthy();
    cleanup();
    const onCheck = vi.fn();
    render(<CheckAgain onCheck={onCheck} />);
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(onCheck).toHaveBeenCalledTimes(1);
  });

  it('has Check again for a step that is still missing when the page does not look often any more, and says no failure', async () => {
    const noKey = { zernio: 'no_key' as const, zernioKey: { source: 'none' as const, last4: null, canStore: true } };
    for (const still of [answer(), answer(noKey), { ...answer(), cloud: undefined }]) {
      show(still, 'connect', false, true);
      expect(await screen.findByRole('button', { name: 'Check again' })).toBeTruthy();
      expect(screen.queryByText('Madison could not check your ad accounts.')).toBeNull();
      cleanup();
    }
    // Nothing is missing: there is nothing to look for.
    show(answer({ ads: [{ ...notChosen('google'), state: 'connected', customerId: '123' }, missing('meta')] }), 'connect', false, true);
    expect(await screen.findByRole('button', { name: 'Connect Meta Ads' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
  });
});
