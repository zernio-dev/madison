// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { ConfirmProvider } from '@/components/ui/confirm-dialog';

import { MembersPanel } from './MembersPanel';

const PEOPLE = {
  me: 'u1',
  members: [
    { userId: 'u1', name: 'Olga Owner', email: 'olga@a.example', role: 'owner' },
    { userId: 'u2', name: 'Max Member', email: 'max@a.example', role: 'member' },
  ],
  invites: [{ id: 'hash-1', email: 'new@a.example', expiresAt: '2026-12-08T10:00:00Z', role: 'viewer' }],
};
const LINK = `https://madison.example/?invite=${'T'.repeat(43)}`;

const calls: { method: string; url: string; body?: unknown }[] = [];
let membersChooseModel: boolean | undefined;
function serve(you: 'owner' | 'member', ways?: Record<string, string[]>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (method === 'POST') return Response.json({ invite: { id: 'hash-2', email: 'ana@a.example' }, link: LINK }, { status: 201 });
      if (method === 'PATCH') return Response.json({});
      if (method === 'DELETE') return Response.json({});
      if (method === 'PUT') return Response.json({ membersChooseModel: (membersChooseModel = JSON.parse(String(init!.body)).on) });
      const members = PEOPLE.members.map((member) => (ways ? { ...member, signedInWith: ways[member.userId] } : member));
      return Response.json({ ...PEOPLE, members, you, membersChooseModel });
    }),
  );
}
const show = (props: { canInvite?: boolean } = {}) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MembersPanel {...props} />
    </QueryClientProvider>,
  );

beforeEach(() => {
  calls.length = 0;
  membersChooseModel = undefined;
  vi.stubGlobal('confirm', () => true);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the Members panel', () => {
  it('has the switch of the model for an owner alone, not in the set-up, and saves a press', async () => {
    const theSwitch = () => screen.queryByRole('switch', { name: 'Members can choose the model' });
    membersChooseModel = true;
    serve('owner');
    show();
    expect((await screen.findByRole('switch', { name: 'Members can choose the model' })).getAttribute('aria-checked')).toBe('true');
    await userEvent.click(theSwitch()!);
    await waitFor(() => expect(theSwitch()!.getAttribute('aria-checked')).toBe('false'));
    expect(calls.filter(({ method }) => method === 'PUT')).toEqual([
      { method: 'PUT', url: '/api/settings/member-model', body: { on: false } },
    ]);
    cleanup();
    show({ canInvite: false });
    await screen.findByText('max@a.example');
    expect(theSwitch()).toBeNull();
    cleanup();
    serve('member');
    membersChooseModel = undefined;
    show();
    await screen.findByText('max@a.example');
    expect(theSwitch()).toBeNull();
  });
  it('says how each member has logged in, when the answer has it', async () => {
    serve('owner', { u1: ['google', 'zernio'], u2: [] });
    show();
    expect(await screen.findByText('Has logged in with Google and Zernio')).toBeTruthy();
    // Not for Max, who has not logged in yet.
    expect(screen.getAllByText(/^Has logged in with/)).toHaveLength(1);
    cleanup();
    serve('owner');
    show();
    await screen.findByText('Max Member');
    expect(screen.queryByText(/^Has logged in with/)).toBeNull();
  });

  it('lets an owner invite, see the link once, cancel an invite and remove another member, never themselves', async () => {
    serve('owner');
    show();
    expect(await screen.findByText('Max Member')).toBeTruthy();
    expect(screen.getByText('(you)')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove olga@a.example' })).toBeNull();

    await userEvent.type(screen.getByRole('textbox', { name: 'Email address to invite' }), 'ana@a.example');
    await userEvent.click(screen.getByRole('button', { name: 'Invite' }));
    expect(((await screen.findByRole('textbox', { name: 'Invite link' })) as HTMLInputElement).value).toBe(LINK);
    expect(calls).toContainEqual({ method: 'POST', url: '/api/workspace/invites', body: { email: 'ana@a.example', level: 'approve' } });

    await userEvent.click(screen.getByRole('button', { name: 'Cancel invite' }));
    await userEvent.click(screen.getByRole('button', { name: 'Remove max@a.example' }));
    await waitFor(() =>
      expect(calls.filter((call) => call.method === 'DELETE').map((call) => call.url)).toEqual([
        '/api/workspace/invites/hash-1',
        '/api/workspace/members/u2',
      ]),
    );
  });

  it('lets an owner choose what each teammate may do, and shows a member the levels with nothing to press', async () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    Element.prototype.scrollIntoView ??= () => {};
    Element.prototype.hasPointerCapture ??= () => false;
    serve('owner');
    show();
    const level = await screen.findByRole('combobox', { name: 'Access level of max@a.example' });
    expect(level.textContent).toBe('Chat');
    expect(screen.queryByRole('combobox', { name: 'Access level of olga@a.example' })).toBeNull();
    level.focus();
    await userEvent.keyboard('{Enter}');
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual(['View', 'Chat', 'Chat and approve']);
    await userEvent.click(screen.getByRole('option', { name: 'View' }));
    await waitFor(() => expect(calls).toContainEqual({ method: 'PATCH', url: '/api/workspace/members/u2', body: { level: 'view' } }));
    cleanup();
    serve('member');
    show();
    expect(await screen.findByText('Chat')).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it.each([
    ['the owner whose Zernio login Madison uses', 'u2', true],
    ['another person', 'u1', false],
  ])('says what removing %s does to the checks, with the way to connect first', async (_name, connectedBy, warns) => {
    serve('owner');
    const people = vi.mocked(fetch).getMockImplementation()!;
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === '/api/settings/zernio-login') return Response.json({ url: 'https://zernio.test/oauth/authorize?state=s' });
        if (url.startsWith('/api/workspace/')) return people(url, init);
        return Response.json({ zernioLogin: { state: 'connected', workspaceName: 'Acme', mayWrite: true, connectedBy } });
      }),
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ConfirmProvider>
          <MembersPanel />
        </ConfirmProvider>
      </QueryClientProvider>,
    );
    await screen.findByText('Max Member');
    // The keys are read beside the people: the warning needs both.
    await waitFor(() => expect(vi.mocked(fetch).mock.results.length).toBeGreaterThan(1));
    await new Promise((done) => setTimeout(done, 30));
    await userEvent.click(screen.getByRole('button', { name: 'Remove max@a.example' }));
    expect(await screen.findByText(/They lose access to this workspace at once/)).toBeTruthy();
    const warning = screen.queryByText(/Madison uses Max Member.s Zernio connection\. Connect yours, or checks stop/);
    expect(warning !== null).toBe(warns);
    if (!warns) return;
    await userEvent.click(screen.getByRole('button', { name: 'Connect my Zernio' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://zernio.test/oauth/authorize?state=s'));
    expect(calls.filter(({ method }) => method === 'DELETE')).toEqual([]);
  });

  it('during the set-up an owner takes people out, and invites none', async () => {
    serve('owner');
    show({ canInvite: false });
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel invite' }));
    await userEvent.click(screen.getByRole('button', { name: 'Remove max@a.example' }));
    await waitFor(() => expect(calls.filter((call) => call.method === 'DELETE')).toHaveLength(2));
    expect(screen.queryByRole('textbox', { name: 'Email address to invite' })).toBeNull();
  });

  it('shows a member the people, with no way to change them', async () => {
    serve('member');
    show();
    expect(await screen.findByText('new@a.example')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Email address to invite' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Remove|Cancel invite/ })).toBeNull();
  });
});
