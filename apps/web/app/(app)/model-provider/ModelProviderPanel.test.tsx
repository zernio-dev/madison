// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useSetup } from '../setup/use-setup';

import { MODEL_KEY } from './model-api';
import { ModelProviderPanel } from './ModelProviderPanel';

// In parts, so that the secret scan does not take a made-up key for a real one.
const OPENAI_KEY = ['sk', 'proj', 'pasted-by-the-owner-abcdefghijklmnop-wxyz'].join('-');
const API = '/api/setup/model';
const fetchMock = vi.fn<typeof fetch>();

type Status = Record<string, unknown> & { choice: { provider: string; model: string | null; endpointUrl: string | null } };
const none = { source: 'none', last4: null, canStore: true };
const agentOf = (over: Record<string, unknown> = {}) => ({
  chosen: 'claude',
  chosenFrom: null,
  running: 'claude',
  available: ['claude'],
  model: null,
  modelFrom: null,
  keysInSettings: { openai: false, gemini: false, endpoint: false },
  ...over,
});
let status: Status;
const statusOf = (over: Partial<Status> = {}): Status => ({
  choice: { provider: 'claude', model: null, endpointUrl: null },
  stored: false,
  canStore: true,
  keys: { openai: none, gemini: none, endpoint: none },
  agent: agentOf(),
  codexLogin: 'missing',
  codexSignIn: 'docker compose exec agent env CODEX_HOME=/data/service/.local/share/madison-agentd/codex codex login --device-auth',
  setup: 'docker',
  ...over,
});

const show = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ModelProviderPanel />
    </QueryClientProvider>,
  );
function SetupSteps() {
  useSetup();
  return null;
}
/** The panel with the steps of the set-up page beside it, which read the set-up answer (`/api/setup`). */
const showWithSteps = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SetupSteps />
      <ModelProviderPanel />
    </QueryClientProvider>,
  );
const calls = (url: string, method: string) => fetchMock.mock.calls.filter(([to, init]) => String(to) === url && init?.method === method);

beforeEach(() => {
  status = statusOf();
  fetchMock.mockReset().mockImplementation(async (url, init) => {
    const to = String(url);
    if (to === API && init?.method === 'PUT') {
      const choice = JSON.parse(String(init.body));
      status = { ...status, choice, stored: true };
      return Response.json({ model: status });
    }
    if (to === `${API}/keys/openai` && init?.method === 'PUT') {
      status = { ...status, keys: { ...(status.keys as object), openai: { source: 'stored', last4: 'wxyz', canStore: true } } };
      return Response.json({ model: status, checked: true });
    }
    if (to === `${API}/codex-login` && init?.method === 'POST') {
      status = { ...status, codexLogin: 'chatgpt' };
      return Response.json({ model: status });
    }
    if (to === API) return Response.json({ model: status });
    return Response.json({});
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The second way, under the key field: whether it is open. */
const subscription = async () =>
  (await screen.findByRole('button', { name: 'Use your ChatGPT subscription' })).getAttribute('aria-expanded');
const openSubscription = async () => fireEvent.click(await screen.findByRole('button', { name: 'Use your ChatGPT subscription' }));

describe('the model provider of the first-run page and of Settings', () => {
  it('has Claude chosen by default, with no terms line (the docs have the rule)', async () => {
    show();
    const claude = await screen.findByRole('radio', { name: /Claude/ });
    expect(claude.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: 'OpenAI' }).getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByRole('note', { name: 'Terms' })).toBeNull();
    expect(screen.queryByText(/A team or a company uses an API key/)).toBeNull();
    // Nothing of another provider while Claude is chosen.
    expect(screen.queryByLabelText('OpenAI API key', { selector: 'input' })).toBeNull();
  });

  it('shows each provider with its own logo, hidden from screen readers so the name alone names the choice', async () => {
    show();
    await screen.findByRole('radio', { name: /Claude/ });
    const logos: [RegExp, string][] = [
      [/^Claude/, 'claude'],
      [/^OpenAI$/, 'openai'],
      [/^Gemini$/, 'gemini'],
    ];
    for (const [name, file] of logos) {
      const radio = screen.getByRole('radio', { name });
      const marks = radio.querySelectorAll<HTMLElement>('[aria-hidden="true"]');
      expect(marks).toHaveLength(1);
      expect(marks[0]?.style.mask || marks[0]?.style.webkitMask).toContain(`/agent-logos/${file}.svg`);
    }
  });

  it('saves another provider, and says that Madison keeps Claude while the agent cannot run it', async () => {
    show();
    fireEvent.click(await screen.findByRole('radio', { name: 'OpenAI' }));
    expect(
      await screen.findByText(/OpenAI does not run in this Madison now, so Madison keeps Claude\. The agent service log says why/),
    ).toBeTruthy();
    expect(screen.queryByText(/MADISON_PROVIDER=codex/)).toBeNull();
    expect(calls(API, 'PUT').map(([, init]) => JSON.parse(String(init!.body)))).toEqual([
      { provider: 'codex', model: null, endpointUrl: null },
    ]);
    // The key field is open at once, with the custom endpoint; the subscription is a small second choice.
    expect(await subscription()).toBe('false');
    expect(screen.getByLabelText('OpenAI API key', { selector: 'input' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Use a custom endpoint (optional)' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Log in with ChatGPT' })).toBeNull();
    // The subscription: the ChatGPT sign-in as a button (the command only under "Other ways").
    await openSubscription();
    expect(await screen.findByRole('button', { name: 'Log in with ChatGPT' })).toBeTruthy();
    const command = screen.getByText(
      'docker compose exec agent env CODEX_HOME=/data/service/.local/share/madison-agentd/codex codex login --device-auth',
    );
    expect(command.tagName).toBe('CODE');
    expect(command.closest('details')?.querySelector('summary')?.textContent).toBe('Other ways');
    expect(screen.getByLabelText('OpenAI API key', { selector: 'input' })).toBeTruthy();
    // Nothing is saved by the choice itself.
    expect(calls(API, 'PUT')).toHaveLength(1);
  });

  it('has the subscription open when Codex is logged in with ChatGPT and has no key, and says that a key wins over it', async () => {
    status = statusOf({ choice: { provider: 'codex', model: null, endpointUrl: null }, codexLogin: 'chatgpt' });
    show();
    expect(await screen.findByRole('button', { name: 'Log in again' })).toBeTruthy();
    expect(await subscription()).toBe('true');
    expect(screen.queryByText(/to use your subscription/)).toBeNull();
    // As on a Claude subscription: the key field opens only on request.
    expect(screen.queryByLabelText('OpenAI API key', { selector: 'input' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Use an OpenAI API key' }));
    expect(screen.getByLabelText('OpenAI API key', { selector: 'input' })).toBeTruthy();
    cleanup();
    status = statusOf({
      choice: { provider: 'codex', model: null, endpointUrl: null },
      codexLogin: 'chatgpt',
      agent: agentOf({ chosen: 'codex', keysInSettings: { openai: true, gemini: false, endpoint: false } }),
    });
    show();
    // A key in .env: Codex uses it, so the subscription is closed.
    expect(await subscription()).toBe('false');
    await openSubscription();
    expect(screen.getByText('The OpenAI settings in .env are used. Take them out to use your subscription.')).toBeTruthy();
    cleanup();
    status = statusOf({
      choice: { provider: 'codex', model: null, endpointUrl: null },
      codexLogin: 'chatgpt',
      keys: { openai: { source: 'stored', last4: 'wxyz', canStore: true }, gemini: none, endpoint: none },
    });
    show();
    await openSubscription();
    expect(screen.getByText('Your API key is used. Remove it to use your subscription.')).toBeTruthy();
  });

  it('keeps the key field, and what OpenAI says of the key, when the ChatGPT login works while a person types one', async () => {
    status = statusOf({ choice: { provider: 'codex', model: null, endpointUrl: null }, codexLogin: 'none' });
    show();
    const field = await screen.findByLabelText('OpenAI API key', { selector: 'input' });
    fireEvent.input(field, { target: { value: 'sk-half' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Use your ChatGPT subscription' }));
    fireEvent.click(await screen.findByText('Other ways'));
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText('Logged in with ChatGPT')).toBeTruthy();
    expect((screen.getByLabelText('OpenAI API key', { selector: 'input' }) as HTMLInputElement).value).toBe('sk-half');
  });

  it('shows the key first for an endpoint alone, says nothing of a key that cannot be opened, and names a key of codex login', async () => {
    const isKey = async () => expect(await subscription()).toBe('false');
    // An endpoint chosen in the page, with no key: Codex goes there, not to the ChatGPT sign-in.
    status = statusOf({ choice: { provider: 'codex', model: null, endpointUrl: 'https://gw.example.com/v1' }, codexLogin: 'chatgpt' });
    show();
    await isKey();
    expect(screen.getByLabelText('OpenAI API key', { selector: 'input' })).toBeTruthy();
    cleanup();
    // OPENAI_BASE_URL in .env: the same.
    status = statusOf({
      choice: { provider: 'codex', model: null, endpointUrl: null },
      codexLogin: 'chatgpt',
      agent: agentOf({ chosen: 'codex', keysInSettings: { openai: false, gemini: false, endpoint: true } }),
    });
    show();
    await isKey();
    cleanup();
    // A saved key that Madison cannot open is not used: the ChatGPT sign-in is, so it shows first, with no word of a key.
    status = statusOf({
      choice: { provider: 'codex', model: null, endpointUrl: null },
      codexLogin: 'chatgpt',
      keys: { openai: { source: 'unreadable', last4: null, canStore: true }, gemini: none, endpoint: none },
    } as Partial<Status>);
    show();
    expect(await subscription()).toBe('true');
    expect(screen.queryByText(/to use your subscription/)).toBeNull();
    cleanup();
    // A key of codex login, with none here: the key field, and no line about the other one.
    status = statusOf({ choice: { provider: 'codex', model: null, endpointUrl: null }, codexLogin: 'api_key' });
    show();
    await isKey();
    expect(screen.queryByText(/codex login/)).toBeNull();
    cleanup();
    // With a key in .env, that key runs.
    status = statusOf({
      choice: { provider: 'codex', model: null, endpointUrl: null },
      codexLogin: 'api_key',
      agent: agentOf({ chosen: 'codex', keysInSettings: { openai: true, gemini: false, endpoint: false } }),
    });
    show();
    await isKey();
    expect(screen.getByText('Set in .env')).toBeTruthy();
    expect(screen.queryByText(/codex login/)).toBeNull();
  });

  it('shows the subscription first when the ChatGPT login ran out, with its login again', async () => {
    status = statusOf({ choice: { provider: 'codex', model: null, endpointUrl: null }, codexLogin: 'refused' });
    show();
    expect(await subscription()).toBe('true');
    expect(screen.getByText('Your ChatGPT login has expired. Log in again.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Log in with ChatGPT' })).toBeTruthy();
  });

  it('a refused key of codex login: the key way, with a line that says the key was refused (ZERNIO-4989)', async () => {
    status = statusOf({
      choice: { provider: 'codex', model: null, endpointUrl: null },
      codexLogin: 'refused',
      codexLoginRefused: 'api_key',
    });
    show();
    expect(await subscription()).toBe('false');
    expect(screen.getByText(/OpenAI refused the API key of Codex.s own login \(codex login\)/)).toBeTruthy();
    expect(screen.queryByText(/login has expired/)).toBeNull();
  });

  it('names what is used in place of the subscription: the endpoint wins over a saved OpenAI key', async () => {
    const stored = { source: 'stored', last4: null, canStore: true };
    status = statusOf({
      choice: { provider: 'codex', model: null, endpointUrl: 'https://gw.example.com/v1' },
      keys: { openai: stored, gemini: none, endpoint: stored },
      codexLogin: 'none',
    });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Use your ChatGPT subscription' }));
    expect(screen.getByText('Your endpoint is used. Remove it to use your subscription.')).toBeTruthy();
  });

  it('has a check mark beside a saved key, and none beside one that is refused', async () => {
    const stored = { source: 'stored', last4: null, canStore: true };
    const choice = { provider: 'codex', model: null, endpointUrl: null };
    const mark = (name: string) => within(screen.getByRole('group', { name })).queryByRole('img', { name: 'Saved' });
    for (const [codexKeyRefused, marks] of [
      [false, true],
      [true, false],
    ]) {
      status = statusOf({ choice, keys: { openai: stored, gemini: none, endpoint: none }, codexLogin: 'none', codexKeyRefused });
      show();
      await screen.findByRole('group', { name: 'OpenAI API key' });
      expect(Boolean(mark('OpenAI API key'))).toBe(marks);
      cleanup();
      status = statusOf({
        choice: { ...choice, endpointUrl: 'https://gw.example.com/v1' },
        keys: { openai: none, gemini: none, endpoint: stored },
        codexLogin: 'none',
        codexKeyRefused,
      });
      show();
      await screen.findByRole('group', { name: 'Endpoint key' });
      expect(Boolean(mark('Endpoint key'))).toBe(marks);
      cleanup();
      // OPENAI_API_KEY of .env, which goes to the endpoint of .env.
      status = statusOf({
        choice,
        agent: agentOf({ chosen: 'codex', keysInSettings: { openai: true, gemini: false, endpoint: true } }),
        codexLogin: 'none',
        codexKeyRefused,
      });
      show();
      expect((await screen.findByText('Set in .env')).className.includes('success')).toBe(marks);
      cleanup();
    }
  });

  it('says when Codex refused the key in use: OpenAI, or the endpoint (ZERNIO-4989)', async () => {
    const stored = { source: 'stored', last4: 'wxyz', canStore: true };
    status = statusOf({
      choice: { provider: 'codex', model: null, endpointUrl: null },
      keys: { openai: stored, gemini: none, endpoint: none },
      codexLogin: 'none',
      codexKeyRefused: true,
    });
    show();
    expect(await screen.findByText('OpenAI refused the API key that Codex uses now. Replace it with a key that works.')).toBeTruthy();
    cleanup();
    status = statusOf({
      choice: { provider: 'codex', model: null, endpointUrl: 'https://gw.example.com/v1' },
      keys: { openai: none, gemini: none, endpoint: stored },
      codexLogin: 'none',
      codexKeyRefused: true,
    });
    show();
    expect(await screen.findByText(/^The endpoint refused the API key that Codex uses now/)).toBeTruthy();
    cleanup();
    // An endpoint with no key yet: its section asks for the key; no line says that a key was refused.
    status = statusOf({
      choice: { provider: 'codex', model: null, endpointUrl: 'https://gw.example.com/v1' },
      codexLogin: 'none',
      codexKeyRefused: true,
    });
    show();
    await subscription();
    expect(screen.queryByText(/refused the API key that Codex uses now/)).toBeNull();
    cleanup();
    // OPENAI_API_KEY of .env goes to OpenAI, past an endpoint chosen here (codex-keys.ts): OpenAI refused it, not the endpoint.
    status = statusOf({
      choice: { provider: 'codex', model: null, endpointUrl: 'https://gw.example.com/v1' },
      agent: agentOf({ chosen: 'codex', running: 'codex', keysInSettings: { openai: true, gemini: false, endpoint: false } }),
      codexLogin: 'none',
      codexKeyRefused: true,
    });
    show();
    expect(await screen.findByText(/^OpenAI refused the API key that Codex uses now/)).toBeTruthy();
    cleanup();
    // OPENAI_BASE_URL and OPENAI_API_KEY in .env, as the agent says: the endpoint refused it.
    status = statusOf({
      choice: { provider: 'codex', model: null, endpointUrl: null },
      agent: agentOf({ chosen: 'codex', running: 'codex', keysInSettings: { openai: true, gemini: false, endpoint: true } }),
      codexLogin: 'none',
      codexKeyRefused: true,
      codexEndpoint: true,
    });
    show();
    expect(await screen.findByText(/^The endpoint refused the API key that Codex uses now/)).toBeTruthy();
    cleanup();
    // Only what the agent says can tell this one: nothing of the page or of .env names an endpoint.
    status = statusOf({
      choice: { provider: 'codex', model: null, endpointUrl: null },
      keys: { openai: none, gemini: none, endpoint: stored },
      agent: agentOf({ chosen: 'codex', running: 'codex' }),
      codexLogin: 'none',
      codexKeyRefused: true,
      codexEndpoint: true,
    });
    show();
    expect(await screen.findByText(/^The endpoint refused the API key that Codex uses now/)).toBeTruthy();
    cleanup();
    // An endpoint of .env with no key: the page has no field for it, so the line says where its key goes.
    status = statusOf({
      choice: { provider: 'codex', model: null, endpointUrl: null },
      agent: agentOf({ chosen: 'codex', running: 'codex', keysInSettings: { openai: false, gemini: false, endpoint: true } }),
      codexLogin: 'none',
      codexKeyRefused: true,
    });
    show();
    expect(await screen.findByText(/^The endpoint of \.env \(OPENAI_BASE_URL\) has no key/)).toBeTruthy();
    expect(screen.queryByText(/refused the API key that Codex uses now/)).toBeNull();
    cleanup();
    // A key stored for the page's own address, while .env sends Codex to another one: the agent says it sends no key, so no line
    // says that a key was refused.
    status = statusOf({
      choice: { provider: 'codex', model: null, endpointUrl: 'https://gw.example.com/v1' },
      keys: { openai: none, gemini: none, endpoint: stored },
      agent: agentOf({ chosen: 'codex', running: 'codex', keysInSettings: { openai: false, gemini: false, endpoint: true } }),
      codexLogin: 'none',
      codexKeyRefused: true,
      codexEndpoint: true,
      codexSendsNoKey: true,
    });
    show();
    expect(await screen.findByText(/^The endpoint of \.env \(OPENAI_BASE_URL\) has no key/)).toBeTruthy();
    expect(screen.queryByText(/refused the API key that Codex uses now/)).toBeNull();
    cleanup();
    // No refusal: no line about the key of .env either.
    status = statusOf({
      choice: { provider: 'codex', model: null, endpointUrl: null },
      agent: agentOf({ chosen: 'codex', running: 'codex', keysInSettings: { openai: false, gemini: false, endpoint: true } }),
      codexLogin: 'none',
      codexEndpoint: true,
      codexSendsNoKey: true,
    });
    show();
    await subscription();
    expect(screen.queryByText(/has no key: set OPENAI_API_KEY/)).toBeNull();
  });

  it('the provider choices are radios with aria-checked only (ZERNIO-4989)', async () => {
    status = statusOf();
    show();
    const claude = await screen.findByRole('radio', { name: /Claude/ });
    expect(claude.getAttribute('aria-checked')).toBe('true');
    expect(claude.hasAttribute('aria-pressed')).toBe(false);
    expect(claude.className).toContain('ring-foreground');
  });

  it('has no subscription choice for Gemini: only its key', async () => {
    status = statusOf({ choice: { provider: 'gemini', model: null, endpointUrl: null } });
    show();
    expect(await screen.findByLabelText('Gemini API key', { selector: 'input' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /subscription/ })).toBeNull();
  });

  it('says nothing of a next update for a stored key: every runtime reads a typed key now', async () => {
    const stored = { source: 'stored', last4: 'wxyz', canStore: true };
    status = statusOf({
      choice: { provider: 'gemini', model: null, endpointUrl: null },
      keys: { openai: none, gemini: stored, endpoint: none },
    });
    show();
    expect(await screen.findByRole('img', { name: 'Saved' })).toBeTruthy();
    expect(screen.queryByText(/next update/)).toBeNull();
  });

  it('sends an OpenAI key once, in the body of one PUT, and shows a check mark only', async () => {
    status = statusOf({ choice: { provider: 'codex', model: null, endpointUrl: null } });
    const { container } = show();
    const field = (await screen.findByLabelText('OpenAI API key', { selector: 'input' })) as HTMLInputElement;
    expect(field.type).toBe('password');
    fireEvent.change(field, { target: { value: ` ${OPENAI_KEY} ` } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    // The Codex runtime reads a typed OpenAI key: the page says nothing of a next update.
    expect(await screen.findByText('Saved. The key works.')).toBeTruthy();
    expect(screen.queryByText(/next update/)).toBeNull();
    expect(calls(`${API}/keys/openai`, 'PUT').map(([, init]) => String(init!.body))).toEqual([JSON.stringify({ key: OPENAI_KEY })]);
    expect(screen.getByRole('img', { name: 'Saved' })).toBeTruthy();
    expect(container.textContent).not.toContain('wxyz');
    expect(container.innerHTML).not.toContain(OPENAI_KEY);
  });

  it('refuses a key of the wrong form in the page, and sends nothing', async () => {
    status = statusOf({ choice: { provider: 'codex', model: null, endpointUrl: null } });
    show();
    const field = await screen.findByLabelText('OpenAI API key', { selector: 'input' });
    fireEvent.change(field, { target: { value: 'not-a-key-of-openai-at-all-1234' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/This is not an OpenAI API key/)).toBeTruthy();
    expect(calls(`${API}/keys/openai`, 'PUT')).toHaveLength(0);
  });

  it('says when .env sets the key or the provider, and then offers no change', async () => {
    status = statusOf({
      choice: { provider: 'claude', model: null, endpointUrl: null },
      agent: agentOf({ chosen: 'gemini', chosenFrom: 'settings', keysInSettings: { openai: false, gemini: true, endpoint: false } }),
    });
    show();
    expect(await screen.findByText(/sets the provider\. Change it there\./)).toBeTruthy();
    expect((screen.getByRole('radio', { name: 'Gemini' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('radio', { name: 'Gemini' }).getAttribute('aria-checked')).toBe('true');
    expect(within(screen.getByRole('group', { name: 'Gemini API key' })).getByText('Set in .env')).toBeTruthy();
    expect(screen.queryByLabelText('Gemini API key', { selector: 'input' })).toBeNull();
  });

  it('shows no warning while Codex runs from .env (MADISON_PROVIDER=codex)', async () => {
    status = statusOf({ agent: agentOf({ chosen: 'codex', chosenFrom: 'settings', running: 'codex' }) });
    show();
    expect(await screen.findByLabelText('OpenAI API key', { selector: 'input' })).toBeTruthy();
    expect(screen.queryByText(/does not run in this Madison now/)).toBeNull();
    expect(screen.queryByText(/Madison keeps Claude/)).toBeNull();
  });

  it('turns OpenAI and Gemini off, with the reason of the agent, when the page cannot start them (no MCP proxy)', async () => {
    status = statusOf({
      agent: agentOf({
        canSwitch: false,
        switchNeeds: 'OpenAI and Gemini need AGENT_MCP_PROXY=on and AGENT_USER in .env (docs/user/agent-user.md).',
      }),
    });
    show();
    const claude = await screen.findByRole('radio', { name: /Claude/ });
    expect((claude as HTMLButtonElement).disabled).toBe(false);
    for (const name of ['OpenAI', 'Gemini']) {
      const radio = screen.getByRole('radio', { name }) as HTMLButtonElement;
      expect(radio.disabled).toBe(true);
      expect(radio.getAttribute('aria-describedby')).toBe('provider-switch-needs');
    }
    expect(screen.getByText('OpenAI and Gemini need AGENT_MCP_PROXY=on and AGENT_USER in .env (docs/user/agent-user.md).').id).toBe(
      'provider-switch-needs',
    );
    expect(screen.queryByText(/does not run in this Madison now/)).toBeNull();
  });

  it('says why an OpenAI choice of the page does not run on an install that cannot start it, and keeps Claude open', async () => {
    status = statusOf({
      choice: { provider: 'codex', model: null, endpointUrl: null },
      agent: agentOf({
        chosen: 'codex',
        chosenFrom: 'app',
        canSwitch: false,
        switchNeeds: 'OpenAI and Gemini need AGENT_MCP_PROXY=on and AGENT_USER in .env (docs/user/agent-user.md).',
      }),
    });
    show();
    expect(
      await screen.findByText(/OpenAI does not run in this Madison now, so Madison keeps Claude\. The line above says why/),
    ).toBeTruthy();
    expect(screen.getByText('OpenAI and Gemini need AGENT_MCP_PROXY=on and AGENT_USER in .env (docs/user/agent-user.md).')).toBeTruthy();
    expect((screen.getByRole('radio', { name: /Claude/ }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByRole('radio', { name: 'OpenAI' }).getAttribute('aria-checked')).toBe('true');
  });

  it('looks again after a switch, and shows that the agent put Claude back when the check failed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const all = { available: ['claude', 'codex', 'gemini'], canSwitch: true, switchNeeds: null };
      status = statusOf({ agent: agentOf(all) });
      show();
      // The save's answer: the agent names Gemini while it checks it.
      fetchMock.mockImplementationOnce(async (_url, init) => {
        status = {
          ...status,
          choice: JSON.parse(String(init!.body)),
          agent: agentOf({ ...all, chosen: 'gemini', chosenFrom: 'app', running: 'gemini' }),
        };
        return Response.json({ model: status });
      });
      fireEvent.click(await screen.findByRole('radio', { name: 'Gemini' }));
      // Only for a screen reader: the chosen button shows it.
      expect((await screen.findByText('Saved: Gemini.')).className).toBe('sr-only');
      expect(screen.queryByText(/does not run in this Madison now/)).toBeNull();
      // The check fails: Claude runs again. The panel learns it at its next look, with no reload.
      status = { ...status, agent: agentOf({ ...all, chosen: 'gemini', chosenFrom: 'app', running: 'claude' }) };
      const asked = fetchMock.mock.calls.filter(([to, init]) => String(to) === API && !init?.method).length;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await screen.findByText(/Gemini does not run in this Madison now, so Madison keeps Claude/)).toBeTruthy();
      expect(fetchMock.mock.calls.filter(([to, init]) => String(to) === API && !init?.method).length).toBeGreaterThan(asked);
      // A choice that can run but does not: the page goes on looking, more slowly, after the window (the agent tries again).
      await vi.advanceTimersByTimeAsync(330_000);
      const later = fetchMock.mock.calls.filter(([to, init]) => String(to) === API && !init?.method).length;
      await vi.advanceTimersByTimeAsync(15_000);
      expect(fetchMock.mock.calls.filter(([to, init]) => String(to) === API && !init?.method).length).toBeGreaterThan(later);
      // Back to Claude: nothing more to look for, so the page stops.
      status = { ...status, choice: { provider: 'claude', model: null, endpointUrl: null }, agent: agentOf(all) };
      await vi.advanceTimersByTimeAsync(15_000);
      await waitFor(() => expect(screen.queryByText(/does not run in this Madison now/)).toBeNull());
      await vi.advanceTimersByTimeAsync(15_000);
      const stopped = fetchMock.mock.calls.filter(([to, init]) => String(to) === API && !init?.method).length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(fetchMock.mock.calls.filter(([to, init]) => String(to) === API && !init?.method).length).toBe(stopped);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says that the chosen provider is starting while the agent checks it, with what runs until then', async () => {
    const all = { available: ['claude', 'codex', 'gemini'], canSwitch: true, switchNeeds: null };
    status = statusOf({
      choice: { provider: 'gemini', model: null, endpointUrl: null },
      agent: agentOf({ ...all, chosen: 'gemini', chosenFrom: 'app', running: 'codex', starting: 'gemini', startFailed: null }),
    });
    show();
    expect(await screen.findByText('Gemini is starting: Madison checks it first. Until then, OpenAI runs.')).toBeTruthy();
    expect(screen.queryByText(/does not run in this Madison now/)).toBeNull();
  });

  it('shows the line of the agent when the chosen provider failed its start check', async () => {
    const failed =
      'Gemini did not pass its start check, so Madison keeps Claude. Madison tries it again by itself; the service log says why.';
    const all = { available: ['claude', 'codex', 'gemini'], canSwitch: true, switchNeeds: null };
    status = statusOf({
      choice: { provider: 'gemini', model: null, endpointUrl: null },
      agent: agentOf({ ...all, chosen: 'gemini', chosenFrom: 'app', running: 'claude', starting: null, startFailed: failed }),
    });
    show();
    expect(await screen.findByText(failed)).toBeTruthy();
    expect(screen.queryByText(/does not run in this Madison now/)).toBeNull();
    expect(screen.queryByText(/is starting/)).toBeNull();
  });

  it('shows both lines while the agent tries a failed provider again, and no line of an earlier one that now runs', async () => {
    const failed =
      'Gemini did not pass its start check, so Madison keeps Claude. Madison tries it again by itself; the service log says why.';
    const all = { available: ['claude', 'codex', 'gemini'], canSwitch: true, switchNeeds: null };
    status = statusOf({
      choice: { provider: 'gemini', model: null, endpointUrl: null },
      agent: agentOf({ ...all, chosen: 'gemini', chosenFrom: 'app', running: 'claude', starting: 'gemini', startFailed: failed }),
    });
    show();
    expect(await screen.findByText('Gemini is starting: Madison checks it first. Until then, Claude runs.')).toBeTruthy();
    expect(screen.getByText(failed)).toBeTruthy();
    cleanup();
    status = statusOf({
      choice: { provider: 'codex', model: null, endpointUrl: null },
      agent: agentOf({ ...all, chosen: 'codex', chosenFrom: 'app', running: 'codex', starting: null, startFailed: failed }),
    });
    show();
    expect(await screen.findByRole('radio', { name: 'OpenAI' })).toBeTruthy();
    expect(screen.queryByText(failed)).toBeNull();
  });

  it('looks again only when there is something to wait for: not after a failed save, not with .env, not without the proxy', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const reads = () => fetchMock.mock.calls.filter(([to, init]) => String(to) === API && !init?.method).length;
    try {
      const all = { available: ['claude', 'codex', 'gemini'], canSwitch: true, switchNeeds: null, starting: null, startFailed: null };
      status = statusOf({ agent: agentOf(all) });
      show();
      fetchMock.mockImplementationOnce(async () => Response.json({ message: 'Not saved.' }, { status: 500 }));
      fireEvent.click(await screen.findByRole('radio', { name: 'Gemini' }));
      expect(await screen.findByText('Not saved.')).toBeTruthy();
      let before = reads();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(reads()).toBe(before);
      cleanup();
      // MADISON_PROVIDER chooses: nothing starts from the page.
      status = statusOf({
        choice: { provider: 'gemini', model: null, endpointUrl: null },
        agent: agentOf({ ...all, chosen: 'gemini', chosenFrom: 'settings', running: 'claude', canSwitch: false }),
      });
      show();
      await screen.findByRole('radio', { name: 'Gemini' });
      before = reads();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(reads()).toBe(before);
      cleanup();
      // No proxy: the page cannot start it.
      status = statusOf({
        choice: { provider: 'gemini', model: null, endpointUrl: null },
        agent: agentOf({ ...all, available: ['claude'], chosen: 'gemini', chosenFrom: 'app', canSwitch: false }),
      });
      show();
      await screen.findByRole('radio', { name: 'Gemini' });
      before = reads();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(reads()).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it('goes on looking slowly while a page choice runs on an agent without `starting`, and stops once the agent reports it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const reads = () => fetchMock.mock.calls.filter(([to, init]) => String(to) === API && !init?.method).length;
    const setupReads = () => fetchMock.mock.calls.filter(([to]) => String(to) === '/api/setup').length;
    try {
      const all = { available: ['claude', 'codex', 'gemini'], canSwitch: true, switchNeeds: null };
      // Today's agent names Gemini in `running` while it checks it, also on a retry: the page cannot tell, so it looks.
      status = statusOf({
        choice: { provider: 'gemini', model: null, endpointUrl: null },
        agent: agentOf({ ...all, chosen: 'gemini', chosenFrom: 'app', running: 'gemini' }),
      });
      show();
      await screen.findByRole('radio', { name: 'Gemini' });
      let before = reads();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(reads()).toBeGreaterThan(before);
      cleanup();
      // With the steps of the set-up page on screen: the slow look does not read their answer (it asks Zernio) while what runs
      // stays the same, and reads it once when what runs changes.
      showWithSteps();
      await screen.findByRole('radio', { name: 'Gemini' });
      await waitFor(() => expect(setupReads()).toBe(1));
      await vi.advanceTimersByTimeAsync(45_000);
      expect(setupReads()).toBe(1);
      status = { ...status, agent: agentOf({ ...all, chosen: 'gemini', chosenFrom: 'app', running: 'claude' }) };
      await vi.advanceTimersByTimeAsync(15_000);
      await waitFor(() => expect(setupReads()).toBe(2));
      await vi.advanceTimersByTimeAsync(30_000);
      expect(setupReads()).toBe(2);
      cleanup();
      // An agent that reports `starting`: null and Gemini runs, so it passed: nothing to wait for.
      status = statusOf({
        choice: { provider: 'gemini', model: null, endpointUrl: null },
        agent: agentOf({ ...all, chosen: 'gemini', chosenFrom: 'app', running: 'gemini', starting: null, startFailed: null }),
      });
      show();
      await screen.findByRole('radio', { name: 'Gemini' });
      before = reads();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(reads()).toBe(before);
      cleanup();
      // An agent from before `canSwitch` that can run only Claude: an old page choice never runs, so the page does not wait.
      status = statusOf({ choice: { provider: 'gemini', model: null, endpointUrl: null }, agent: agentOf() });
      show();
      await screen.findByRole('radio', { name: 'Gemini' });
      before = reads();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(reads()).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads the steps of the set-up page once after a save that changes what runs, and again when the agent comes back', async () => {
    const setupReads = () => fetchMock.mock.calls.filter(([to]) => String(to) === '/api/setup').length;
    const all = { available: ['claude', 'codex', 'gemini'], canSwitch: true, switchNeeds: null, starting: null, startFailed: null };
    status = statusOf({ agent: agentOf(all) });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SetupSteps />
        <ModelProviderPanel />
      </QueryClientProvider>,
    );
    await screen.findByRole('radio', { name: 'Gemini' });
    await waitFor(() => expect(setupReads()).toBe(1));
    fetchMock.mockImplementationOnce(async (_url, init) => {
      status = {
        ...status,
        choice: JSON.parse(String(init!.body)),
        agent: agentOf({ ...all, chosen: 'gemini', chosenFrom: 'app', running: 'gemini' }),
      };
      return Response.json({ model: status });
    });
    fireEvent.click(screen.getByRole('radio', { name: 'Gemini' }));
    // Only for a screen reader: the chosen button shows it.
    expect((await screen.findByText('Saved: Gemini.')).className).toBe('sr-only');
    await waitFor(() => expect(setupReads()).toBe(2));
    await new Promise((done) => setTimeout(done, 50));
    expect(setupReads()).toBe(2);
    // The agent stops answering, then comes back: each is a change of what runs.
    status = { ...status, agent: null };
    await client.invalidateQueries({ queryKey: MODEL_KEY });
    await waitFor(() => expect(setupReads()).toBe(3));
    status = { ...status, agent: agentOf({ ...all, chosen: 'gemini', chosenFrom: 'app', running: 'gemini' }) };
    await client.invalidateQueries({ queryKey: MODEL_KEY });
    await waitFor(() => expect(setupReads()).toBe(4));
  });

  it('claims nothing of what runs while the agent gives no answer', async () => {
    status = statusOf({ choice: { provider: 'codex', model: null, endpointUrl: null }, agent: null });
    show();
    expect(await screen.findByRole('radio', { name: 'OpenAI' })).toBeTruthy();
    expect(screen.queryByText(/does not run in this Madison now/)).toBeNull();
  });

  it('points to the log, not to a line above, when the agent cannot switch and gives no reason', async () => {
    status = statusOf({
      choice: { provider: 'gemini', model: null, endpointUrl: null },
      agent: agentOf({ canSwitch: false, switchNeeds: null }),
    });
    show();
    expect(
      await screen.findByText(/Gemini does not run in this Madison now, so Madison keeps Claude\. The agent service log says why/),
    ).toBeTruthy();
    expect(document.getElementById('provider-switch-needs')).toBeNull();
    expect(screen.getByRole('radio', { name: 'Gemini' }).getAttribute('aria-describedby')).toBeNull();
  });

  it('keeps every provider open when the page can start them, with no reason line', async () => {
    status = statusOf({ agent: agentOf({ available: ['claude', 'codex', 'gemini'], canSwitch: true, switchNeeds: null }) });
    show();
    await screen.findByRole('radio', { name: /Claude/ });
    for (const name of ['OpenAI', 'Gemini']) expect((screen.getByRole('radio', { name }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText(/AGENT_MCP_PROXY/)).toBeNull();
  });

  it('shows the .env line only, not the reason of the agent too, while MADISON_PROVIDER chooses', async () => {
    status = statusOf({
      agent: agentOf({
        chosen: 'gemini',
        chosenFrom: 'settings',
        running: 'gemini',
        canSwitch: false,
        switchNeeds: 'MADISON_PROVIDER in .env chooses the provider: remove it there to choose in this page.',
      }),
    });
    show();
    expect(await screen.findByText(/in Madison's \.env sets the provider/)).toBeTruthy();
    expect(screen.queryByText('MADISON_PROVIDER in .env chooses the provider: remove it there to choose in this page.')).toBeNull();
  });

  it('saves an endpoint typed on a Codex install of .env for Codex, while the page still holds Claude', async () => {
    status = statusOf({
      choice: { provider: 'claude', model: 'claude-opus-4-1', endpointUrl: null },
      agent: agentOf({ chosen: 'codex', chosenFrom: 'settings', running: 'codex' }),
    });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Use a custom endpoint (optional)' }));
    fireEvent.change(screen.getByLabelText('Endpoint address'), { target: { value: 'https://gw.example.com/v1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save address' }));
    expect(await screen.findByText('Saved: the endpoint address.')).toBeTruthy();
    expect(calls(API, 'PUT').map(([, init]) => JSON.parse(String(init!.body)))).toEqual([
      { provider: 'codex', model: null, endpointUrl: 'https://gw.example.com/v1' },
    ]);
  });

  it('checks the ChatGPT login again on request, under Other ways', async () => {
    status = statusOf({ choice: { provider: 'codex', model: null, endpointUrl: null }, codexLogin: 'none' });
    show();
    await openSubscription();
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText('Logged in with ChatGPT')).toBeTruthy();
    expect(calls(`${API}/codex-login`, 'POST')).toHaveLength(1);
  });

  it('says when the agent gives no login command, and which settings of .env win for OpenAI', async () => {
    status = statusOf({
      choice: { provider: 'codex', model: null, endpointUrl: null },
      codexSignIn: null,
      agent: agentOf({
        chosen: 'codex',
        modelFrom: 'settings',
        model: 'gpt-5.2',
        keysInSettings: { openai: false, gemini: false, endpoint: true },
      }),
    });
    show();
    expect((await screen.findByText('CODEX_MODEL')).tagName).toBe('SPAN');
    expect(screen.getByText('OPENAI_BASE_URL').tagName).toBe('SPAN');
    expect(screen.queryByText('DEFAULT_MODEL')).toBeNull();
    await openSubscription();
    expect(await screen.findByText(/The agent service gives no command now/)).toBeTruthy();
    expect(screen.queryByText(/device-auth/)).toBeNull();
  });

  it('says that OPENAI_API_KEY of .env without OPENAI_BASE_URL turns a typed address off, and saves nothing for an empty field', async () => {
    status = statusOf({
      choice: { provider: 'codex', model: null, endpointUrl: 'https://gw.example.com/v1' },
      agent: agentOf({ chosen: 'codex', keysInSettings: { openai: true, gemini: false, endpoint: false } }),
    });
    show();
    expect(await screen.findByText(/an address typed here is\s+not used/)).toBeTruthy();
    cleanup();
    status = statusOf({ choice: { provider: 'codex', model: null, endpointUrl: null } });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Use a custom endpoint (optional)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save address' }));
    expect(calls(API, 'PUT')).toHaveLength(0);
  });

  it('offers no endpoint key while OPENAI_BASE_URL of .env wins', async () => {
    const endpoint = { choice: { provider: 'codex' as const, model: null, endpointUrl: 'https://gw.example.com/v1' } };
    status = statusOf(endpoint);
    show();
    expect(await screen.findByLabelText('Endpoint key', { selector: 'input' })).toBeTruthy();
    cleanup();
    status = statusOf({
      ...endpoint,
      agent: agentOf({ chosen: 'codex', keysInSettings: { openai: false, gemini: false, endpoint: true } }),
    });
    show();
    expect(await screen.findByText('OPENAI_BASE_URL')).toBeTruthy();
    expect(screen.queryByLabelText('Endpoint key', { selector: 'input' })).toBeNull();
  });

  it('saves a model, and refuses one of a wrong form in the page', async () => {
    show();
    // On the first-run page the model waits behind a button.
    fireEvent.click(await screen.findByRole('button', { name: 'Choose a model' }));
    const field = await screen.findByLabelText('Model');
    fireEvent.change(field, { target: { value: 'claude sonnet; rm' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save model' }));
    expect(await screen.findByText(/A model id has only letters/)).toBeTruthy();
    expect(calls(API, 'PUT')).toHaveLength(0);
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'claude-sonnet-5-5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save model' }));
    await waitFor(() => expect(calls(API, 'PUT')).toHaveLength(1));
    expect(JSON.parse(String(calls(API, 'PUT')[0]![1]!.body))).toEqual({
      provider: 'claude',
      model: 'claude-sonnet-5-5',
      endpointUrl: null,
    });
  });
});
