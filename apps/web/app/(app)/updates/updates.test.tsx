// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Updates } from '@madison/core/madison/updates/updates';

import { SidebarProvider } from '@/components/ui/sidebar';

import { UpdateButton, UpdateNotice } from './UpdateNotice';
import { UpdateSwitch } from './UpdateSwitch';

const NONE: Updates = { version: '0.1.3', on: true, due: false, update: null };
const COMMAND = 'npx @zernio/madison@latest update';
const NEWER: Updates = {
  ...NONE,
  update: { version: '0.1.4', command: COMMAND },
};
const calls: string[] = [];
let answers: Record<string, Updates | number>;
const copied = vi.fn(async () => undefined);

beforeEach(() => {
  calls.length = 0;
  answers = { 'GET /api/updates': NEWER };
  copied.mockClear();
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const call = `${init.method ?? 'GET'} ${url}`;
    calls.push(init.body && init.body !== '{}' ? `${call} ${String(init.body)}` : call);
    const answer = answers[call];
    return typeof answer === 'number' ? Response.json({ error: 'It did not work.' }, { status: answer }) : Response.json(answer);
  });
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: copied },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = (enabled = true) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <UpdateNotice enabled={enabled}>
        <SidebarProvider>
          <UpdateButton />
          <UpdateSwitch />
        </SidebarProvider>
      </UpdateNotice>
    </QueryClientProvider>,
  );
const button = () => screen.queryByRole('button', { name: 'Update to 0.1.4' });

it('opens the panel with the command, copies it, and links what is new', async () => {
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Update to 0.1.4' }));
  const panel = await screen.findByRole('dialog', { name: 'Update to 0.1.4' });
  expect(panel.textContent).toContain(COMMAND);
  fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
  await screen.findByRole('button', { name: 'Copied' });
  expect(copied).toHaveBeenCalledWith(COMMAND);
  expect(screen.getByRole('link', { name: /What is new/ }).getAttribute('href')).toBe(
    'https://github.com/zernio-dev/madison/releases/tag/v0.1.4',
  );
  expect(calls).toEqual(['GET /api/updates']);
});

it('shows the guide where the install says no command', async () => {
  answers['GET /api/updates'] = {
    ...NONE,
    update: { version: '0.1.4', command: null },
  };
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Update to 0.1.4' }));
  expect((await screen.findByRole('link', { name: /How to update/ })).getAttribute('href')).toContain('self-hosting.md#update');
  expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull();
});

it('starts the check of the day behind the page, and says nothing when it fails', async () => {
  answers = {
    'GET /api/updates': { ...NONE, due: true },
    'POST /api/updates/check': NEWER,
  };
  show();
  await waitFor(() => expect(button()).not.toBeNull());
  expect(calls).toEqual(['GET /api/updates', 'POST /api/updates/check']);
  cleanup();
  calls.length = 0;
  answers['POST /api/updates/check'] = 500;
  show();
  await waitFor(() => expect(calls).toHaveLength(2));
  expect((await screen.findByRole('switch')).getAttribute('aria-checked')).toBe('true');
  expect(button()).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('turns the check off: the button goes', async () => {
  answers['POST /api/updates'] = { ...NONE, on: false };
  show();
  await waitFor(() => expect(button()).not.toBeNull());
  fireEvent.click(screen.getByRole('switch', { name: 'Check for new versions' }));
  await waitFor(() => expect(button()).toBeNull());
  expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false');
  expect(calls).toEqual(['GET /api/updates', 'POST /api/updates {"on":false}']);
});

it('asks nothing for any other Madison', async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <UpdateNotice enabled={false}>
        <p>The page</p>
      </UpdateNotice>
    </QueryClientProvider>,
  );
  await screen.findByText('The page');
  expect(calls).toEqual([]);
});

it('keeps the switch as the person left it when an older look ends late', async () => {
  answers = { 'GET /api/updates': NONE, 'POST /api/updates': { ...NONE, on: false }, 'POST /api/updates/check': NEWER };
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <UpdateNotice enabled>
        <UpdateSwitch />
      </UpdateNotice>
    </QueryClientProvider>,
  );
  const toggle = await screen.findByRole('switch');
  let answer = (_: Response) => undefined as void;
  const usual = globalThis.fetch;
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) =>
    init.method === 'POST' ? usual(url, init) : new Promise<Response>((done) => (answer = done)),
  );
  void client.refetchQueries({ queryKey: ['madison-updates'] });
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
  answer(Response.json({ ...NONE, due: true }));
  await new Promise((done) => setTimeout(done, 20));
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  expect(calls).not.toContain('POST /api/updates/check');
});
