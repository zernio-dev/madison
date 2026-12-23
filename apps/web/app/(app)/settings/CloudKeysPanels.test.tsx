// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { CloudKeysNotice } from './CloudKeysNotice';
import { CloudKeysPanels } from './CloudKeysPanels';
import { CLOUD_KEYS_KEY } from './cloud-keys-api';
import { SETUP_KEY } from '../setup/use-setup';

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));

const NONE = { state: 'none', last4: null };
const state = (
  overrides: Record<string, unknown> = {},
  canChange = true,
  model = { provider: 'claude', model: null as string | null },
) => ({
  keys: { zernio: { state: 'set', last4: 'ZRN1' }, anthropic: NONE, openai: NONE, gemini: NONE, ...overrides },
  model,
  canStore: true,
  canChange,
});
// In parts, so that the secret scan does not take a made-up key for a real one.
const KEY = ['sk', 'ant', 'api03', 'made-up-key-abcdefghijklmnopANT1'].join('-');

const calls: { method: string; url: string; body?: unknown }[] = [];
/** What the set-up and the members answer, for the notice: by default a set-up that is done and no members read. */
const others: { setup: unknown; people: unknown } = { setup: {}, people: {} };
function serve(first: ReturnType<typeof state>, after: ReturnType<typeof state> = first) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (method === 'PUT') return Response.json(url.endsWith('/model') ? after : { ...after, checked: true });
      if (method === 'DELETE') return Response.json(after);
      if (url === '/api/setup') return Response.json(others.setup);
      if (url === '/api/workspace/members') return Response.json(others.people);
      return Response.json(first);
    }),
  );
}
const show = (node: React.ReactNode) => render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>);

beforeEach(() => {
  calls.length = 0;
  others.setup = {};
  others.people = {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('CloudKeysPanels', () => {
  const links = () =>
    screen.queryAllByRole('link', { name: /^Get a key/ }).map((link) => [link.getAttribute('aria-label'), link.getAttribute('href')]);
  it('leads an owner to the page of each provider that makes a key, beside a field that waits for one', async () => {
    serve(state({ anthropic: { state: 'set', last4: 'ANT1' } }));
    show(<CloudKeysPanels />);
    const claude = within(await screen.findByRole('group', { name: 'Anthropic API key' }));
    const others = [
      ['Get a key from OpenAI', 'https://platform.openai.com/api-keys'],
      ['Get a key from Gemini', 'https://aistudio.google.com/apikey'],
    ];
    expect(links()).toEqual(others);
    await userEvent.click(claude.getByRole('button', { name: 'Change' }));
    expect(links()).toEqual([['Get a key from Anthropic', 'https://platform.claude.com/settings/keys'], ...others]);
    for (const link of screen.getAllByRole('link', { name: /^Get a key/ })) expect(link.getAttribute('target')).toBe('_blank');
  });
  it('shows a member no way to a key', async () => {
    serve(state({}, false));
    show(<CloudKeysPanels />);
    await screen.findByRole('group', { name: 'Anthropic API key' });
    expect(links()).toEqual([]);
  });

  it('lets an owner save a key: it is sent once, then the field is empty and the page shows a check mark only', async () => {
    serve(state(), state({ anthropic: { state: 'set', last4: 'ANT1' } }));
    show(<CloudKeysPanels />);
    const field = await screen.findByLabelText('Anthropic API key', { selector: 'input' });
    await userEvent.type(field, KEY);
    await userEvent.click(within(screen.getByRole('group', { name: 'Anthropic API key' })).getByRole('button', { name: 'Save key' }));
    expect(await screen.findByText('Saved. The key works.')).toBeTruthy();
    expect(calls.filter((call) => call.method === 'PUT')).toEqual([
      { method: 'PUT', url: '/api/settings/keys/anthropic', body: { key: KEY } },
    ]);
    const group = screen.getByRole('group', { name: 'Anthropic API key' });
    expect(within(group).getByRole('img', { name: 'Saved' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('ANT1');
    // No field of the page holds the key after the save.
    expect([...document.querySelectorAll('input')].map((input) => input.value)).not.toContain(KEY);
    expect(document.body.innerHTML).not.toContain(KEY);
  });

  it('marks the set-up as old after a save, so that the set-up and the Rules page see the new key', async () => {
    serve(state(), state({ anthropic: { state: 'set', last4: 'ANT1' } }));
    const client = new QueryClient();
    client.setQueryData(SETUP_KEY, { zernio: 'no_key', cloud: true });
    render(
      <QueryClientProvider client={client}>
        <CloudKeysPanels />
      </QueryClientProvider>,
    );
    await userEvent.type(await screen.findByLabelText('Anthropic API key', { selector: 'input' }), KEY);
    await userEvent.click(within(screen.getByRole('group', { name: 'Anthropic API key' })).getByRole('button', { name: 'Save key' }));
    expect(await screen.findByText('Saved. The key works.')).toBeTruthy();
    expect(client.getQueryState(SETUP_KEY)?.isInvalidated).toBe(true);
  });

  it('empties the field also when the key is refused, and shows why', async () => {
    serve(state());
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) =>
        init?.method === 'PUT'
          ? Response.json({ message: 'Anthropic does not accept this key.' }, { status: 400 })
          : Response.json(state()),
      ),
    );
    show(<CloudKeysPanels />);
    const field = (await screen.findByLabelText('Anthropic API key', { selector: 'input' })) as HTMLInputElement;
    await userEvent.type(field, KEY);
    await userEvent.click(within(screen.getByRole('group', { name: 'Anthropic API key' })).getByRole('button', { name: 'Save key' }));
    expect(await screen.findByText('Anthropic does not accept this key.')).toBeTruthy();
    expect(field.value).toBe('');
  });

  it('lets an owner change and remove a saved key, after a second press', async () => {
    serve(state(), state({ zernio: NONE }));
    show(<CloudKeysPanels />);
    const zernio = await screen.findByRole('group', { name: 'Zernio API key' });
    expect(within(zernio).getByRole('img', { name: 'Saved' })).toBeTruthy();
    await userEvent.click(within(zernio).getByRole('button', { name: 'Change' }));
    expect(within(zernio).getByLabelText('Zernio API key', { selector: 'input' })).toBeTruthy();
    await userEvent.click(within(zernio).getByRole('button', { name: 'Cancel' }));
    await userEvent.click(within(zernio).getByRole('button', { name: 'Remove' }));
    await userEvent.click(within(zernio).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'DELETE' && call.url === '/api/settings/keys/zernio')).toBe(true));
    expect(await within(zernio).findByText('Removed.')).toBeTruthy();
    expect(within(zernio).getByLabelText('Zernio API key', { selector: 'input' })).toBeTruthy();
  });

  it('shows a member the state only: no field, no button, and who can change it', async () => {
    serve(state({}, false));
    show(<CloudKeysPanels />);
    const zernio = await screen.findByRole('group', { name: 'Zernio API key' });
    expect(within(zernio).getByRole('img', { name: 'Saved' })).toBeTruthy();
    const openai = screen.getByRole('group', { name: 'OpenAI API key' });
    expect(openai.textContent).toContain('No key yet.');
    expect(within(openai).queryByRole('img', { name: 'Saved' })).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(document.querySelector('input')).toBeNull();
    expect(screen.queryByRole('button', { name: /key|change|remove/i })).toBeNull();
    expect(screen.getAllByText('Only an owner of the workspace can change these.').length).toBeGreaterThan(0);
  });

  it('asks for a saved key that does not open again', async () => {
    serve(state({ openai: { state: 'unreadable', last4: 'OPA1' } }));
    show(<CloudKeysPanels />);
    const openai = await screen.findByRole('group', { name: 'OpenAI API key' });
    expect(openai.textContent).toContain('cannot open the saved key');
    expect(within(openai).getByLabelText('OpenAI API key', { selector: 'input' })).toBeTruthy();
  });
});

describe('CloudModelChoice', () => {
  it("shows each provider's own mark before its name, hidden from screen readers", async () => {
    serve(state());
    show(<CloudKeysPanels />);
    for (const [name, file] of [
      ['Claude', 'claude'],
      ['OpenAI', 'openai'],
      ['Gemini', 'gemini'],
    ] as const) {
      const mark = (await screen.findByRole('radio', { name })).closest('label')!.querySelector<HTMLElement>('[aria-hidden="true"]');
      expect(mark?.style.mask || mark?.style.webkitMask).toContain(`/agent-logos/${file}.svg`);
    }
  });

  it('lets an owner choose the provider and a model id', async () => {
    serve(state(), state({}, true, { provider: 'codex', model: 'gpt-5.5' }));
    show(<CloudKeysPanels />);
    await userEvent.click(await screen.findByRole('radio', { name: 'OpenAI' }));
    await userEvent.type(screen.getByLabelText('Model id (optional)'), 'gpt-5.5');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    // Only for a screen reader: the choice stays, and Save has nothing left to save.
    expect((await screen.findByText('Saved: OpenAI.')).className).toBe('sr-only');
    expect(screen.queryByText(/Chats and jobs run on/)).toBeNull();
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    expect(calls.filter((call) => call.method === 'PUT')).toEqual([
      { method: 'PUT', url: '/api/settings/model', body: { provider: 'codex', model: 'gpt-5.5' } },
    ]);
  });

  it('keeps the saved model id when the owner picks another provider and comes back', async () => {
    serve(state({}, true, { provider: 'codex', model: 'gpt-5.5' }));
    show(<CloudKeysPanels />);
    const field = (await screen.findByLabelText('Model id (optional)')) as HTMLInputElement;
    expect(field.value).toBe('gpt-5.5');
    await userEvent.click(screen.getByRole('radio', { name: 'Gemini' }));
    expect(field.value).toBe('');
    await userEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
    expect(field.value).toBe('gpt-5.5');
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("follows another owner's choice after the owner went back to the saved one", async () => {
    serve(state({}, true, { provider: 'codex', model: 'gpt-5.5' }));
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <CloudKeysPanels />
      </QueryClientProvider>,
    );
    await userEvent.click(await screen.findByRole('radio', { name: 'Gemini' }));
    await userEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
    act(() => {
      client.setQueryData(CLOUD_KEYS_KEY, state({}, true, { provider: 'claude', model: null }));
    });
    await waitFor(() => expect((screen.getByRole('radio', { name: 'Claude' }) as HTMLInputElement).checked).toBe(true));
  });

  it('shows the saved choice again when another owner changed it (a refetch)', async () => {
    serve(state());
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <CloudKeysPanels />
      </QueryClientProvider>,
    );
    expect(((await screen.findByRole('radio', { name: 'Claude' })) as HTMLInputElement).checked).toBe(true);
    act(() => {
      client.setQueryData(CLOUD_KEYS_KEY, state({}, true, { provider: 'gemini', model: null }));
    });
    // React Query tells its readers on a timer.
    await waitFor(() => expect((screen.getByRole('radio', { name: 'Gemini' }) as HTMLInputElement).checked).toBe(true));
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('offers no login and no custom endpoint: three providers, each with its key', async () => {
    serve(state());
    show(<CloudKeysPanels />);
    expect((await screen.findAllByRole('radio')).map((radio) => radio.getAttribute('value'))).toEqual(['claude', 'codex', 'gemini']);
    expect(screen.queryByText(/endpoint/i)).toBeNull();
  });

  it('shows a member what runs, with nothing to change', async () => {
    serve(state({}, false, { provider: 'gemini', model: null }));
    show(<CloudKeysPanels />);
    expect(await screen.findByText('Chats and jobs run on Gemini (its default model), with your Gemini API key.')).toBeTruthy();
    expect(screen.queryByRole('radio')).toBeNull();
  });
});

describe('CloudKeysNotice', () => {
  it('sends an owner to the keys in Settings while a needed key is missing', async () => {
    serve(state());
    show(<CloudKeysNotice />);
    expect(await screen.findByText('Madison needs your Anthropic API key before it can chat and run jobs.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Add in Settings' }).getAttribute('href')).toBe('/settings#key-anthropic');
  });

  it('sends an owner to the set-up while it is not done: its steps take the keys', async () => {
    others.setup = { story: { current: 'connect', steps: [], brainRun: null } };
    serve(state({ zernio: NONE }));
    show(<CloudKeysNotice />);
    expect(await screen.findByRole('link', { name: 'Open the set-up' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open the set-up' }).getAttribute('href')).toBe('/setup');
    expect(screen.queryByRole('link', { name: 'Add in Settings' })).toBeNull();
  });

  it('tells a member who the owner is, who adds the keys', async () => {
    others.people = {
      you: 'member',
      me: 'u2',
      members: [
        { userId: 'u1', name: 'Nina Example', email: 'nina@example.org', role: 'owner' },
        { userId: 'u2', name: 'Omar Example', email: 'omar@example.org', role: 'member' },
      ],
      invites: [],
    };
    serve(state({ zernio: NONE }, false));
    show(<CloudKeysNotice />);
    expect(await screen.findByText(/Nina Example \(nina@example\.org\), the owner of the workspace, adds them in Settings\./)).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('names both keys when both are missing, and tells a member that an owner adds them', async () => {
    serve(state({ zernio: NONE }, false));
    show(<CloudKeysNotice />);
    expect(await screen.findByText(/your Zernio and Anthropic API keys .* An owner of the workspace adds them in Settings/)).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it("asks for the chosen provider's key only, and goes to its field", async () => {
    serve(state({ openai: { state: 'set', last4: 'OPA1' } }, true, { provider: 'gemini', model: null }));
    show(<CloudKeysNotice />);
    expect(await screen.findByText('Madison needs your Gemini API key before it can chat and run jobs on Gemini.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Add in Settings' }).getAttribute('href')).toBe('/settings#key-gemini');
  });

  it('asks for no Anthropic key when the workspace runs on OpenAI with its key', async () => {
    serve(state({ openai: { state: 'set', last4: 'OPA1' } }, true, { provider: 'codex', model: null }));
    const { container } = show(<CloudKeysNotice />);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(container.textContent).toBe('');
  });

  it('shows nothing once Zernio and Anthropic keys are set', async () => {
    serve(state({ anthropic: { state: 'set', last4: 'ANT1' } }));
    const { container } = show(<CloudKeysNotice />);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(container.textContent).toBe('');
  });
});
