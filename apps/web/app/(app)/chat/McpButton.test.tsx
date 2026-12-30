// @vitest-environment jsdom
import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MCP_PROBLEM_TEXT } from '@madison/core/madison/setup/mcp-servers-contract';

import { ConfirmProvider } from '@/components/ui/confirm-dialog';

import type { McpServerView } from '../settings/mcp-servers-api';
import { McpServersPanel } from '../settings/McpServersPanel';
import { Composer } from './Composer';
import { McpDrawer } from './McpButton';
import type { ModelButtonProps } from './ModelButton';
import type { McpServer } from './transcript';

const errors = vi.hoisted(() => vi.fn());
vi.mock('@/components/ui/sonner', () => ({ toast: { error: errors } }));

const MODEL: ModelButtonProps = {
  menu: undefined,
  failed: false,
  answered: null,
  inChat: false,
  open: false,
  onOpenChange: vi.fn(),
  onChoose: vi.fn(),
  onNeedModel: vi.fn(),
  onConnect: vi.fn(),
  onRetry: vi.fn(),
};
const server = (more: Partial<McpServerView> = {}): McpServerView => ({
  id: '652f1c2e9b1e8a0012345678',
  name: 'numbers',
  host: 'numbers.example.com',
  enabled: true,
  hasKey: true,
  ownNetwork: false,
  tools: [{ name: 'search', description: 'Finds a number', inputs: [], seen: 'seen-search', rule: 'ask' }],
  checkedAt: '2026-12-29T10:00:00.000Z',
  problem: null,
  ...more,
});

type Call = { method: string; url: string; body?: unknown };
const calls: Call[] = [];
let list: () => Response;
let answer: (call: Call) => Response | Promise<Response>;
const reads = () => calls.filter(({ method }) => method === 'GET').length;
const changes = () => calls.filter(({ method }) => method !== 'GET');

const onSend = vi.fn(async () => true);
function Chat({ ownMcp, session, settings }: { ownMcp: boolean; session: McpServer[]; settings: boolean }) {
  const [shown, setShown] = useState<string | null>(null);
  return (
    <>
      <Composer
        busy={false}
        planMode={false}
        model={MODEL}
        mcpServers={session}
        onShowMcp={ownMcp ? setShown : undefined}
        customTools={[]}
        seed={{ token: 'a', text: 'A draft' }}
        onSend={onSend}
        onInterrupt={vi.fn()}
      />
      {ownMcp ? <McpDrawer shown={shown} onShow={setShown} /> : null}
      {settings ? (
        <section aria-label="Settings">
          <McpServersPanel />
        </section>
      ) : null}
    </>
  );
}
function show(servers: McpServerView[], { ownMcp = true, session = [] as McpServer[], settings = false, loads = true } = {}) {
  list = () => (loads ? Response.json({ servers }) : Response.json({ error: 'No.' }, { status: 500 }));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ConfirmProvider>
        <Chat ownMcp={ownMcp} session={session} settings={settings} />
      </ConfirmProvider>
    </QueryClientProvider>,
  );
}
const user = userEvent.setup({ pointerEventsCheck: 0 });
const button = (name: string | RegExp) => screen.findByRole('button', { name });
const openMenu = async (name: string | RegExp = /^MCP servers/) => {
  await user.click(await button(name));
  return screen.findByRole('menu');
};
const row = (name: string | RegExp) => screen.getByRole('menuitemcheckbox', { name });

beforeEach(() => {
  calls.length = 0;
  vi.clearAllMocks();
  answer = () => Response.json({ server: server(), heard: true });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      // The message box also reads its catalog of skills, which is not of interest here.
      if (!url.startsWith('/api/mcp-servers')) return new Response(null, { status: 500 });
      const call = { method: init?.method ?? 'GET', url, body: init?.body ? JSON.parse(String(init.body)) : undefined };
      calls.push(call);
      return call.method === 'GET' ? list() : answer(call);
    }),
  );
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.scrollIntoView ??= () => {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the MCP servers in the message box', () => {
  it('shows no button and asks for nothing without the switch', async () => {
    show([server()], { ownMcp: false, session: [{ name: 'zernio', status: 'connected' }] });
    expect(screen.queryByRole('button', { name: /MCP/ })).toBeNull();
    expect(screen.getByLabelText('1/1 MCPs connected')).toBeTruthy();
    expect(calls).toEqual([]);
  });

  it('shows only Zernio, always on, before a server is added', async () => {
    show([]);
    await openMenu('MCP servers: 1 on');
    expect(screen.getAllByRole('menuitemcheckbox')).toHaveLength(1);
    const zernio = row('Zernio, always on');
    expect(zernio.getAttribute('aria-checked')).toBe('true');
    await user.click(zernio);
    expect(changes()).toEqual([]);
    expect(screen.getByRole('menuitem', { name: 'Add MCP server' })).toBeTruthy();
  });

  it('turns a server off and on, with the menu open, and by the keyboard', async () => {
    show([server()]);
    answer = ({ body }) => Response.json({ server: server(body as Partial<McpServerView>), heard: true });
    (await button('MCP servers: 2 on')).focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('menu');
    await user.keyboard('{ArrowDown}{Enter}');
    await waitFor(() => expect(row('numbers').getAttribute('aria-checked')).toBe('false'));
    expect(changes()).toEqual([{ method: 'PATCH', url: '/api/mcp-servers/652f1c2e9b1e8a0012345678', body: { enabled: false } }]);
    await waitFor(() => expect(screen.getByLabelText('MCP servers: 1 on')).toBeTruthy());
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByLabelText('MCP servers: 2 on')).toBeTruthy());
    expect(changes()).toHaveLength(2);
  });

  it('goes back, and says why, when a change is refused', async () => {
    show([server()]);
    answer = () => Response.json({ error: 'It is gone.', code: 'invalid_field_value' }, { status: 422 });
    await openMenu();
    await user.click(row('numbers'));
    await waitFor(() => expect(errors).toHaveBeenCalledOnce());
    await waitFor(() => expect(row('numbers').getAttribute('aria-checked')).toBe('true'));
    await waitFor(() => expect(reads()).toBe(2));
  });

  it.each([
    [MCP_PROBLEM_TEXT.refused_key, true, 'Needs a new key'],
    [MCP_PROBLEM_TEXT.refused_key, false, 'Needs a key'],
    [MCP_PROBLEM_TEXT.unreachable, true, 'Does not answer'],
    [MCP_PROBLEM_TEXT.server_error, true, 'Answers with an error'],
    [MCP_PROBLEM_TEXT.not_mcp, true, 'Does not work'],
  ])('shows a server that fails with a sign and words, and opens it: %s', async (problem, hasKey, words) => {
    show([server({ problem, hasKey })]);
    const face = await button(`MCP servers: 2 on. numbers: ${words}`);
    expect(face.querySelector('[data-mark="error"]')).toBeTruthy();
    await openMenu();
    await user.click(screen.getByRole('menuitem', { name: `numbers: ${words}` }));
    expect(within(await screen.findByRole('dialog', { name: 'numbers' })).getByText(problem)).toBeTruthy();
  });

  it('has no sign for a failed server that is off', async () => {
    show([server({ enabled: false, problem: MCP_PROBLEM_TEXT.unreachable })]);
    expect((await button('MCP servers: 1 on')).querySelector('[data-mark="error"]')).toBeNull();
    await openMenu();
    expect(screen.getByRole('menuitem', { name: 'numbers: Does not answer' })).toBeTruthy();
  });

  it('shows that the Zernio connection of this chat fails, with the way to Settings', async () => {
    show([], { session: [{ name: 'zernio', status: 'needs-auth' }] });
    await openMenu('MCP servers: 1 on. Zernio: Connect it again');
    expect(screen.getByRole('menuitem', { name: 'Zernio: Connect it again' }).getAttribute('href')).toBe('/settings');
  });

  it.each([
    ['needs-auth', 'Not signed in'],
    ['failed', 'Does not answer'],
    ['disabled', 'Does not work'],
  ])('shows another server of the installation, always on, and that it fails: %s', async (status, words) => {
    const session = [
      { name: 'zernio', status: 'connected' },
      { name: 'warehouse', status },
      { name: 'custom-numbers', status: 'connected' },
    ];
    show([server()], { session });
    const face = await button(`MCP servers: 3 on. warehouse: ${words}`);
    expect(face.querySelector('[data-mark="error"]')).toBeTruthy();
    await openMenu();
    expect(screen.getAllByRole('menuitemcheckbox')).toHaveLength(3);
    expect(row('warehouse, always on')).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: `warehouse: ${words}` })).toBeTruthy();
  });

  it('has a sign for a Zernio connection that is disabled in this chat', async () => {
    show([], { session: [{ name: 'zernio', status: 'disabled' }] });
    expect((await button('MCP servers: 1 on. Zernio: Does not work')).querySelector('[data-mark="error"]')).toBeTruthy();
  });

  it.each([
    ['Add MCP server', 'Add an MCP server'],
    ['numbers: Does not answer', 'numbers'],
  ])('gives the focus back to the button when the side panel closes: %s', async (item, title) => {
    show([server({ problem: MCP_PROBLEM_TEXT.unreachable })]);
    const face = await button(/^MCP servers: 2 on/);
    face.focus();
    await user.keyboard('{Enter}');
    (await screen.findByRole('menuitem', { name: item })).focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('dialog', { name: title });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(face));
  });

  it('still shows a change that is being saved after the menu closes and opens again', async () => {
    show([server()]);
    let save = (_: Response) => {};
    answer = () => new Promise<Response>((resolve) => (save = resolve));
    await openMenu();
    await user.click(row('numbers'));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await openMenu();
    expect(row('numbers').getAttribute('aria-checked')).toBe('false');
    await user.click(row('numbers'));
    expect(changes()).toHaveLength(1);
    save(Response.json({ server: server({ enabled: false }), heard: true }));
    await waitFor(() => expect(screen.getByLabelText('MCP servers: 1 on')).toBeTruthy());
    expect(row('numbers').getAttribute('aria-checked')).toBe('false');
  });

  it('adds a server without a key; the menu and Settings show it at once, and the draft is not sent', async () => {
    show([], { settings: true });
    const added = server({ name: 'astro', host: 'mcp.docs.example.com', hasKey: false });
    answer = () => Response.json({ server: added, heard: true });
    await openMenu('MCP servers: 1 on');
    await user.click(screen.getByRole('menuitem', { name: 'Add MCP server' }));
    const panel = await screen.findByRole('dialog', { name: 'Add an MCP server' });
    await user.type(within(panel).getByLabelText('Name'), 'astro');
    await user.type(within(panel).getByLabelText('Address'), 'https://mcp.docs.example.com/mcp');
    const before = reads();
    await user.click(within(panel).getByRole('button', { name: 'Connect' }));
    expect(within(await screen.findByRole('dialog', { name: 'astro' })).getByText('search')).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(screen.getByRole('region', { name: 'Settings' })).getByText('astro')).toBeTruthy();
    await openMenu('MCP servers: 2 on');
    expect(row('astro').getAttribute('aria-checked')).toBe('true');
    expect(reads()).toBe(before);
    expect(onSend).not.toHaveBeenCalled();
  });

  it('can load the list again when it did not load', async () => {
    show([], { loads: false });
    await openMenu('MCP servers');
    const again = await screen.findByRole('menuitem', { name: 'The MCP servers did not load. Try again' });
    expect(screen.getByRole('menuitem', { name: 'Add MCP server' }).getAttribute('aria-disabled')).toBe('true');
    list = () => Response.json({ servers: [server()] });
    await user.click(again);
    await waitFor(() => expect(row('numbers')).toBeTruthy());
  });

  it('says that the agent did not take a change, and tells it again', async () => {
    show([server()]);
    answer = ({ url }) => Response.json(url.endsWith('/tell') ? { heard: true } : { server: server({ enabled: false }), heard: false });
    await openMenu();
    await user.click(row('numbers'));
    const again = await screen.findByRole('menuitem', { name: 'The last change does not work yet. Try again' });
    expect(screen.getByLabelText('MCP servers: 1 on. The last change does not work yet')).toBeTruthy();
    await user.click(again);
    await waitFor(() => expect(screen.getByLabelText('MCP servers: 1 on')).toBeTruthy());
    expect(changes().at(-1)?.url).toBe('/api/mcp-servers/tell');
  });

  it('takes no more than 10 servers', async () => {
    show(Array.from({ length: 10 }, (_, at) => server({ id: `id-${at}`, name: `server-${at}` })));
    await openMenu('MCP servers: 11 on');
    expect(screen.getByRole('menuitem', { name: 'Add MCP server' }).getAttribute('aria-disabled')).toBe('true');
  });
});
