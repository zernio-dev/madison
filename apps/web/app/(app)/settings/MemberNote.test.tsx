// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type { CloudKeys } from '@madison/core/madison/setup/cloud-keys-contract';

import { MemberSetup } from '../setup/MemberSetup';
import { CloudSettingsView } from './CloudSettingsView';
import { MemberNote } from './MemberNote';
import type { Member, People } from './workspace-people';

// What an invited member of a cloud workspace reads: who the owner is, and that only the owner sets the workspace up.

const nav = vi.hoisted(() => ({ search: '' }));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(nav.search),
  usePathname: () => '/settings',
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));

const OLGA: Member = { userId: 'u1', name: 'Olga Owner', email: 'olga@a.example', role: 'owner' };
const MAX: Member = { userId: 'u2', name: 'Max Member', email: 'max@a.example', role: 'member' };
const none = { state: 'none', last4: null } as const;
const KEYS: CloudKeys = {
  keys: { zernio: { state: 'set', last4: 'wxyz' }, anthropic: none, openai: none, gemini: none },
  model: { provider: 'claude', model: null },
  canStore: true,
  canChange: false,
};

function serve(people: People) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/workspace/members')) return Response.json(people);
      if (url.endsWith('/api/settings/keys')) return Response.json(people.you === 'owner' ? { ...KEYS, canChange: true } : KEYS);
      return Response.json({ error: { message: `unexpected ${url}` } }, { status: 500 });
    }),
  );
}
const show = (node: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
const asMax = (members: Member[] = [OLGA, MAX]): People => ({ you: 'member', me: MAX.userId, members, invites: [] });

afterEach(() => {
  cleanup();
  nav.search = '';
  vi.unstubAllGlobals();
});

describe('the member note', () => {
  it('names the owner, what only the owner sets up, and whom to ask', async () => {
    serve(asMax());
    show(<MemberNote />);
    expect(await screen.findByText('You are a member of this workspace.')).toBeTruthy();
    const note = screen.getByRole('note');
    expect(note.textContent).toContain('Its owner, Olga Owner (olga@a.example), sets it up');
    expect(note.textContent).toContain('the Zernio and model keys, the ad accounts and the company name');
    expect(note.textContent).toContain('Ask Olga for a change there.');
  });

  it('lists every owner, and still reads well with none known', async () => {
    serve(asMax([OLGA, { ...OLGA, userId: 'u3', name: '', email: 'ops@a.example' }, MAX]));
    show(<MemberNote />);
    expect((await screen.findByRole('note')).textContent).toContain('Its owners, Olga Owner (olga@a.example) and ops@a.example, set it up');
    cleanup();
    serve(asMax([MAX]));
    show(<MemberNote />);
    expect((await screen.findByRole('note')).textContent).toContain('An owner of the workspace sets it up');
  });

  it('is not there for an owner', async () => {
    serve({ you: 'owner', me: OLGA.userId, members: [OLGA, MAX], invites: [] });
    show(<CloudSettingsView exit={null} />);
    expect(await screen.findByRole('link', { name: 'Open the set-up' })).toBeTruthy();
    expect(screen.queryByText('You are a member of this workspace.')).toBeNull();
  });
});

it('cloud Settings says first, and once, what came of the way to Zernio', async () => {
  serve({ you: 'owner', me: OLGA.userId, members: [OLGA, MAX], invites: [] });
  nav.search = 'zernio=other-workspace';
  const { container } = show(<CloudSettingsView exit={null} />);
  await screen.findByText('Model and API keys');
  expect(screen.getAllByText(/^Nothing changed: this Madison works with/)).toHaveLength(1);
  expect(container.textContent).toMatch(/^Nothing changed/);
});

describe('a member in cloud Settings and on the set-up page', () => {
  it('Settings: the note first, and no way into the set-up steps', async () => {
    serve(asMax());
    show(<CloudSettingsView exit={null} />);
    expect(await screen.findByText('You are a member of this workspace.')).toBeTruthy();
    expect(await screen.findByText('Max Member')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Open the set-up' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save key' })).toBeNull();
  });

  it('the set-up page: the note, what is set, and Monitoring; no step to press', async () => {
    serve(asMax());
    show(<MemberSetup waits={false} />);
    expect(await screen.findByText('You are a member of this workspace.')).toBeTruthy();
    expect(await screen.findByText('Zernio API key')).toBeTruthy();
    expect(screen.getByText('Set')).toBeTruthy();
    expect(screen.getByText('Anthropic API key')).toBeTruthy();
    expect(screen.getByText('Not yet')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open Monitoring' }).getAttribute('href')).toBe('/');
    expect(screen.queryByRole('button', { name: /Continue|Save key|Choose ad account/ })).toBeNull();
  });
});
