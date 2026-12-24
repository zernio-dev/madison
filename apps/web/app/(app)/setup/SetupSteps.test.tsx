// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdsConnection, SetupAnswer } from '@madison/core/madison';
import type { RulesStatus } from '@madison/core/madison/setup/rules-contract';
import { ZERNIO_FOR_ALERTS } from '@madison/core/madison/setup/cloud-keys-contract';

import { ANTHROPIC_KEY_KEY } from '../claude-login/anthropic-key-api';
import { chosenPlatforms, Connections } from './Connections';
import { SetupPage } from './SetupPage';

vi.mock('next/navigation', () => ({
  usePathname: () => '/setup',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const fetchMock = vi.fn<typeof fetch>();
const ads = (platform: 'google' | 'meta', over: Partial<AdsConnection> = {}): AdsConnection => ({
  platform,
  state: 'connected',
  customerId: '123',
  name: 'Acme Ads',
  adAccountName: null,
  issues: [],
  ...over,
});
const none = (platform: 'google' | 'meta') => ads(platform, { state: 'missing', customerId: null, name: null, adAccountName: null });
const setup = (over: Partial<SetupAnswer> = {}): SetupAnswer => ({
  claude: { state: 'ok', setup: 'computer', kind: 'login', setting: null, plan: 'max' },
  claudeCode: null,
  agentDown: false,
  agentHasKey: true,
  zernio: 'connected',
  ads: [ads('google'), ads('meta')],
  complete: false,
  attention: true,
  zernioKey: { source: 'stored', last4: 'wxyz', canStore: true },
  company: null,
  earlierData: null,
  story: null,
  nextRuns: null,
  ...over,
});

/** What the server says of Madison's rules, how often the page read it, and any other call to it (there must be none). */
let rulesNow: RulesStatus[];
let reads: number;
let writes: unknown[];
let names: Array<{ name: string }>;

const open = (client = new QueryClient()) =>
  render(
    <QueryClientProvider client={client}>
      <SetupPage firstRun />
    </QueryClientProvider>,
  );

beforeEach(() => {
  // The step is in the address: each test starts with none.
  window.history.replaceState(null, '', '/setup');
  rulesNow = [];
  reads = 0;
  writes = [];
  names = [];
  fetchMock.mockReset().mockImplementation(async (input, init) => {
    if (String(input).endsWith('/setup/workspace')) {
      const sent = JSON.parse(String(init?.body)) as { name: string };
      names.push(sent);
      current = { ...current, company: { name: sent.name, asksName: false } };
      return Response.json({ ok: true });
    }
    if (String(input).includes('/api/setup/rules')) {
      if ((init?.method ?? 'GET') !== 'GET') writes.push(input);
      reads += 1;
      return Response.json({ rules: rulesNow });
    }
    return Response.json(current);
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

let current: SetupAnswer;

describe('the set-up steps', () => {
  it('starts a new install with one "Connect" button per platform and never says "Not found"', async () => {
    current = setup({ ads: [none('google'), none('meta')] });
    open();
    const steps = await screen.findByRole('group', { name: 'Choose your ad accounts' });
    expect(
      within(steps)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Connect', 'Connect']);
    for (const name of ['Connect Google Ads', 'Connect Meta Ads']) expect(within(steps).getByRole('button', { name })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/not found/i);
    // No ad account: the page does not even read the state of the rules.
    expect(reads).toBe(0);
  });
  it('asks for the company name while the file has the example company, sends it, and does not ask again', async () => {
    current = setup({ company: { name: 'Acme Bikes', asksName: true } });
    open();
    const box = await screen.findByLabelText('Company name');
    fireEvent.change(box, { target: { value: '  Dani Bikes  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
    await vi.waitFor(() => expect(names).toEqual([{ name: 'Dani Bikes' }]));
    await vi.waitFor(() => expect(screen.queryByLabelText('Company name')).toBeNull());
    // The card is gone: the top of the page has the name.
    await vi.waitFor(() => expect(screen.queryByRole('group', { name: 'Your company' })).toBeNull());
    // It is a card of the first step, above the key and the ad accounts, which have no "Step N" names of their own: the story has them.
    expect(screen.getByRole('region', { name: 'Step 1 of 4: Connect your ads' })).toBeTruthy();
    expect(screen.queryAllByRole('group', { name: /^Step \d/ })).toHaveLength(0);
    expect(screen.getByRole('group', { name: 'Choose your ad accounts' })).toBeTruthy();
  });
  const showModel = () =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Connections setup={current} guided part="claude" />
      </QueryClientProvider>,
    );
  it('shows Claude as a done row once it is logged in: no line for a key typed here, or the kind of login', async () => {
    fetchMock.mockImplementation(async (input) =>
      String(input).endsWith('/claude-login/api-key')
        ? Response.json({ key: { source: 'stored', last4: 'k7q2', canStore: true, inSettings: false } })
        : Response.json(current),
    );
    current = setup({ claude: { state: 'ok', setup: 'docker', kind: 'api_key', setting: 'ANTHROPIC_API_KEY', loginSource: 'app' } });
    showModel();
    const row = await screen.findByRole('group', { name: 'Claude' });
    expect(within(row).getByText('Connected')).toBeTruthy();
    expect(row.textContent).toBe('ClaudeConnected');
    expect(row.querySelector('input')).toBeNull();
    cleanup();
    // A login of .env: the same row, and no call for a typed key.
    fetchMock.mockClear();
    current = setup({
      claude: { state: 'ok', setup: 'docker', kind: 'token', setting: 'CLAUDE_CODE_OAUTH_TOKEN', loginSource: 'settings' },
    });
    showModel();
    const envRow = await screen.findByRole('group', { name: 'Claude' });
    expect(envRow.textContent).toBe('ClaudeConnected');
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith('/claude-login/api-key'))).toBe(false);
  });
  it('says that Claude Code does not run yet, and nothing once it is installed or when the agent service does not say', async () => {
    for (const [claudeCode, says] of [
      [{ installed: false, version: null }, true],
      [{ installed: true, version: '2.1.346' }, false],
      [null, false],
    ] as const) {
      current = setup({ claudeCode });
      showModel();
      await screen.findByRole('group', { name: 'Claude' });
      expect(screen.queryByRole('group', { name: 'Claude Code' })?.textContent.includes('Not ready') ?? false).toBe(says);
      cleanup();
    }
  });
  it('does not ask for the name when it is set, or when the page cannot read it', async () => {
    for (const company of [{ name: 'Dani Bikes', asksName: false }, null]) {
      current = setup({ company });
      open();
      await screen.findByRole('group', { name: 'Choose your ad accounts' });
      expect(screen.queryByLabelText('Company name')).toBeNull();
      cleanup();
    }
  });
  it('says nothing of Zernio while it works, and shows only its buttons when it does not', async () => {
    current = setup({ ads: [none('google'), none('meta')] });
    open();
    await screen.findByRole('group', { name: 'Choose your ad accounts' });
    expect(screen.queryByRole('group', { name: 'Zernio' })).toBeNull();
    cleanup();
    current = setup({ zernio: 'no_key', zernioKey: { source: 'none', last4: null, canStore: true }, ads: [none('google'), none('meta')] });
    open();
    expect(await screen.findByRole('button', { name: 'Log in with Zernio' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Use an API key' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Zernio' }).textContent).toBe('Log in with ZernioUse an API key');
    // The ad accounts come after it, and so does Continue.
    expect(screen.queryByRole('group', { name: 'Choose your ad accounts' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Use an API key' }));
    expect(screen.getByLabelText('Zernio API key')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add API key' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Log in with Zernio' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Choose ad account' })).toBeNull();
  });
  it('shows the key field at once where there is no Zernio login to choose', async () => {
    current = setup({ zernio: 'no_key', zernioKey: { source: 'none', last4: null, canStore: true, noLogin: true } });
    open();
    expect(await screen.findByLabelText('Zernio API key')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add API key' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Cancel|Continue|Log in/ })).toBeNull();
  });
  it('says Reconnect, with the button for it, when Zernio refuses the login that is in use', async () => {
    current = setup({ zernio: 'wrong_key', zernioKey: { source: 'login', last4: null, canStore: true } });
    open();
    const zernio = await screen.findByRole('group', { name: 'Zernio' });
    expect(zernio.textContent).toContain(`Your Zernio connection has ended. Connect again: your settings stay. ${ZERNIO_FOR_ALERTS}`);
    expect(within(zernio).getByRole('button', { name: 'Reconnect Zernio' })).toBeTruthy();
    expect(within(zernio).getByRole('button', { name: 'Use an API key' })).toBeTruthy();
  });
  it('keeps the key step open when it has something to say', async () => {
    current = setup({ agentHasKey: false });
    open();
    const key = await screen.findByRole('group', { name: 'Zernio' });
    expect(key.textContent).toContain('cannot read your ads yet');
    expect(within(key).getByRole('button', { name: 'Change' })).toBeTruthy();
  });

  describe("Madison's rules: the server makes them, and the page only shows how it goes", () => {
    const line = (platform: string) => screen.queryByRole('status', { name: `Alert rules of ${platform}` });
    it('asks the server to make nothing, does not hold Continue, and shows the state of each platform', async () => {
      current = setup({ complete: true, attention: false });
      rulesNow = [
        { platform: 'google', customerId: '123', state: 'making', nextTryAt: null, problem: null },
        { platform: 'meta', customerId: '123', state: 'ready', nextTryAt: null, problem: null },
      ];
      open();
      const done = (await screen.findByRole('button', { name: 'Continue' })) as HTMLButtonElement;
      await vi.waitFor(() => expect(line('Google Ads')?.textContent).toBe('Making alert rules…'));
      expect(line('Meta Ads')?.textContent).toBe('Alert rules ready.');
      expect(done.disabled).toBe(false);
      expect(writes).toEqual([]);
    });
    it('shows a failed try with the reason and the time of the next one', async () => {
      current = setup({ ads: [ads('google'), none('meta')] });
      rulesNow = [
        { platform: 'google', customerId: '123', state: 'failed', nextTryAt: '2026-12-16T10:05:00.000Z', problem: 'Zernio is busy.' },
      ];
      render(
        <QueryClientProvider client={new QueryClient()}>
          <Connections setup={current} guided part="connect" />
        </QueryClientProvider>,
      );
      await vi.waitFor(() =>
        expect(line('Google Ads')?.textContent).toMatch(
          /^Alert rules not made yet\. Zernio is busy\. Madison tries again (?:tomorrow |on [^.]+ )?at \d\d:\d\d\.$/,
        ),
      );
      expect(writes).toEqual([]);
    });
    it.each([
      ['2026-12-16T10:05:00.000Z', /^Alert rules not made yet\. Zernio was busy\. Madison tries again [^.]*at \d\d:\d\d\.$/],
      [null, /^Alert rules not made yet\. Zernio was busy\. Madison tries again by itself\.$/],
    ])('says one time that Madison tries again (next try: %s)', async (nextTryAt, text) => {
      current = setup({ ads: [ads('google'), none('meta')] });
      rulesNow = [
        { platform: 'google', customerId: '123', state: 'failed', nextTryAt, problem: 'Zernio was busy. Madison tries again by itself.' },
      ];
      render(
        <QueryClientProvider client={new QueryClient()}>
          <Connections setup={current} guided part="connect" />
        </QueryClientProvider>,
      );
      await vi.waitFor(() => expect(line('Google Ads')?.textContent).toMatch(text));
    });
    it('shows no line for a platform with no ad account, nor for an ad account that is no longer the chosen one', async () => {
      current = setup({ ads: [ads('google', { customerId: '456' }), none('meta')] });
      rulesNow = [
        { platform: 'google', customerId: '123', state: 'ready', nextTryAt: null, problem: null },
        { platform: 'meta', customerId: 'act_9', state: 'ready', nextTryAt: null, problem: null },
      ];
      open();
      await screen.findByRole('group', { name: 'Choose your ad accounts' });
      await vi.waitFor(() => expect(reads).toBeGreaterThan(0));
      await act(
        () =>
          new Promise<void>((resolve) => {
            setTimeout(resolve, 20);
          }),
      );
      expect(line('Google Ads')).toBeNull();
      expect(line('Meta Ads')).toBeNull();
    });
  });

  describe('the words on the page', () => {
    // No path, command or setting name: the person reads plain sentences.
    const FORBIDDEN = /\/|npm|scripts\/|\.env|docker|madison\.yaml|CLAUDE\.md|[A-Z]{2,}_[A-Z_]+|sync-rules|openssl/i;
    const states: [string, () => SetupAnswer][] = [
      ['a new install', () => setup({ ads: [none('google'), none('meta')] })],
      [
        'no key, and one that cannot be typed',
        () => setup({ zernio: 'no_key', zernioKey: { source: 'none', last4: null, canStore: false } }),
      ],
      [
        'a key from the settings that is refused',
        () => setup({ zernio: 'wrong_key', zernioKey: { source: 'env', last4: null, canStore: true } }),
      ],
      ['a key that cannot be read', () => setup({ zernio: 'no_key', zernioKey: { source: 'unreadable', last4: 'wxyz', canStore: true } })],
      ['a chat agent with no key', () => setup({ agentHasKey: false })],
      [
        'an ad account that Zernio does not reach, and one to connect again',
        () => setup({ ads: [ads('google', { state: 'not_found' }), ads('meta', { state: 'reconnect' })] }),
      ],
    ];
    it.each(states)('has none of them with %s', async (_name, make) => {
      current = make();
      open();
      await screen.findByText('Set up Madison');
      const text = document.body.textContent ?? '';
      expect(text.match(FORBIDDEN)).toBeNull();
    });
    it('names the "not reached" account without the word "Not found"', async () => {
      current = setup({ ads: [ads('google', { state: 'not_found' }), ads('meta')] });
      open();
      expect(await screen.findByText('Choose again')).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/not found/i);
    });
  });
});

describe('Connections: the ad accounts of the set-up page', () => {
  it('counts a platform as connected only with an ad account chosen, also while Zernio does not answer: as the end of the set-up', () => {
    const unknown = (platform: 'google' | 'meta', customerId: string | null) => ads(platform, { state: 'unknown', customerId });
    expect(chosenPlatforms([unknown('google', null), unknown('meta', null)])).toEqual([]);
    expect(chosenPlatforms([unknown('google', '1234567890'), unknown('meta', null)])).toEqual(['google']);
  });
});

describe('Settings > Connections: the one Claude row', () => {
  const NEEDED = { state: 'needed' as const, setup: 'docker' as const, kind: null, setting: null };
  const view = (claude: SetupAnswer['claude']) =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Connections setup={setup({ claude })} />
      </QueryClientProvider>,
    );

  it('says that Claude is logged in, with no field, no value, and no line of what it uses', () => {
    for (const [login, state] of [
      [{ state: 'ok' as const, setup: 'docker' as const, kind: 'api_key' as const, setting: 'ANTHROPIC_API_KEY' as const }, 'Key saved'],
      [
        { state: 'ok' as const, setup: 'docker' as const, kind: 'token' as const, setting: 'CLAUDE_CODE_OAUTH_TOKEN' as const },
        'Logged in',
      ],
    ] as const) {
      const { unmount } = view(login);
      const row = screen.getByRole('group', { name: 'Claude login' });
      expect(within(row).getByText(state)).toBeTruthy();
      expect(row.textContent).toBe(`${login.kind === 'api_key' ? 'Anthropic API key' : 'Claude login'}${state}`);
      expect(row.querySelector('input')).toBeNull();
      expect(screen.queryByRole('button', { name: /token/i })).toBeNull();
      expect(screen.getAllByRole('group', { name: 'Claude login' })).toHaveLength(1);
      unmount();
    }
  });
  it('shows the one command, and no field, for an agent that cannot take a key of the page', async () => {
    fetchMock.mockImplementation(async (input) =>
      String(input) === '/api/claude-login?of=claude'
        ? Response.json({ login: NEEDED, command: 'scripts/setup --claude-login' })
        : Response.json({}),
    );
    view(NEEDED);
    const row = screen.getByRole('group', { name: 'Claude login' });
    expect(await within(row).findByText('scripts/setup --claude-login')).toBeTruthy();
    expect(within(row).getByText('Login needed')).toBeTruthy();
    expect(row.textContent).not.toMatch(/\.env|token/);
    expect(row.querySelector('input')).toBeNull();
  });
});

describe('the Anthropic API key in the Claude row', () => {
  const view = (
    claude: SetupAnswer['claude'],
    key: { source: string; last4: string | null; canStore: boolean; inSettings: boolean } = {
      source: 'none',
      last4: null,
      canStore: true,
      inSettings: false,
    },
  ) => {
    fetchMock.mockImplementation(async (input) =>
      String(input).endsWith('/claude-login/api-key') ? Response.json({ key }) : Response.json(current),
    );
    return render(
      <QueryClientProvider client={new QueryClient()}>
        <Connections setup={setup({ claude })} />
      </QueryClientProvider>,
    );
  };

  it('takes a key when the agent has no login of its settings, in place of the card of steps', async () => {
    view({ state: 'needed', setup: 'docker', kind: null, setting: null, loginSource: null });
    const row = screen.getByRole('group', { name: 'Claude login' });
    expect(await within(row).findByLabelText('Anthropic API key', { selector: 'input' })).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Log in to Claude' })).toBeNull();
  });

  it('offers a key again after a login in the terminal took the login of .env out, also with no answer of the agent in between', async () => {
    let inSettings = true;
    fetchMock.mockImplementation(async (input) =>
      String(input).endsWith('/claude-login/api-key')
        ? Response.json({ key: { source: 'none', last4: null, canStore: true, inSettings } })
        : Response.json(current),
    );
    const queryClient = new QueryClient();
    const at = (claude: SetupAnswer['claude']) => (
      <QueryClientProvider client={queryClient}>
        <Connections setup={setup({ claude })} />
      </QueryClientProvider>
    );
    const reads = () => fetchMock.mock.calls.filter(([input]) => String(input).endsWith('/claude-login/api-key')).length;
    const { rerender } = render(
      at({ state: 'ok', setup: 'docker', kind: 'token', setting: 'CLAUDE_CODE_OAUTH_TOKEN', loginSource: 'settings' }),
    );
    await vi.waitFor(() => expect(queryClient.getQueryData(ANTHROPIC_KEY_KEY)).toMatchObject({ inSettings: true }));
    expect(reads()).toBe(1);
    expect(screen.queryByRole('button', { name: 'Use an Anthropic API key' })).toBeNull();
    inSettings = false;
    rerender(at(null));
    rerender(at({ state: 'ok', setup: 'docker', kind: 'login', setting: null, loginSource: null }));
    expect(await screen.findByRole('button', { name: 'Use an Anthropic API key' })).toBeTruthy();
    expect(reads()).toBe(2);
  });

  it.each([true, false])('keeps an open subscription login while the agent misses an answer (first-run page: %s)', async (guided) => {
    const claude = { state: 'needed', setup: 'docker', kind: null, setting: null, loginSource: null } as const;
    const url = 'https://claude.com/cai/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A28471%2Fcallback';
    const methods: string[] = [];
    let keyFails = false;
    fetchMock.mockImplementation(async (input, init) => {
      const path = String(input);
      if (path.endsWith('/claude-login/sign-in')) {
        methods.push(init?.method ?? 'GET');
        return Response.json({ signIn: { state: 'waiting', url, expiresAt: '2026-12-22T15:00:00.000Z' } });
      }
      if (path.endsWith('/claude-login/api-key'))
        return keyFails
          ? Response.json({ error: 'no answer' }, { status: 502 })
          : Response.json({ key: { source: 'none', last4: null, canStore: true, inSettings: false } });
      if (path.includes('/api/claude-login')) return Response.json({ login: claude, command: 'scripts/setup --claude-login' });
      return Response.json(current);
    });
    vi.stubGlobal('open', () => null);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const at = (over: Partial<SetupAnswer>) => (
      <QueryClientProvider client={queryClient}>
        <Connections setup={setup({ claude, ...over })} guided={guided} part={guided ? 'claude' : undefined} />
      </QueryClientProvider>
    );
    const { rerender } = render(at({}));
    fireEvent.click(await screen.findByRole('button', { name: 'Use your Claude subscription' }));
    await screen.findByRole('link', { name: /Open Anthropic’s login/ });

    rerender(at({ agentDown: true, claude: null }));
    keyFails = true;
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ANTHROPIC_KEY_KEY });
    });
    expect(queryClient.getQueryState(ANTHROPIC_KEY_KEY)?.status).toBe('error');
    expect(screen.getByRole('link', { name: /Open Anthropic’s login/ })).toBeTruthy();
    rerender(at({}));
    expect(screen.getByRole('link', { name: /Open Anthropic’s login/ })).toBeTruthy();
    expect(methods).not.toContain('DELETE');
  });

  it('in Settings with Codex, shows no Claude sign-in while the agent misses an answer', async () => {
    const claude = { state: 'needed', setup: 'computer', kind: null, setting: null, loginSource: null } as const;
    const model = { runtime: 'codex', needed: false, signedIn: true } as unknown as SetupAnswer['model'];
    fetchMock.mockImplementation(async (input) =>
      String(input).includes('/api/claude-login')
        ? Response.json({ login: claude, command: 'scripts/setup --claude-login' })
        : Response.json(current),
    );
    const queryClient = new QueryClient();
    const at = (over: Partial<SetupAnswer>) => (
      <QueryClientProvider client={queryClient}>
        <Connections setup={setup({ claude, model, ...over })} />
      </QueryClientProvider>
    );
    const { rerender } = render(at({}));
    const row = screen.getByRole('group', { name: 'Claude login' });
    const signIn = () => row.querySelector('code, button, input');
    expect(signIn()).toBeNull();
    rerender(at({ agentDown: true, claude: null, model: undefined }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(signIn()).toBeNull();
  });

  it('shows a key saved in Madison one time, with the way to change or remove it', async () => {
    view(
      { state: 'ok', setup: 'docker', kind: 'api_key', setting: 'ANTHROPIC_API_KEY', loginSource: 'app' },
      { source: 'stored', last4: 'wxyz', canStore: true, inSettings: false },
    );
    const row = screen.getByRole('group', { name: 'Claude login' });
    // Nobody checked that the key works now, so it is not "Logged in".
    expect(within(row).getByText('Key saved')).toBeTruthy();
    expect(row.textContent).not.toContain('wxyz');
    expect(await within(row).findByRole('button', { name: 'Change' })).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Remove' })).toBeTruthy();
    // The row names the key and says its state: nothing says it again under it.
    expect(within(row).getAllByText('Anthropic API key')).toHaveLength(1);
    expect(within(row).queryByRole('img', { name: 'Saved' })).toBeNull();
  });

  it('has no field when the login is in .env, or the agent is too old to say, or Madison runs without Docker', async () => {
    const env = { source: 'none', last4: null, canStore: true, inSettings: true };
    for (const [claude, key] of [
      [{ state: 'needed', setup: 'docker', kind: 'token', setting: 'CLAUDE_CODE_OAUTH_TOKEN', loginSource: 'settings' }, env],
      [{ state: 'ok', setup: 'docker', kind: 'api_key', setting: 'ANTHROPIC_API_KEY', loginSource: 'settings' }, env],
      [{ state: 'needed', setup: 'docker', kind: null, setting: null }, undefined],
      [{ state: 'needed', setup: 'computer', kind: null, setting: null, loginSource: null }, undefined],
    ] as const) {
      const { unmount } = view(claude as SetupAnswer['claude'], key);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(screen.queryByRole('group', { name: 'Anthropic API key' })).toBeNull();
      expect(screen.getByRole('group', { name: 'Claude login' }).querySelector('input')).toBeNull();
      unmount();
    }
    // A token of .env that Claude refuses: the reason, in place of a field that would change nothing.
    view({ state: 'needed', setup: 'docker', kind: 'token', setting: 'CLAUDE_CODE_OAUTH_TOKEN', loginSource: 'settings' }, env);
    expect(screen.getByText('Claude does not accept the subscription token in .env.')).toBeTruthy();
  });

  it('shows a saved key that the login of .env makes unused, with the way to remove it, in Settings', async () => {
    view(
      { state: 'ok', setup: 'docker', kind: 'api_key', setting: 'ANTHROPIC_API_KEY', loginSource: 'settings' },
      { source: 'stored', last4: 'abcd', canStore: true, inSettings: true },
    );
    const row = screen.getByRole('group', { name: 'Claude login' });
    expect(await within(row).findByRole('button', { name: 'Remove saved key' })).toBeTruthy();
  });
});

describe('the name of a chosen ad account', () => {
  const view = (over: Partial<AdsConnection>) =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Connections
          guided
          part="connect"
          setup={setup({ ads: [ads('google', { customerId: '1234567890', name: 'Example Google login', ...over }), none('meta')] })}
        />
      </QueryClientProvider>,
    );

  it('is the main line, with the id and the login dim below', () => {
    view({ adAccountName: 'Example Shop' });
    const row = screen.getByRole('group', { name: 'Google Ads' });
    expect(within(row).getByText('Example Shop')).toBeTruthy();
    expect(within(row).getByText('1234567890 · Example Google login')).toBeTruthy();
    expect(within(row).queryByText('Example Google login')).toBeNull();
  });
  it('is not said twice when the login has the same name', () => {
    view({ adAccountName: 'Example Google login' });
    const row = screen.getByRole('group', { name: 'Google Ads' });
    expect(within(row).getAllByText('Example Google login')).toHaveLength(1);
    expect(within(row).getByText('1234567890')).toBeTruthy();
  });
  it('is not known: the row shows the name of the login and the id, as before', () => {
    view({ adAccountName: null });
    const row = screen.getByRole('group', { name: 'Google Ads' });
    expect(within(row).getByText('Example Google login')).toBeTruthy();
    expect(within(row).getByText('1234567890')).toBeTruthy();
  });
});
