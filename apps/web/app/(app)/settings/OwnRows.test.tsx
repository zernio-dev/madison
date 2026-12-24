// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SetupAnswer, ZernioKeyStatus } from '@madison/core/madison';

import { MODEL_KEY } from '../model-provider/model-api';
import { Connections } from '../setup/Connections';
import { BLACK_AND_WHITE } from './OwnRows';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/settings',
  useSearchParams: () => new URLSearchParams(),
}));

const NONE = { source: 'none', last4: null, canStore: true } as const;
const CLAUDE = { state: 'ok', setup: 'docker', kind: 'login', setting: null, loginSource: null } as const;
type Provider = 'claude' | 'codex' | 'gemini';

const setupOf = (over: object = {}): SetupAnswer => ({
  claude: CLAUDE,
  model: { runtime: 'claude', needed: false },
  claudeCode: null,
  agentDown: false,
  agentHasKey: true,
  zernio: 'connected',
  ads: [],
  complete: true,
  attention: false,
  zernioKey: { source: 'login', last4: null, canStore: true },
  company: null,
  earlierData: null,
  story: null,
  nextRuns: null,
  ...over,
});
const codex = (over: object = {}) => ({ model: { runtime: 'codex', needed: false, signedIn: true, how: 'app_key', ...over } });
const gemini = () => ({ model: { runtime: 'gemini', needed: false, signedIn: true, how: 'app_key' } });
const NEEDS_KEY = { needed: true, signedIn: false, how: null };
const STORED = { ...NONE, source: 'stored' };
const NO_KEYS = { openai: false, gemini: false, endpoint: false };
const modelOf = (
  chosen: Provider,
  {
    running = chosen,
    model = null,
    keys = {},
    env = {},
    endpointUrl = null,
    ...over
  }: { running?: Provider; model?: string | null; keys?: object; env?: object; endpointUrl?: string | null } & Record<string, unknown> = {},
) => ({
  choice: { provider: chosen, model, endpointUrl },
  stored: true,
  canStore: true,
  keys: { openai: NONE, gemini: NONE, endpoint: NONE, ...keys },
  agent: {
    chosen,
    chosenFrom: 'app',
    running,
    available: ['claude', 'codex', 'gemini'],
    model: null,
    modelFrom: null,
    keysInSettings: { ...NO_KEYS, ...env },
    canSwitch: true,
    switchNeeds: null,
    starting: null,
    startFailed: null,
  },
  codexLogin: 'none',
  codexLoginRefused: null,
  codexKeyRefused: false,
  codexEndpoint: null,
  codexSendsNoKey: null,
  geminiSendsNoKey: null,
  codexSignIn: null,
  setup: 'docker',
  ...over,
});
/** What the page knows when the agent gives no answer. */
const SILENT = { agent: null, codexLogin: null };
const REFUSED = { keys: { openai: STORED }, codexKeyRefused: true, codexSendsNoKey: false };
type Status = Parameters<typeof modelOf>[1] & object;
/** From now on every read and every change of the model has this answer. */
const answer = (model: object) => {
  const before = fetch;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) =>
      String(url).startsWith('/api/setup/model') ? Response.json({ model, checked: true }) : before(url, init),
    ),
  );
};

function show(setup: SetupAnswer, model = modelOf('claude'), anthropicKey: object = NONE) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/setup/model') return Response.json({ model });
      if (url.startsWith('/api/claude-login/api-key')) return Response.json({ key: { ...NONE, inSettings: false, ...anthropicKey } });
      if (url.startsWith('/api/claude-login')) return Response.json({ login: setup.claude, command: null });
      return Response.json(setup);
    }),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <Connections setup={setup} />
    </QueryClientProvider>,
  );
  return { ...view, client };
}
const row = (name: string) => within(screen.getByRole('group', { name }));
const buttons = (name: string) =>
  row(name)
    .queryAllByRole('button')
    .map((button) => button.textContent);

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the model in Settings of a self-hosted Madison', () => {
  it('is one row with the provider and the model, opens its choice only on request, and leaves the state to the row of the login', async () => {
    show(setupOf(), modelOf('claude', { model: 'claude-opus-5-6' }));
    expect(await row('Model in use').findByText('claude-opus-5-6')).toBeTruthy();
    expect(row('Model in use').queryByText('Logged in')).toBeNull();
    expect(row('Claude login').getByText('Logged in')).toBeTruthy();
    expect(screen.getAllByText('Logged in')).toHaveLength(1);
    expect(screen.queryByRole('group', { name: 'Model provider' })).toBeNull();
    const change = row('Model in use').getByRole('button', { name: 'Change the model' });
    expect(change.getAttribute('aria-expanded')).toBe('false');
    await userEvent.click(change);
    expect(await screen.findByRole('group', { name: 'Model provider' })).toBeTruthy();
    await userEvent.click(row('Model in use').getByRole('button', { name: 'Close the model' }));
    expect(screen.queryByRole('group', { name: 'Model provider' })).toBeNull();
  });

  it.each([
    ['a saved key', { keys: { openai: STORED } }, 'OpenAI API key', 'Key saved'],
    ['a key of .env', { env: { openai: true } }, 'OpenAI API key', 'Set in .env'],
    // The key of .env wins over an address typed in the page: Codex goes to OpenAI itself.
    [
      'a key of .env and an endpoint of the page',
      { env: { openai: true }, endpointUrl: 'https://gw.example.com/v1' },
      'OpenAI API key',
      'Set in .env',
    ],
    ['a ChatGPT login', { codexLogin: 'chatgpt' }, 'ChatGPT login', 'Logged in'],
    ['a key of codex login', { codexLogin: 'api_key' }, 'Codex login', 'Key saved'],
    [
      'an endpoint with a key',
      { endpointUrl: 'https://gw.example.com/v1', keys: { endpoint: STORED }, codexEndpoint: true, codexSendsNoKey: false },
      'Endpoint key',
      'Key saved',
    ],
    [
      'an endpoint and a key of .env',
      { env: { openai: true, endpoint: true }, codexEndpoint: true, codexSendsNoKey: false },
      'Endpoint key',
      'Set in .env',
    ],
  ])('says what OpenAI runs with one time, in a row of its own: %s', async (_name, status, title, text) => {
    show(setupOf(codex()), modelOf('codex', status));
    const place = row('OpenAI login');
    expect(await place.findByText(text)).toBeTruthy();
    expect(place.getAllByText(title)[0]!.tagName).toBe('P');
    expect(row('Model in use').getByText('Default model')).toBeTruthy();
    // Said once: no second pill, and no check mark of the key under it.
    expect(screen.queryAllByText(/^(Key saved|Set in \.env|Logged in with ChatGPT|Codex has an API key)$/)).toHaveLength(
      text === 'Logged in' ? 0 : 1,
    );
    expect(place.queryByRole('group', { name: 'Endpoint key' })?.querySelector('[aria-label="Saved"]') ?? null).toBeNull();
    // Nothing new runs on Claude.
    expect(screen.getAllByRole('group', { name: 'Claude login' })).toHaveLength(1);
    expect(screen.queryByRole('group', { name: 'Model provider' })).toBeNull();
  });

  it.each([
    ['OpenAI', 'codex', {}, 'No key', '#provider-key-openai'],
    ['OpenAI', 'codex', { keys: { openai: { ...NONE, source: 'unreadable' } } }, 'Key not readable', '#provider-key-openai'],
    ['Gemini', 'gemini', {}, 'No key', '#provider-key-gemini'],
  ] as const)('has the field of %s open while it has the next step: %#', async (name, provider, status, text, field) => {
    show(setupOf(provider === 'codex' ? codex(NEEDS_KEY) : { model: { runtime: 'gemini', ...NEEDS_KEY } }), modelOf(provider, status));
    expect(row('Model in use').getByText(name)).toBeTruthy();
    expect((await row(`${name} login`).findByText(text)).querySelector('svg')).toBeTruthy();
    expect(document.querySelector(field)).toBeTruthy();
    expect(document.body.textContent).not.toContain('panel above');
  });

  it.each([
    [
      'an ended ChatGPT login',
      { codexLogin: 'refused', codexLoginRefused: 'chatgpt' },
      'ChatGPT login',
      'Login needed',
      /ChatGPT login has expired/,
    ],
    [
      'a refused key of codex login',
      { codexLogin: 'refused', codexLoginRefused: 'api_key' },
      'Codex login',
      'Key refused',
      /refused the API key/,
    ],
    [
      'a refused key of the endpoint',
      {
        endpointUrl: 'https://gw.example.com/v1',
        keys: { endpoint: STORED },
        codexEndpoint: true,
        codexSendsNoKey: false,
        codexKeyRefused: true,
      },
      'Endpoint key',
      'Key refused',
      /The endpoint refused/,
    ],
    [
      'a refused key of .env for the endpoint',
      { env: { openai: true, endpoint: true }, codexEndpoint: true, codexSendsNoKey: false, codexKeyRefused: true },
      'Endpoint key',
      'Key refused',
      /The endpoint refused OPENAI_API_KEY in \.env/,
    ],
    [
      'an endpoint of .env with no key',
      { env: { endpoint: true }, codexEndpoint: true, codexSendsNoKey: true, codexKeyRefused: true },
      'Endpoint key',
      'Key needed',
      /custom endpoint that has no key/,
    ],
  ])('says what is wrong one time, with no mark of a key that is saved: %s', async (_name, status, title, text, why) => {
    show(setupOf(codex(NEEDS_KEY)), modelOf('codex', status));
    const place = row('OpenAI login');
    expect(await place.findByText(text)).toBeTruthy();
    expect(place.getAllByText(title)[0]!.tagName).toBe('P');
    expect(screen.getAllByText(why)).toHaveLength(1);
    expect(screen.queryByText(/^(Login expired|Set in \.env|Key saved)$/)).toBeNull();
    expect(place.queryByRole('group', { name: 'Endpoint key' })?.querySelector('[aria-label="Saved"]') ?? null).toBeNull();
    expect(document.body.textContent).not.toContain('panel above');
  });

  it.each([
    ['nothing is saved', 'codex', {}, 'OpenAI login', 'Not known'],
    ['a key is saved', 'codex', { keys: { openai: STORED } }, 'OpenAI API key', 'Key saved'],
    ['no Gemini key is saved', 'gemini', {}, 'Gemini API key', 'Not known'],
  ] as const)('says "Not known", and never "No key", while the agent does not answer: %s', async (_name, provider, status, title, text) => {
    show(setupOf({ agentDown: true, claude: null, model: undefined }), { ...modelOf(provider, status), ...SILENT } as never);
    // The agent never answered, so the row comes with what the page itself keeps.
    const place = within(await screen.findByRole('group', { name: `${provider === 'codex' ? 'OpenAI' : 'Gemini'} login` }));
    expect(place.getByText(text)).toBeTruthy();
    expect(place.getAllByText(title)[0]!.tagName).toBe('P');
    expect(screen.queryByText('No key')).toBeNull();
  });

  it.each([
    ['OpenAI', 'codex', { keys: { openai: STORED }, codexSendsNoKey: true }],
    ['Gemini', 'gemini', { keys: { gemini: STORED }, geminiSendsNoKey: true }],
  ] as const)('does not call a key saved when the agent does not have it, and looks again: %s', async (name, provider, status) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { client } = show(setupOf(provider === 'codex' ? codex() : gemini()), modelOf(provider, status));
    expect(await row(`${name} login`).findByText('Not in use')).toBeTruthy();
    expect(screen.queryByText('Key saved')).toBeNull();
    expect(screen.queryByRole('img', { name: 'Saved' })).toBeNull();
    // One missed answer of the agent does not make it a saved key that works.
    await act(async () => void client.setQueryData(MODEL_KEY, { ...modelOf(provider, status), ...SILENT }));
    expect(row(`${name} login`).getByText('Not in use')).toBeTruthy();
    // The agent took it meanwhile: the row says so with no press.
    answer(modelOf(provider, { ...status, codexSendsNoKey: false, geminiSendsNoKey: false }));
    await act(() => vi.advanceTimersByTimeAsync(16_000));
    expect(row(`${name} login`).getByText('Key saved')).toBeTruthy();
  });

  it('says that a Gemini key is saved at once, while the set-up still has its answer of before', async () => {
    show(setupOf({ model: { runtime: 'gemini', ...NEEDS_KEY } }), modelOf('gemini', { keys: { gemini: STORED }, geminiSendsNoKey: false }));
    expect(await row('Gemini login').findByText('Key saved')).toBeTruthy();
    expect(screen.queryByText('Not in use')).toBeNull();
  });

  it.each([
    ['a refused key', REFUSED, 'Key refused'],
    ['an ended ChatGPT login', { codexLogin: 'refused', codexLoginRefused: 'chatgpt' }, 'Login needed'],
    [
      'an endpoint that gets no key',
      { env: { endpoint: true }, keys: { endpoint: STORED }, codexEndpoint: true, codexSendsNoKey: true },
      'Key needed',
    ],
  ])('stays with %s when the agent misses an answer, and reads again', async (_name, status: Status, text) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { client } = show(setupOf(codex(NEEDS_KEY)), modelOf('codex', status));
    expect(await row('OpenAI login').findByText(text)).toBeTruthy();
    const silent = { ...modelOf('codex', { keys: status.keys ?? {} }), ...SILENT };
    answer(silent);
    await act(async () => void client.setQueryData(MODEL_KEY, silent));
    expect(row('OpenAI login').getByText(text)).toBeTruthy();
    expect(screen.queryByText('Key saved')).toBeNull();
    expect(screen.queryByRole('img', { name: 'Saved' })).toBeNull();
    const reads = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url) === '/api/setup/model').length;
    const before = reads();
    await act(() => vi.advanceTimersByTimeAsync(16_000));
    expect(reads()).toBe(before + 1);
    expect(row('OpenAI login').getByText(text)).toBeTruthy();
  });

  it('keeps a key that is typed when the agent misses an answer', async () => {
    const { client } = show(setupOf(codex(NEEDS_KEY)), modelOf('codex'));
    const field = await row('OpenAI login').findByLabelText('OpenAI API key', { selector: 'input' });
    await userEvent.type(field, 'half a key');
    await act(async () => void client.setQueryData(MODEL_KEY, { ...modelOf('codex'), ...SILENT }));
    expect(row('OpenAI login').getByLabelText('OpenAI API key', { selector: 'input' })).toBe(field);
    expect((field as HTMLInputElement).value).toBe('half a key');
  });

  it('forgets a refusal only for the key that was changed, while the agent gives no answer', async () => {
    const { client } = show(setupOf(codex(NEEDS_KEY)), modelOf('codex', REFUSED));
    expect(await row('OpenAI login').findByText('Key refused')).toBeTruthy();
    const silent = { ...modelOf('codex', { keys: { openai: STORED } }), ...SILENT };
    answer(silent);
    await act(async () => void client.setQueryData(MODEL_KEY, silent));
    // Another model: the same key is still refused.
    await userEvent.click(row('Model in use').getByRole('button', { name: 'Change the model' }));
    await userEvent.type(row('Model provider').getByRole('combobox'), 'gpt-5.5');
    await userEvent.click(row('Model provider').getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(screen.getByText(/^Saved: model/)).toBeTruthy());
    expect(row('OpenAI login').getByText('Key refused')).toBeTruthy();
    // Another key: nobody refused that one.
    await userEvent.click(row('OpenAI login').getByRole('button', { name: 'Change' }));
    await userEvent.type(
      row('OpenAI login').getByLabelText('OpenAI API key', { selector: 'input' }),
      ['sk', 'a-made-up-key-0123456789'].join('-'),
    );
    await userEvent.click(row('OpenAI login').getByRole('button', { name: 'Save' }));
    expect(await row('OpenAI login').findByText('Key saved')).toBeTruthy();
    expect(row('OpenAI login').queryByText('Key refused')).toBeNull();
  });

  it('claims nothing of a start that nobody knows of, after a switch with no answer of the agent', async () => {
    const failed = modelOf('codex', { running: 'claude' });
    show(setupOf(), { ...failed, agent: { ...failed.agent, startFailed: 'The start check failed.' } } as never);
    expect(await screen.findByText(/The start check failed/)).toBeTruthy();
    answer({ ...modelOf('gemini'), ...SILENT });
    await userEvent.click(row('Model provider').getByRole('radio', { name: 'Gemini' }));
    expect(await row('Gemini login').findByText('Not known')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/start check failed|does not run in this Madison now|log says why/);
  });

  it('names the setting of .env that is refused, also while another provider is chosen', async () => {
    show(
      setupOf(codex(NEEDS_KEY)),
      modelOf('gemini', { running: 'codex', env: { openai: true }, codexKeyRefused: true, codexSendsNoKey: false }),
    );
    expect(await row('OpenAI login').findByText(/refused OPENAI_API_KEY in \.env/)).toBeTruthy();
  });

  it('says that the key of a provider that still runs is refused, with no word of a field that is not there', async () => {
    show(
      setupOf(codex({ ...NEEDS_KEY, how: 'app_key', refused: 'key' })),
      modelOf('gemini', { running: 'codex', keys: { openai: STORED }, codexKeyRefused: true, codexSendsNoKey: false }),
    );
    expect(await row('OpenAI login').findByText('Key refused')).toBeTruthy();
    expect(row('OpenAI login').queryByText(/below/)).toBeNull();
    expect(document.querySelector('#provider-key-gemini')).toBeTruthy();
  });

  it('has a row for the key that runs, and one for the provider that was chosen and does not run yet', async () => {
    show(
      setupOf({ model: { runtime: 'gemini', needed: false, signedIn: true, how: 'app_key' } }),
      modelOf('codex', { running: 'gemini', keys: { gemini: STORED } }),
    );
    expect(await row('Gemini login').findByText('Key saved')).toBeTruthy();
    expect(row('OpenAI login').getByText('No key')).toBeTruthy();
    expect(document.querySelectorAll('#provider-key-openai')).toHaveLength(1);
    expect(document.querySelector('#provider-key-gemini')).toBeNull();
  });

  it('says one time, with a way to try again, that the page could not read the model', async () => {
    show(setupOf(codex(NEEDS_KEY)), null as never);
    expect(await row('OpenAI login').findByRole('button', { name: 'Try again' })).toBeTruthy();
    await userEvent.click(row('Model in use').getByRole('button', { name: 'Change the model' }));
    expect(screen.getAllByText('Madison could not read its model provider.')).toHaveLength(1);
  });

  it('keeps the name of the Anthropic key while the agent misses an answer', async () => {
    const claude = { ...CLAUDE, kind: 'api_key', loginSource: 'app' };
    const { rerender, client } = show(setupOf({ claude }), modelOf('claude'), STORED);
    expect(await row('Claude login').findByRole('button', { name: 'Remove' })).toBeTruthy();
    rerender(
      <QueryClientProvider client={client}>
        <Connections setup={setupOf({ agentDown: true, claude: null, model: undefined })} />
      </QueryClientProvider>,
    );
    expect(row('Claude login').getAllByText('Anthropic API key')).toHaveLength(1);
    expect(row('Claude login').getByText('Not known')).toBeTruthy();
    expect(row('Claude login').getByRole('button', { name: 'Remove' })).toBeTruthy();
  });

  it('shows why the chosen provider does not run, and names the one that runs', async () => {
    show(setupOf(), modelOf('codex', { running: 'claude' }));
    expect(await screen.findByText(/OpenAI does not run in this Madison now/)).toBeTruthy();
    expect(row('Model in use').getByText('Claude')).toBeTruthy();
    expect(row('Model in use').getByText('Default model')).toBeTruthy();
    // The key that OpenAI waits for has its row.
    expect(row('OpenAI login').getByText('No key')).toBeTruthy();
    expect(row('OpenAI login').getByLabelText('OpenAI API key', { selector: 'input' })).toBeTruthy();
    // The row names the key: the label of the field is for a screen reader.
    expect(document.querySelector('label[for="provider-key-openai"]')!.className).toContain('sr-only');
  });

  it('never names the model of a provider that does not run', async () => {
    const chosen = modelOf('codex', { running: 'claude' });
    show(setupOf(), { ...chosen, agent: { ...chosen.agent, model: 'gpt-5.2-codex', modelFrom: 'settings' } } as never);
    expect(await row('Model in use').findByText('Default model')).toBeTruthy();
    expect(row('Model in use').queryByText('gpt-5.2-codex')).toBeNull();
  });

  it('says of an API key only that it is saved, or where it is set', () => {
    show(setupOf({ claude: { ...CLAUDE, kind: 'api_key', loginSource: 'app' } }));
    expect(row('Claude login').getByText('Anthropic API key')).toBeTruthy();
    expect(row('Claude login').getByText('Key saved')).toBeTruthy();
    cleanup();
    show(setupOf({ claude: { ...CLAUDE, kind: 'api_key', loginSource: 'settings' } }));
    expect(row('Claude login').getByText('Set in .env')).toBeTruthy();
  });

  it('keeps the typed key and the open panel when another provider starts to run', async () => {
    const needed = { ...CLAUDE, state: 'needed', kind: null };
    const claudeRuns = setupOf({ claude: needed, model: { runtime: 'claude', needed: true } });
    const { rerender, client } = show(claudeRuns);
    await userEvent.type(await screen.findByLabelText('Anthropic API key', { selector: 'input' }), 'typed');
    await userEvent.click(screen.getByRole('button', { name: 'Change the model' }));
    const panel = await screen.findByRole('group', { name: 'Model provider' });
    const field = document.querySelector('#anthropic-key');
    expect(field).toBeTruthy();
    rerender(
      <QueryClientProvider client={client}>
        <Connections setup={setupOf({ claude: needed, ...codex() })} />
      </QueryClientProvider>,
    );
    expect(row('Model in use').getByText('OpenAI')).toBeTruthy();
    expect(document.querySelector<HTMLInputElement>('#anthropic-key')).toBe(field);
    expect(document.querySelector<HTMLInputElement>('#anthropic-key')!.value).toBe('typed');
    expect(screen.getByRole('group', { name: 'Model provider' })).toBe(panel);
  });

  it('keeps the login of a person whose Claude login ended when another provider starts to run', async () => {
    const ended = { ...CLAUDE, state: 'needed' };
    const { rerender, client } = show(setupOf({ claude: ended, model: { runtime: 'claude', needed: true } }));
    expect(screen.getByText('Your Claude login has ended.')).toBeTruthy();
    const field = await screen.findByLabelText('Anthropic API key', { selector: 'input' });
    await userEvent.type(field, 'typed');
    rerender(
      <QueryClientProvider client={client}>
        <Connections setup={setupOf({ claude: ended, ...codex() })} />
      </QueryClientProvider>,
    );
    expect(row('Model in use').getByText('OpenAI')).toBeTruthy();
    expect(document.querySelector<HTMLInputElement>('#anthropic-key')).toBe(field);
    expect((field as HTMLInputElement).value).toBe('typed');
  });

  it('keeps the panel through a read with no answer, and reads the model again when the agent is back', async () => {
    const { rerender, client } = show(setupOf(codex(NEEDS_KEY)), modelOf('codex'));
    const field = await waitFor(() => {
      const found = document.querySelector<HTMLInputElement>('#provider-key-openai');
      expect(found).toBeTruthy();
      return found!;
    });
    await userEvent.type(field, 'typed');
    let reads = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/setup/model') reads += 1;
        return new Response('{}', { status: 500 });
      }),
    );
    const at = (setup: SetupAnswer) => (
      <QueryClientProvider client={client}>
        <Connections setup={setup} />
      </QueryClientProvider>
    );
    rerender(at(setupOf({ agentDown: true, claude: null, model: undefined })));
    expect(reads).toBe(0);
    rerender(at(setupOf(codex(NEEDS_KEY))));
    await waitFor(() => expect(reads).toBe(1));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(document.querySelector<HTMLInputElement>('#provider-key-openai')?.value).toBe('typed');
  });

  it('names the chosen provider, and not Claude, when the agent does not answer from the start', async () => {
    show(setupOf({ agentDown: true, claude: null, model: undefined }), { ...modelOf('gemini'), agent: null } as never);
    expect(await row('Model in use').findByText('Gemini')).toBeTruthy();
    expect(row('Model in use').getByText('No answer')).toBeTruthy();
    expect(row('Model in use').queryByText('Default model')).toBeNull();
  });

  it.each([
    [
      'openai',
      modelOf('codex', { keys: { openai: { ...NONE, source: 'stored' } } }),
      codex({ refused: 'key', needed: true }),
      'OpenAI login',
      NONE,
    ],
    [
      'anthropic',
      modelOf('claude'),
      { claude: { ...CLAUDE, state: 'needed', kind: 'api_key', loginSource: 'app' } },
      'Claude login',
      { source: 'stored' },
    ],
  ])('has no check mark beside a refused key, and says it once: %s', async (_name, model, over, name, anthropicKey) => {
    show(setupOf(over), { ...model, codexKeyRefused: name === 'OpenAI login' }, anthropicKey);
    expect(await row(name).findByRole('button', { name: 'Change' })).toBeTruthy();
    expect(screen.getAllByText('Key refused')).toHaveLength(1);
    expect(row(name).getByText('Key refused')).toBeTruthy();
    expect(screen.queryByRole('img', { name: 'Saved' })).toBeNull();
    expect(row(name).getAllByText(/^(OpenAI|Anthropic) API key$/)).toHaveLength(1);
  });

  it('says so when the agent does not answer', () => {
    show(setupOf({ agentDown: true, claude: null, model: undefined }));
    expect(row('Model in use').getByText('No answer').querySelector('svg')).toBeTruthy();
    expect(row('Model in use').getByText('The agent service does not answer. Check that it runs.')).toBeTruthy();
  });
});

describe('Zernio in Settings of a self-hosted Madison', () => {
  const zernio = (source: ZernioKeyStatus['source'], over: object = {}) =>
    show(setupOf({ zernioKey: { source, last4: null, canStore: true }, ...over }));

  it.each([
    ['login', {}, 'Connected', 'Your Zernio login', ['Connect again', 'Use an API key']],
    ['stored', {}, 'Connected', 'API key', ['Change', 'Use your Zernio login']],
    ['stored', { zernio: 'wrong_key' }, 'Key refused', 'API key', ['Change', 'Use your Zernio login']],
    ['none', { zernio: 'no_key' }, 'Not connected', null, ['Log in with Zernio', 'Use an API key']],
    ['reconnect', { zernio: 'no_key' }, 'Connection ended', null, ['Reconnect Zernio', 'Use an API key']],
    ['env', {}, 'Connected', 'Key from Madison’s settings', []],
  ] as const)('with "%s" %o: the state, what is in use, and the next step first', (source, over, state, detail, names) => {
    zernio(source, over);
    expect(row('Zernio').getByText(state)).toBeTruthy();
    if (detail) expect(row('Zernio').getByText(detail)).toBeTruthy();
    expect(buttons('Zernio')).toEqual(names);
  });

  it('opens the key field in the row, keeps it through a read with no answer, and closes it again', async () => {
    const { rerender, client } = zernio('none', { zernio: 'no_key' });
    expect(document.querySelector('input')).toBeNull();
    await userEvent.click(row('Zernio').getByRole('button', { name: 'Use an API key' }));
    const field = screen.getByLabelText('Zernio API key');
    expect(document.activeElement).toBe(field);
    rerender(
      <QueryClientProvider client={client}>
        <Connections setup={setupOf({ zernio: 'unknown', zernioKey: null })} />
      </QueryClientProvider>,
    );
    expect(screen.getByLabelText('Zernio API key')).toBe(field);
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(document.querySelector('input')).toBeNull();
  });
});

it('gives the forms that Settings shares with the set-up the colours of the text', () => {
  const { container } = show(setupOf({ claude: { ...CLAUDE, state: 'needed', kind: null } }));
  const rows = container.querySelector<HTMLElement>('.divide-y')!;
  for (const name of Object.keys(BLACK_AND_WHITE)) expect(rows.style.getPropertyValue(name)).not.toBe('');
  // The states themselves carry no colour.
  expect(row('Claude login').getByText('Login needed').className).not.toMatch(/danger|warning|success/);
});
