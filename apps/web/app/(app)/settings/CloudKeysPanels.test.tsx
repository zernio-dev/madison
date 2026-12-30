// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { CloudKeysNotice } from './CloudKeysNotice';
import { CloudConnectionsPanel } from './CloudConnectionsPanel';
import { CloudKeysPanels } from './CloudKeysPanels';
import { CLOUD_KEYS_KEY } from './cloud-keys-api';
import { SETUP_KEY } from '../setup/use-setup';

/** A notice is one paragraph: its headline, then the rest. */
const notice = (text: RegExp) => (_: string, node: Element | null) => node?.tagName === 'P' && text.test(node.textContent ?? '');

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));

const NONE = { state: 'none', last4: null };
const UNREADABLE = { state: 'unreadable', last4: null };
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
const others: { setup: unknown; people: unknown; rulesOn: unknown } = { setup: {}, people: {}, rulesOn: null };
function serve(first: ReturnType<typeof state>, after: ReturnType<typeof state> = first) {
  // As the server does: it answers with what was saved last.
  let now = first;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (method !== 'GET') now = after;
      if (method === 'PUT') return Response.json(url.endsWith('/model') ? after : { ...after, checked: true });
      if (method === 'DELETE') return Response.json(after);
      if (url === '/api/setup') return Response.json(others.setup);
      if (url === '/api/workspace/members') return Response.json(others.people);
      if (url === '/api/rules/stop-automatic') return new Promise<Response>(() => {});
      if (url === '/api/settings/zernio-login') return Response.json(others.rulesOn);
      return Response.json(now);
    }),
  );
}
const show = (node: React.ReactNode) => render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>);

beforeEach(() => {
  calls.length = 0;
  others.setup = {};
  others.people = {};
  others.rulesOn = { on: 0, automatic: 0, complete: true };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const row = async (name: string) => within(await screen.findByRole('group', { name }));
const field = (name: string) => screen.queryByLabelText(name, { selector: 'input' });
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));
/** A red or an orange that shows: not the class of a field that is marked wrong, which is off here. */
const RED_OR_ORANGE = /(?<!aria-invalid:)\b(text|bg|border)-(danger|warning)/;
const SET = (last4: string) => ({ state: 'set', last4 });

describe('the keys in Settings', () => {
  it('shows each key as a row: which one is in use, which are only saved, and one action', async () => {
    serve(state({ anthropic: SET('ANT1'), openai: SET('OPA1') }));
    show(<CloudKeysPanels />);
    const claude = await row('Anthropic API key');
    expect(claude.getByText('In use')).toBeTruthy();
    expect(claude.getAllByRole('button').map((button) => button.textContent)).toEqual(['Change', 'Remove']);
    expect((await row('OpenAI API key')).getByText('Key saved')).toBeTruthy();
    const gemini = await row('Gemini API key');
    // Nothing runs on it, so it is no problem: only a key that the model needs has the mark of one.
    expect(gemini.getByText('No key').querySelector('svg')).toBeNull();
    expect(gemini.getAllByRole('button').map((button) => button.textContent)).toEqual(['Add key']);
    // No open field, no part of a key, and no word that a key works.
    expect(document.querySelector('input')).toBeNull();
    expect(document.body.textContent).not.toMatch(/ANT1|OPA1|works|connected/i);
  });

  it('says that the last call was refused, or that no credit is left, with "Change" beside it, and takes it away with a new key', async () => {
    const refused = { ...SET('ANT1'), lastCall: 'refused' };
    const others = { openai: { ...SET('OPA1'), lastCall: 'credit' }, gemini: SET('GEM1') };
    serve(state({ anthropic: refused, ...others }), state({ anthropic: SET('ANT2'), ...others }));
    const { container } = show(<CloudKeysPanels />);
    const claude = await row('Anthropic API key');
    expect(claude.getByText('Last call refused')).toBeTruthy();
    expect(claude.queryByText('In use')).toBeNull();
    expect(claude.getAllByRole('button').map((button) => button.textContent)).toEqual(['Change', 'Remove']);
    expect((await row('OpenAI API key')).getByText('No credit left')).toBeTruthy();
    expect((await row('Gemini API key')).getByText('Key saved')).toBeTruthy();
    // Nothing more is said, and nothing is red or orange.
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(0);
    expect(container.innerHTML).not.toMatch(RED_OR_ORANGE);
    await press('Change: Anthropic API key');
    await userEvent.type(field('Anthropic API key')!, KEY);
    await userEvent.click(claude.getByRole('button', { name: /^Save/ }));
    expect(await claude.findByText('In use')).toBeTruthy();
    expect(claude.queryByText('Last call refused')).toBeNull();
  });

  it('says the same in Connections: the sign with the way to the key, for an owner', async () => {
    others.setup = { zernio: 'connected', zernioKey: { source: 'stored', last4: null, canStore: true }, agentHasKey: true, ads: [] };
    serve(state({ anthropic: { ...SET('ANT1'), lastCall: 'refused' } }));
    show(
      <>
        <CloudConnectionsPanel />
        <CloudKeysPanels />
      </>,
    );
    expect((await row('Anthropic API key')).getByText('Last call refused')).toBeTruthy();
    const top = await row('Claude');
    expect(top.getByText('Last call refused')).toBeTruthy();
    expect(top.queryByText('Key saved')).toBeNull();
    expect(top.getByRole('link', { name: 'Change key' }).getAttribute('href')).toBe('/settings#key-anthropic');
  });

  it('has one open field at most, with the focus in it and the way to a key beside it', async () => {
    serve(state());
    show(<CloudKeysPanels />);
    await row('OpenAI API key');
    expect(screen.queryByRole('link', { name: /^Get a key/ })).toBeNull();
    await press('Add key: OpenAI API key');
    expect(document.activeElement).toBe(field('OpenAI API key'));
    const link = screen.getByRole('link', { name: 'Get a key from OpenAI' });
    expect([link.getAttribute('href'), link.getAttribute('target')]).toEqual(['https://platform.openai.com/api-keys', '_blank']);
    await press('Add key: Gemini API key');
    expect(field('OpenAI API key')).toBeNull();
    expect(document.activeElement).toBe(field('Gemini API key'));
    await press('Cancel');
    expect(document.querySelector('input')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add key: Gemini API key' }));
  });

  it('opens the field that a link names: of the address, and of a link on the page, also pressed twice', async () => {
    serve(state());
    window.history.replaceState(null, '', '/settings#key-openai');
    show(
      <>
        <a href="/settings#key-gemini" onClick={(event) => event.preventDefault()}>
          the notice
        </a>
        <CloudKeysPanels />
      </>,
    );
    expect(await screen.findByLabelText('OpenAI API key', { selector: 'input' })).toBeTruthy();
    for (let times = 0; times < 2; times++) {
      await userEvent.click(screen.getByRole('link', { name: 'the notice' }));
      expect(field('Gemini API key')).toBeTruthy();
      await press('Cancel');
      expect(field('Gemini API key')).toBeNull();
    }
    window.history.replaceState(null, '', '/');
  });

  it('opens no field for a member, whatever the address says', async () => {
    serve(state({}, false));
    window.history.replaceState(null, '', '/settings#key-openai');
    show(<CloudKeysPanels />);
    await row('OpenAI API key');
    expect(document.querySelector('input')).toBeNull();
    window.history.replaceState(null, '', '/');
  });

  it('lets an owner save a key: it is sent once, then the field is gone and the row says what the check said', async () => {
    serve(state(), state({ anthropic: SET('ANT1') }));
    show(<CloudKeysPanels />);
    await row('Anthropic API key');
    await press('Add key: Anthropic API key');
    await userEvent.type(field('Anthropic API key')!, KEY);
    await press('Save key');
    expect(await screen.findByText('Saved. The key works.')).toBeTruthy();
    expect(calls.filter((call) => call.method === 'PUT')).toEqual([
      { method: 'PUT', url: '/api/settings/keys/anthropic', body: { key: KEY } },
    ]);
    expect((await row('Anthropic API key')).getByText('In use')).toBeTruthy();
    expect(document.querySelector('input')).toBeNull();
    expect(document.body.textContent).not.toContain('ANT1');
    expect(document.body.innerHTML).not.toContain(KEY);
  });

  it('marks the set-up as old after a save, so that the set-up and the Rules page see the new key', async () => {
    serve(state(), state({ anthropic: SET('ANT1') }));
    const client = new QueryClient();
    client.setQueryData(SETUP_KEY, { zernio: 'no_key', cloud: true });
    const old = vi.spyOn(client, 'invalidateQueries');
    render(
      <QueryClientProvider client={client}>
        <CloudKeysPanels />
      </QueryClientProvider>,
    );
    await row('Anthropic API key');
    await press('Add key: Anthropic API key');
    await userEvent.type(field('Anthropic API key')!, KEY);
    await press('Save key');
    expect(await screen.findByText('Saved. The key works.')).toBeTruthy();
    expect(old).toHaveBeenCalledWith({ queryKey: SETUP_KEY });
  });

  it.each([
    [
      'refused',
      () => Response.json({ message: 'Anthropic does not accept this key.' }, { status: 400 }),
      /^Anthropic does not accept this key\.$/,
    ],
    [
      'saved with no answer to the check',
      () => Response.json({ ...state({ anthropic: SET('ANT1') }), checked: false }),
      /Madison could not check this key/,
    ],
  ])('says it when a key is %s, and never keeps what was typed', async (_name, answer, text) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => (init?.method === 'PUT' ? answer() : Response.json(state()))),
    );
    show(<CloudKeysPanels />);
    await row('Anthropic API key');
    await press('Add key: Anthropic API key');
    await userEvent.type(field('Anthropic API key')!, KEY);
    await press('Save key');
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.queryByText(/The key works/)).toBeNull();
    expect((field('Anthropic API key') as HTMLInputElement | null)?.value ?? '').toBe('');
    expect(document.body.innerHTML).not.toMatch(RED_OR_ORANGE);
  });

  it('lets an owner change and remove a saved key, after a second press', async () => {
    serve(state(), state({ zernio: NONE }));
    show(<CloudKeysPanels />);
    const zernio = await row('Zernio API key');
    await press('Change: Zernio API key');
    expect(field('Zernio API key')).toBeTruthy();
    await press('Cancel');
    await press('Remove: Zernio API key');
    expect(zernio.getByText('Automatic post boosts in Zernio stay on.')).toBeTruthy();
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    await press('Remove');
    await waitFor(() => expect(calls.some((call) => call.method === 'DELETE' && call.url === '/api/settings/keys/zernio')).toBe(true));
    expect(await zernio.findByText('Removed.')).toBeTruthy();
    expect(zernio.getByText('No key')).toBeTruthy();
    cleanup();
    serve(state({ anthropic: SET('ANT1') }));
    show(<CloudKeysPanels />);
    await row('Anthropic API key');
    await press('Remove: Anthropic API key');
    expect(screen.queryByText(/go on in Zernio|stay on/)).toBeNull();
  });

  it('says which rules stay on before the key goes, when Madison has no other way to Zernio', async () => {
    others.rulesOn = { on: 3, automatic: 2, complete: true };
    serve(state());
    show(<CloudKeysPanels />);
    const zernio = await row('Zernio API key');
    await press('Remove: Zernio API key');
    expect(await zernio.findByText('3 alerts and rules stay on in Zernio. 2 of them change your ads by themselves.')).toBeTruthy();
    const remove = () => zernio.getByRole<HTMLButtonElement>('button', { name: 'Remove' });
    expect(remove().disabled).toBe(false);
    expect(document.body.innerHTML).not.toMatch(RED_OR_ORANGE);
    // The answer of the stop never comes here: the key stays until it does.
    await press('Stop all automatic rules');
    await waitFor(() => expect(remove().disabled).toBe(true));
  });

  it('shows a member the states only: no field, no button, and who can change it', async () => {
    serve(state({ openai: { state: 'unreadable', last4: 'OPA1' } }, false));
    show(<CloudKeysPanels />);
    expect((await row('Anthropic API key')).getByText('No key')).toBeTruthy();
    const openai = await row('OpenAI API key');
    expect(openai.getByText('Key not readable')).toBeTruthy();
    expect(openai.queryByText(/Paste it again/)).toBeNull();
    expect(document.querySelector('input')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getAllByText('Only the owner of the workspace can change these.').length).toBeGreaterThan(0);
  });

  it('asks for a saved key that does not open again', async () => {
    serve(state({ openai: { state: 'unreadable', last4: 'OPA1' } }));
    show(<CloudKeysPanels />);
    const openai = await row('OpenAI API key');
    expect(openai.getByText('Key not readable')).toBeTruthy();
    expect(openai.getByText(/cannot open the saved key/)).toBeTruthy();
    expect(openai.getAllByRole('button').map((button) => button.textContent)).toEqual(['Add key', 'Remove']);
  });

  it('says it once when Madison cannot save keys, and opens no field; a key can still be removed', async () => {
    serve({ ...state({ anthropic: SET('ANT1') }), canStore: false });
    show(<CloudKeysPanels />);
    expect(await screen.findAllByText('Madison cannot save keys right now. Try again in a few minutes.')).toHaveLength(1);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Change: Anthropic API key' }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Remove: Anthropic API key' }).disabled).toBe(false);
  });

  it('says it when the keys cannot be read, and reads them again', async () => {
    let fails = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => (fails ? Response.json({ error: 'no' }, { status: 500 }) : Response.json(state()))),
    );
    show(<CloudKeysPanels />);
    expect(await screen.findAllByRole('alert')).toHaveLength(2);
    fails = false;
    await userEvent.click(screen.getAllByRole('button', { name: 'Try again' })[0]!);
    expect(await row('Anthropic API key')).toBeTruthy();
  });

  it('shows the Zernio key under a login only when it is stored, or when the owner asks for it', async () => {
    const login = { state: 'none', workspaceName: null, mayWrite: false, connectedBy: null };
    serve({ ...state({ zernio: NONE }), zernioLogin: login } as never);
    show(<CloudKeysPanels />);
    await row('Zernio connection');
    expect(screen.queryByRole('group', { name: 'Zernio API key' })).toBeNull();
    await press('Use an API key instead');
    expect(document.activeElement).toBe(field('Zernio API key'));
    cleanup();
    serve({ ...state(), zernioLogin: login } as never);
    show(<CloudKeysPanels />);
    expect((await row('Zernio API key')).getByText('In use')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Use an API key instead' })).toBeNull();
    cleanup();
    serve({ ...state(), zernioLogin: { ...login, state: 'connected', workspaceName: 'Acme', mayWrite: true } } as never);
    show(<CloudKeysPanels />);
    expect((await row('Zernio API key')).getByText('Not used')).toBeTruthy();
  });
});

describe('the model in use', () => {
  const change = async () => {
    await row('Model in use');
    await press('Change the model');
  };

  it('shows the provider and the model id to every member, and leaves the state of the key to its row', async () => {
    serve(state({}, false, { provider: 'gemini', model: null }));
    show(<CloudKeysPanels />);
    const model = await row('Model in use');
    expect(model.getByText('Gemini')).toBeTruthy();
    expect(model.getByText('Default model')).toBeTruthy();
    expect(model.queryByText('No key')).toBeNull();
    expect((await row('Gemini API key')).getByText('No key')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    cleanup();
    serve(state({ openai: SET('OPA1') }, true, { provider: 'codex', model: 'gpt-5.5' }));
    show(<CloudKeysPanels />);
    expect((await row('Model in use')).getByText('gpt-5.5')).toBeTruthy();
    expect((await row('Model in use')).queryByText('Key saved')).toBeNull();
    expect((await row('OpenAI API key')).getByText('In use')).toBeTruthy();
    expect(screen.queryByRole('radio')).toBeNull();
  });

  it('has its missing key as a problem in the row of the key, and only a change in its own', async () => {
    serve(state());
    show(<CloudKeysPanels />);
    const model = await row('Model in use');
    const key = await row('Anthropic API key');
    // A problem stands out by its word, its mark and its weight, with no red and no orange.
    const pill = key.getByText('No key');
    expect(pill.querySelector('svg')).toBeTruthy();
    expect(pill.className).toContain('font-semibold');
    expect(document.body.innerHTML).not.toMatch(RED_OR_ORANGE);
    expect(document.body.innerHTML).not.toMatch(/(text|bg)-success/);
    expect(model.getAllByRole('button').map((button) => button.textContent)).toEqual(['Change']);
    await userEvent.click(key.getByRole('button', { name: /^Add key/ }));
    expect(document.activeElement).toBe(field('Anthropic API key'));
  });

  it("shows each provider's own mark before its name, hidden from screen readers", async () => {
    serve(state());
    show(<CloudKeysPanels />);
    await change();
    for (const [name, file] of [
      ['Claude', 'claude'],
      ['OpenAI', 'openai'],
      ['Gemini', 'gemini'],
    ] as const) {
      const mark = screen.getByRole('radio', { name }).closest('label')!.querySelector<HTMLElement>('[aria-hidden="true"]');
      expect(mark?.style.mask || mark?.style.webkitMask).toContain(`/agent-logos/${file}.svg`);
    }
    // No login and no custom endpoint: three providers, each with its key.
    expect(screen.getAllByRole('radio').map((radio) => radio.getAttribute('value'))).toEqual(['claude', 'codex', 'gemini']);
    expect(screen.queryByText(/endpoint/i)).toBeNull();
  });

  it('lets an owner choose the provider and a model id, and then opens the key that it needs', async () => {
    serve(state({ anthropic: SET('ANT1') }), state({ anthropic: SET('ANT1') }, true, { provider: 'codex', model: 'gpt-5.5' }));
    show(<CloudKeysPanels />);
    await change();
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'Claude' }));
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
    await userEvent.type(screen.getByLabelText('Model id (optional)'), 'gpt-5.5');
    await press('Save');
    // Only for a screen reader: the row shows the choice.
    expect((await screen.findByText('Saved: OpenAI.')).className).toBe('sr-only');
    expect(calls.filter((call) => call.method === 'PUT')).toEqual([
      { method: 'PUT', url: '/api/settings/model', body: { provider: 'codex', model: 'gpt-5.5' } },
    ]);
    expect(screen.queryByRole('radio')).toBeNull();
    expect(document.activeElement).toBe(field('OpenAI API key'));
  });

  it('opens no key field when the chosen provider has its key', async () => {
    const both = { anthropic: SET('ANT1'), openai: SET('OPA1') };
    serve(state(both), state(both, true, { provider: 'codex', model: null }));
    show(<CloudKeysPanels />);
    await change();
    await userEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
    await press('Save');
    await screen.findByText('Saved: OpenAI.');
    expect(document.querySelector('input')).toBeNull();
    expect((await row('OpenAI API key')).getByText('In use')).toBeTruthy();
    expect((await row('Anthropic API key')).getByText('Key saved')).toBeTruthy();
  });

  it('keeps the saved model id when the owner picks another provider and comes back, and forgets a choice that was not saved', async () => {
    serve(state({}, true, { provider: 'codex', model: 'gpt-5.5' }));
    show(<CloudKeysPanels />);
    await change();
    const id = screen.getByLabelText<HTMLInputElement>('Model id (optional)');
    expect(id.value).toBe('gpt-5.5');
    await userEvent.click(screen.getByRole('radio', { name: 'Gemini' }));
    expect(id.value).toBe('');
    await userEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
    expect(id.value).toBe('gpt-5.5');
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole('radio', { name: 'Gemini' }));
    await press('Cancel');
    await change();
    expect((screen.getByRole('radio', { name: 'OpenAI' }) as HTMLInputElement).checked).toBe(true);
  });

  it.each([
    ['with no edit', false],
    ['after the owner went back to the saved one', true],
  ])("follows another owner's choice (a refetch), %s", async (_name, edits) => {
    serve(state());
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <CloudKeysPanels />
      </QueryClientProvider>,
    );
    await change();
    if (edits) {
      await userEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
      await userEvent.click(screen.getByRole('radio', { name: 'Claude' }));
    }
    act(() => {
      client.setQueryData(CLOUD_KEYS_KEY, state({}, true, { provider: 'gemini', model: null }));
    });
    // React Query tells its readers on a timer.
    await waitFor(() => expect((screen.getByRole('radio', { name: 'Gemini' }) as HTMLInputElement).checked).toBe(true));
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('CloudKeysNotice', () => {
  it('says nothing of a model that nobody added yet: Monitoring says it in its own bar', async () => {
    serve(state());
    const { container } = show(<CloudKeysNotice />);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(container.textContent).toBe('');
  });

  it('sends an owner to the keys in Settings when the stored key of the model does not open', async () => {
    serve(state({ anthropic: UNREADABLE }));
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
    serve(state({ zernio: NONE, anthropic: UNREADABLE }, false));
    show(<CloudKeysNotice />);
    expect(await screen.findByText(/Ask Nina Example \(nina@example\.org\), the owner of the workspace, to add them\./)).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('names both keys when none of the two works, and tells a member that an owner adds them', async () => {
    serve(state({ zernio: NONE, anthropic: UNREADABLE }, false));
    show(<CloudKeysNotice />);
    expect(
      await screen.findByText(notice(/your Zernio and Anthropic API keys .* Ask the owner of the workspace to add them/)),
    ).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it("asks for the chosen provider's key only, and goes to its field", async () => {
    serve(state({ openai: { state: 'set', last4: 'OPA1' }, gemini: UNREADABLE }, true, { provider: 'gemini', model: null }));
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

  it('keeps the field of another key open, with what is typed, when a save ends', async () => {
    const before = state({ anthropic: NONE });
    let end = (_: Response) => {};
    serve(before);
    const answer = fetch;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
      init?.method === 'PUT' ? new Promise<Response>((resolve) => (end = resolve)) : answer(url, init),
    );
    show(<CloudKeysPanels />);
    await userEvent.click((await row('Anthropic API key')).getByRole('button', { name: /^Add key/ }));
    await userEvent.type(document.querySelector('#workspace-key-anthropic')!, 'a-made-up-key');
    await userEvent.click(screen.getByRole('button', { name: 'Save key' }));
    await userEvent.click((await row('OpenAI API key')).getByRole('button', { name: /^(Add key|Change)/ }));
    const other = document.querySelector<HTMLInputElement>('#workspace-key-openai')!;
    await userEvent.type(other, 'another-made-up-key');
    end(Response.json({ ...state({ anthropic: SET('ANT1') }), checked: true }));
    expect(await (await row('Anthropic API key')).findByText('In use')).toBeTruthy();
    expect(document.querySelector<HTMLInputElement>('#workspace-key-openai')?.value).toBe('another-made-up-key');
  });

  it('does not say what Zernio answered about the key of before', async () => {
    const saved = { ...state({ zernio: SET('wxyz') }), zernioLogin: undefined };
    others.setup = { zernio: 'wrong_key', zernioKey: { source: 'stored', last4: null, canStore: true }, agentHasKey: true };
    serve(saved as never);
    show(<CloudKeysPanels />);
    const key = await row('Zernio API key');
    expect(await key.findByText('Key refused')).toBeTruthy();
    // The next read of the set-up does not answer.
    const answer = fetch;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => (url === '/api/setup' ? new Promise(() => {}) : answer(url, init)));
    await userEvent.click(key.getByRole('button', { name: /^Change/ }));
    await userEvent.type(document.querySelector('#workspace-key-zernio')!, 'a-made-up-key');
    await userEvent.click(key.getByRole('button', { name: 'Save key' }));
    expect(await key.findByText('Key saved')).toBeTruthy();
    expect(key.queryByText('Key refused')).toBeNull();
  });

  const LOGIN = { state: 'connected', workspaceName: 'Acme', mayWrite: true, connectedBy: null };
  const KEY_STATUS = { source: 'login', last4: null, canStore: true };

  it('goes on saying what Zernio answered after the save of a model key', async () => {
    others.setup = { zernio: 'wrong_key', zernioKey: KEY_STATUS, agentHasKey: true };
    serve({ ...state({ zernio: NONE }), zernioLogin: LOGIN } as never);
    show(<CloudKeysPanels />);
    const zernio = await row('Zernio connection');
    expect(await zernio.findByText('Not working')).toBeTruthy();
    const answer = fetch;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => (url === '/api/setup' ? new Promise(() => {}) : answer(url, init)));
    const key = await row('Anthropic API key');
    await userEvent.click(key.getByRole('button', { name: /^Add key/ }));
    await userEvent.type(document.querySelector('#workspace-key-anthropic')!, 'a-made-up-key');
    await userEvent.click(key.getByRole('button', { name: 'Save key' }));
    await waitFor(() => expect(document.querySelector('#workspace-key-anthropic')).toBeNull());
    expect(zernio.getByText('Not working')).toBeTruthy();
  });

  it('reads the login again when Zernio answers something else, such as after another owner connected', async () => {
    others.setup = { zernio: 'no_key', zernioKey: KEY_STATUS, agentHasKey: true };
    const client = new QueryClient();
    serve({ ...state({ zernio: NONE }), zernioLogin: { ...LOGIN, state: 'reconnect' } } as never);
    render(
      <QueryClientProvider client={client}>
        <CloudKeysPanels />
      </QueryClientProvider>,
    );
    const zernio = await row('Zernio connection');
    expect(await zernio.findByText('Connection ended')).toBeTruthy();
    others.setup = { zernio: 'connected', zernioKey: KEY_STATUS, agentHasKey: true };
    serve({ ...state({ zernio: NONE }), zernioLogin: LOGIN } as never);
    await act(() => client.invalidateQueries({ queryKey: SETUP_KEY }));
    expect(await zernio.findByText('Connected')).toBeTruthy();
  });

  it('opens no field over one that is open when the chosen provider has no key', async () => {
    const chosen = state({}, true, { provider: 'codex', model: null });
    serve(state(), chosen);
    show(<CloudKeysPanels />);
    await userEvent.click((await row('Anthropic API key')).getByRole('button', { name: /^Add key/ }));
    await userEvent.type(document.querySelector('#workspace-key-anthropic')!, 'typed');
    await userEvent.click(screen.getByRole('button', { name: 'Change the model' }));
    await userEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await (await row('Model in use')).findByText('OpenAI')).toBeTruthy();
    expect(document.querySelector<HTMLInputElement>('#workspace-key-anthropic')?.value).toBe('typed');
    expect(document.querySelector('#workspace-key-openai')).toBeNull();
  });

  it('says the same in Connections and in the row after another Zernio key, until Zernio answered', async () => {
    const saved = { ...state({ zernio: SET('wxyz') }), zernioLogin: undefined };
    others.setup = { zernio: 'wrong_key', zernioKey: { ...KEY_STATUS, source: 'stored' }, agentHasKey: true, ads: [] };
    serve(saved as never);
    show(
      <>
        <CloudConnectionsPanel />
        <CloudKeysPanels />
      </>,
    );
    const key = await row('Zernio API key');
    expect(await key.findByText('Key refused')).toBeTruthy();
    const top = await row('Zernio');
    expect(top.getByText('Key refused')).toBeTruthy();
    const answer = fetch;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => (url === '/api/setup' ? new Promise(() => {}) : answer(url, init)));
    await userEvent.click(key.getByRole('button', { name: /^Change/ }));
    await userEvent.type(document.querySelector('#workspace-key-zernio')!, 'a-made-up-key');
    await userEvent.click(key.getByRole('button', { name: 'Save key' }));
    expect(await key.findByText('Key saved')).toBeTruthy();
    expect(top.getByText('Key saved')).toBeTruthy();
  });

  it.each([
    ['connected', 'Connected', 'Allow changes'],
    // More rights do not repair a login that Zernio does not take, or that nobody could ask about.
    ['wrong_key', 'Not working', 'Connect again'],
    ['unknown', 'No answer', 'Connect again'],
  ])('a login that may only read, and Zernio says %s: the row says "%s" and offers "%s"', async (zernio, label, button) => {
    others.setup = { zernio, zernioKey: KEY_STATUS, agentHasKey: true, ads: [] };
    serve({ ...state({ zernio: NONE }), zernioLogin: { ...LOGIN, mayWrite: false } } as never);
    show(<CloudKeysPanels />);
    const line = await row('Zernio connection');
    expect(await line.findByText(label)).toBeTruthy();
    expect(line.getByRole('button', { name: button })).toBeTruthy();
  });

  it('follows a login whose rights another owner changed, also when Zernio answers the same', async () => {
    others.setup = { zernio: 'connected', zernioKey: KEY_STATUS, agentHasKey: true };
    const client = new QueryClient();
    serve({ ...state({ zernio: NONE }), zernioLogin: { ...LOGIN, mayWrite: false } } as never);
    render(
      <QueryClientProvider client={client}>
        <CloudKeysPanels />
      </QueryClientProvider>,
    );
    const zernio = await row('Zernio connection');
    expect(await zernio.findByText('View only')).toBeTruthy();
    serve({ ...state({ zernio: NONE }), zernioLogin: LOGIN } as never);
    await act(() => client.invalidateQueries({ queryKey: SETUP_KEY }));
    expect(await zernio.findByText('View and change')).toBeTruthy();
    expect(zernio.queryByText('View only')).toBeNull();
  });

  it('goes on with the login that works after the removal of a Zernio key that nothing uses', async () => {
    others.setup = { zernio: 'connected', zernioKey: KEY_STATUS, agentHasKey: true };
    serve({ ...state({ zernio: SET('wxyz') }), zernioLogin: LOGIN } as never, { ...state({ zernio: NONE }), zernioLogin: LOGIN } as never);
    show(<CloudKeysPanels />);
    const zernio = await row('Zernio connection');
    expect(await zernio.findByText('Connected')).toBeTruthy();
    const answer = fetch;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => (url === '/api/setup' ? new Promise(() => {}) : answer(url, init)));
    const key = await row('Zernio API key');
    await userEvent.click(key.getByRole('button', { name: /^Remove/ }));
    await userEvent.click(key.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Zernio API key' })).toBeNull());
    expect(zernio.getByText('Connected')).toBeTruthy();
  });

  it('moves the focus to the question, and after the removal to the button that is there', async () => {
    serve(state({ anthropic: SET('ANT1') }), state());
    show(<CloudKeysPanels />);
    const key = await row('Anthropic API key');
    await userEvent.click(key.getByRole('button', { name: /^Remove/ }));
    expect(document.activeElement).toBe(key.getByRole('group', { name: 'Remove the Anthropic API key?' }));
    await userEvent.click(key.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(document.activeElement).toBe(key.getByRole('button', { name: /^Add key/ })));
  });

  it('gives the focus back to the button that was pressed, also after the field was open before', async () => {
    serve(state({ anthropic: SET('ANT1') }));
    show(<CloudKeysPanels />);
    const key = await row('Anthropic API key');
    await userEvent.click(key.getByRole('button', { name: /^Change/ }));
    await userEvent.click(key.getByRole('button', { name: 'Cancel' }));
    expect(document.activeElement).toBe(key.getByRole('button', { name: /^Change/ }));
    await userEvent.click(key.getByRole('button', { name: /^Remove/ }));
    await userEvent.click(key.getByRole('button', { name: 'Cancel' }));
    expect(document.activeElement).toBe(key.getByRole('button', { name: /^Remove/ }));
    // A press outside the row, and then back into the field.
    await userEvent.click(key.getByRole('button', { name: /^Change/ }));
    await userEvent.click(document.body);
    await userEvent.click(document.querySelector('#workspace-key-anthropic')!);
    await userEvent.click(key.getByRole('button', { name: 'Cancel' }));
    expect(document.activeElement).toBe(key.getByRole('button', { name: /^Change/ }));
  });

  it('takes no focus back from a person who went on outside the row while the key was checked', async () => {
    serve(state(), state({ anthropic: SET('ANT1') }));
    show(<CloudKeysPanels />);
    const answer = fetch;
    let end = () => {};
    const waits = new Promise<void>((resolve) => (end = resolve));
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') await waits;
      return answer(url, init);
    });
    const key = await row('Anthropic API key');
    await userEvent.click(key.getByRole('button', { name: /^Add key/ }));
    await userEvent.type(document.querySelector('#workspace-key-anthropic')!, 'a-made-up-key');
    await userEvent.click(key.getByRole('button', { name: 'Save key' }));
    await userEvent.click(document.body);
    end();
    expect(await key.findByText('In use')).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
  });

  it('keeps the saved key when a read from before the save ends after it', async () => {
    const saved = state({ anthropic: SET('ANT1') });
    serve(state(), saved);
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <CloudKeysPanels />
      </QueryClientProvider>,
    );
    const key = await row('Anthropic API key');
    await userEvent.click(key.getByRole('button', { name: /^Add key/ }));
    await userEvent.type(document.querySelector('#workspace-key-anthropic')!, 'a-made-up-key');
    const answer = fetch;
    // The first read answers late, with the state of before. A read that starts later gets no answer here.
    const ends: ((old: Response) => void)[] = [];
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
      url === '/api/settings/keys' && !init?.method ? new Promise<Response>((resolve) => ends.push(resolve)) : answer(url, init),
    );
    act(() => void client.invalidateQueries({ queryKey: CLOUD_KEYS_KEY }));
    await userEvent.click(key.getByRole('button', { name: 'Save key' }));
    expect(await key.findByText('In use')).toBeTruthy();
    await act(async () => {
      ends[0]!(Response.json(state()));
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(key.getByText('In use')).toBeTruthy();
  });

  it('says no more that a key is saved when another owner removed it', async () => {
    serve(state(), state({ anthropic: SET('ANT1') }));
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <CloudKeysPanels />
      </QueryClientProvider>,
    );
    const key = await row('Anthropic API key');
    await userEvent.click(key.getByRole('button', { name: /^Add key/ }));
    await userEvent.type(document.querySelector('#workspace-key-anthropic')!, 'a-made-up-key');
    await userEvent.click(key.getByRole('button', { name: 'Save key' }));
    expect(await key.findByText(/^Saved\./)).toBeTruthy();
    serve(state());
    await act(() => client.invalidateQueries({ queryKey: CLOUD_KEYS_KEY }));
    expect(await key.findByRole('button', { name: /^Add key/ })).toBeTruthy();
    expect(key.queryByText(/^Saved\./)).toBeNull();
  });

  it('asks no more to remove a key when the field of another one opened over its own', async () => {
    serve(state({ anthropic: SET('ANT1'), openai: SET('OPA1') }));
    show(<CloudKeysPanels />);
    const openai = await row('OpenAI API key');
    await userEvent.click(openai.getByRole('button', { name: /^Remove/ }));
    const open = (hash: string) =>
      act(() => {
        window.location.hash = hash;
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      });
    open('#key-openai');
    await waitFor(() => expect(document.querySelector('#workspace-key-openai')).toBeTruthy());
    open('#key-anthropic');
    await waitFor(() => expect(document.querySelector('#workspace-key-openai')).toBeNull());
    expect(openai.queryByText('Remove the key?')).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('#workspace-key-anthropic'));
    window.location.hash = '';
  });

  it('asks no more to remove a key after its field was open', async () => {
    serve(state({ anthropic: SET('ANT1') }));
    show(<CloudKeysPanels />);
    const key = await row('Anthropic API key');
    await userEvent.click(key.getByRole('button', { name: /^Remove/ }));
    expect(key.getByText('Remove the key?')).toBeTruthy();
    act(() => {
      window.location.hash = '#key-anthropic';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await waitFor(() => expect(document.querySelector('#workspace-key-anthropic')).toBeTruthy());
    await userEvent.click(key.getByRole('button', { name: 'Cancel' }));
    expect(key.queryByText('Remove the key?')).toBeNull();
    window.location.hash = '';
  });
});
