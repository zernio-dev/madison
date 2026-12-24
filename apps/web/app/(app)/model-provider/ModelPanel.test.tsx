// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SetupAnswer } from '@madison/core/madison';

import { SETUP_KEY } from '../setup/use-setup';
import { ModelNotice } from './ModelNotice';
import { ModelPanel } from './ModelPanel';

const toast = vi.hoisted(() => Object.assign(vi.fn(), { getToasts: () => [], dismiss: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

const NONE = { state: 'none', last4: null };
const PEOPLE = {
  you: 'member',
  me: 'u2',
  members: [
    { userId: 'u1', name: 'Nina Example', email: 'nina@example.org', role: 'owner' },
    { userId: 'u2', name: 'Omar Example', email: 'omar@example.org', role: 'member' },
  ],
  invites: [],
};
const setupOf = (over: Partial<SetupAnswer> = {}): SetupAnswer => ({
  cloud: true,
  claude: { state: 'needed', setup: 'computer', kind: 'api_key', setting: null, loginSource: null },
  model: { runtime: 'claude', needed: true },
  modelNone: true,
  claudeCode: null,
  agentDown: false,
  agentHasKey: null,
  zernio: 'connected',
  ads: [],
  complete: false,
  attention: false,
  zernioKey: { source: 'stored', last4: 'wxyz', canStore: true },
  company: null,
  earlierData: null,
  story: null,
  nextRuns: null,
  ...over,
});
const READY = {
  claude: { ...setupOf().claude!, state: 'ok' as const },
  model: { runtime: 'claude' as const, needed: false },
  modelNone: undefined,
};

let setup: SetupAnswer;
let canChange: boolean;
let keysFail: boolean;
let zernio: { state: string; last4: string | null };
let saveKey: () => Response | Promise<Response>;
let sent: string[];
const keys = () => ({
  keys: { zernio, anthropic: NONE, openai: NONE, gemini: NONE },
  model: { provider: 'claude', model: null },
  canStore: true,
  canChange,
});

beforeEach(() => {
  setup = setupOf();
  canChange = true;
  keysFail = false;
  zernio = { state: 'set', last4: null };
  sent = [];
  saveKey = () => {
    setup = setupOf(READY);
    return Response.json({ ...keys(), checked: true });
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input).replace('?look=quick', '');
      if (init?.method === 'PUT') {
        sent.push(url);
        return url.startsWith('/api/settings/keys/') ? saveKey() : Response.json(keys());
      }
      if (url === '/api/setup') return Response.json(setup);
      if (url === '/api/settings/keys') return keysFail ? Response.json({ error: 'down' }, { status: 503 }) : Response.json(keys());
      if (url.includes('/members')) return Response.json(PEOPLE);
      if (url.endsWith('/claude-login/api-key'))
        return Response.json({ key: { source: 'none', last4: null, canStore: true, inSettings: false } });
      return Response.json({ error: `no ${url}` }, { status: 404 });
    }),
  );
});
afterEach(() => {
  cleanup();
  toast.mockClear();
  vi.unstubAllGlobals();
});

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const onReady = vi.fn();
const onClose = vi.fn();
const outerSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
const show = (queryClient = client()) => {
  onReady.mockClear();
  onClose.mockClear();
  outerSubmit.mockClear();
  const at = (open: boolean) => (
    <QueryClientProvider client={queryClient}>
      <form onSubmit={outerSubmit}>
        <ModelPanel open={open} onClose={onClose} onReady={onReady} />
      </form>
    </QueryClientProvider>
  );
  const { rerender, unmount } = render(at(true));
  return { close: () => rerender(at(false)), unmount, queryClient };
};
const type = async (key = 'made-up-key') => {
  fireEvent.change(await screen.findByLabelText('Anthropic API key'), { target: { value: key } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
};

describe('the panel of the model in a hosted workspace', () => {
  it('saves the key, and says once that the model is there; the form around it is not sent', async () => {
    show();
    await type();
    await waitFor(() => expect(onReady).toHaveBeenCalledOnce());
    expect(sent).toEqual(['/api/settings/keys/anthropic']);
    expect(outerSubmit).not.toHaveBeenCalled();
    await act(() => new Promise((done) => setTimeout(done, 30)));
    expect(onReady).toHaveBeenCalledOnce();
    expect(toast).not.toHaveBeenCalled();
  });

  it('says that a key is saved and not checked, as the panel closes', async () => {
    saveKey = () => {
      setup = setupOf(READY);
      return Response.json({ ...keys(), checked: false });
    };
    show();
    await type();
    await waitFor(() => expect(onReady).toHaveBeenCalledOnce());
    expect(toast).toHaveBeenCalledExactlyOnceWith(
      'Saved. Madison could not check this key. The first chat shows if it works.',
      expect.anything(),
    );
  });

  it('stays with the reason when the key is refused, and keeps nothing of the key', async () => {
    saveKey = () => Response.json({ error: 'Anthropic does not accept this key.' }, { status: 400 });
    show();
    await type();
    expect(await screen.findByText('Anthropic does not accept this key.')).toBeTruthy();
    expect((screen.getByLabelText('Anthropic API key') as HTMLInputElement).value).toBe('');
    expect(onReady).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('says nothing when it was closed or left while the save ran', async () => {
    for (const leave of ['close', 'unmount'] as const) {
      setup = setupOf();
      let end = (_: Response) => {};
      saveKey = () => new Promise((resolve) => (end = resolve));
      const panel = show();
      await type();
      await waitFor(() => expect(sent.length).toBeGreaterThan(0));
      panel[leave]();
      setup = setupOf(READY);
      await act(async () => {
        end(Response.json({ ...keys(), checked: true }));
        await new Promise((done) => setTimeout(done, 30));
      });
      expect(onReady).not.toHaveBeenCalled();
      sent = [];
      cleanup();
    }
  });

  it('goes on when another window gave the model, and not at once when there was one already', async () => {
    const { queryClient } = show();
    await screen.findByLabelText('Anthropic API key');
    setup = setupOf(READY);
    await act(() => queryClient.refetchQueries({ queryKey: SETUP_KEY }));
    await waitFor(() => expect(onReady).toHaveBeenCalledOnce());
    cleanup();
    show();
    await screen.findByLabelText('Anthropic API key');
    expect(onReady).not.toHaveBeenCalled();
    await type();
    await waitFor(() => expect(onReady).toHaveBeenCalledOnce());
  });

  it('takes only the key of the provider that a chat keeps, and leaves the choice of the workspace', async () => {
    setup = setupOf(READY);
    render(
      <QueryClientProvider client={client()}>
        <ModelPanel open only="codex" onClose={onClose} onReady={onReady} />
      </QueryClientProvider>,
    );
    onReady.mockClear();
    const field = await screen.findByLabelText('OpenAI API key');
    expect(screen.getByText('Add your OpenAI API key')).toBeTruthy();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(onReady).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: 'made-up-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onReady).toHaveBeenCalledOnce());
    expect(sent).toEqual(['/api/settings/keys/openai']);
  });

  it('tells a member who adds the model, with no field', async () => {
    canChange = false;
    show();
    expect(await screen.findByText(/Ask Nina Example \(nina@example\.org\), the owner of the workspace, to add the model/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByLabelText(/API key/)).toBeNull();
  });

  it('offers to try again when the keys cannot be read', async () => {
    keysFail = true;
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }, { timeout: 5000 }));
    keysFail = false;
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByLabelText('Anthropic API key')).toBeTruthy();
  });
});

describe('the panel of the model on a self-hosted Madison', () => {
  it('has the login of the model, and says when it works', async () => {
    const needed = { state: 'needed', setup: 'docker', kind: null, setting: null, loginSource: null } as const;
    setup = setupOf({ cloud: undefined, claude: needed, agentHasKey: true });
    const { queryClient } = show();
    expect((await screen.findAllByLabelText('Anthropic API key')).length).toBeGreaterThan(0);
    // The agent service misses an answer: nothing is known, so nothing goes on.
    setup = setupOf({ cloud: undefined, claude: null, model: undefined, modelNone: undefined, agentDown: true });
    await act(() => queryClient.refetchQueries({ queryKey: SETUP_KEY }));
    expect(onReady).not.toHaveBeenCalled();
    setup = setupOf({ cloud: undefined, ...READY, agentHasKey: true });
    await act(() => queryClient.refetchQueries({ queryKey: SETUP_KEY }));
    await waitFor(() => expect(onReady).toHaveBeenCalledOnce());
  });
});

describe('the bar over Monitoring', () => {
  const bar = () =>
    render(
      <QueryClientProvider client={client()}>
        <ModelNotice />
      </QueryClientProvider>,
    );
  const TITLE = 'Madison’s reviews need a model.';

  it('opens the panel for an owner, and goes when the model is there', async () => {
    bar();
    expect(await screen.findByText(TITLE)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Choose a model' }));
    await type();
    await waitFor(() => expect(screen.queryByText(TITLE)).toBeNull());
    expect(screen.queryByText('Choose your model')).toBeNull();
  });

  it('keeps the open panel, and what is typed in it, when a look says nothing about the model', async () => {
    const queryClient = client();
    render(
      <QueryClientProvider client={queryClient}>
        <ModelNotice />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Choose a model' }));
    fireEvent.change(await screen.findByLabelText('Anthropic API key'), { target: { value: 'half-typed' } });
    setup = setupOf({ modelNone: undefined, claude: null, model: undefined, agentDown: true });
    await act(() => queryClient.refetchQueries({ queryKey: SETUP_KEY }));
    await waitFor(() => expect(screen.queryByText(TITLE)).toBeNull());
    expect((screen.getByLabelText('Anthropic API key') as HTMLInputElement).value).toBe('half-typed');
  });

  it.each([
    ['that is refused', { zernio: 'wrong_key' }],
    ['that a self-hosted Madison does not have', { cloud: undefined, zernio: 'no_key' }],
  ] as const)('leaves the place to the bar of a Zernio key %s', async (_, over) => {
    setup = setupOf(over);
    const queryClient = client();
    render(
      <QueryClientProvider client={queryClient}>
        <ModelNotice />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(queryClient.getQueryData(SETUP_KEY)).toBeTruthy());
    await act(() => new Promise((done) => setTimeout(done, 20)));
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it('tells a member who adds it, with no button', async () => {
    canChange = false;
    bar();
    expect(await screen.findByText(TITLE)).toBeTruthy();
    expect(await screen.findByText(/Ask Nina Example \(nina@example\.org\), the owner of the workspace, to add it/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('waits in a hosted workspace that has no Zernio yet: the bar of Zernio goes first', async () => {
    zernio = NONE;
    for (const owner of [true, false]) {
      canChange = owner;
      bar();
      await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => url === '/api/settings/keys')).toBe(true));
      await act(() => new Promise((done) => setTimeout(done, 30)));
      expect(screen.queryByText(TITLE)).toBeNull();
      cleanup();
      vi.mocked(fetch).mockClear();
    }
  });

  it('shows on a self-hosted Madison too, and not when a login was lost or nothing is known', async () => {
    setup = setupOf({ cloud: undefined });
    bar();
    expect(await screen.findByRole('button', { name: 'Choose a model' })).toBeTruthy();
    for (const over of [{ modelNone: undefined }, { modelNone: undefined, claude: null, model: undefined, agentDown: true }]) {
      cleanup();
      setup = setupOf(over);
      bar();
      await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled());
      await act(() => new Promise((done) => setTimeout(done, 30)));
      expect(screen.queryByText(TITLE)).toBeNull();
    }
  });
});
