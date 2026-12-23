// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';

const h = vi.hoisted(() => ({ signOut: vi.fn(async () => {}) }));
vi.mock('@/libs/auth/client', () => ({ authClient: { signOut: h.signOut } }));

import { JoinChoice } from './JoinChoice';

const NINA = {
  id: 'a'.repeat(64),
  workspaceName: 'Example Shop',
  inviterName: 'Nina Example',
  inviterEmail: 'nina@example.org',
  role: 'member',
};
const EMAIL = 'pam@example.org';
const went = vi.fn();
const sent: { url: string; body: unknown }[] = [];
let answer: { status: number; body: unknown };

beforeEach(() => {
  sent.length = 0;
  went.mockReset();
  answer = { status: 200, body: { to: '/' } };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)) });
    return Response.json(answer.body, { status: answer.status });
  });
  vi.stubGlobal('location', { assign: went });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const press = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }));

describe('JoinChoice', () => {
  it('names who invited and to what, and joins with one click when the person has no workspace', async () => {
    render(<JoinChoice email={EMAIL} invites={[NINA]} own={null} />);
    expect(screen.getByText(/invited pam@example.org to/).textContent).toBe(
      'Nina Example (nina@example.org) invited pam@example.org to Example Shop.',
    );
    await press('Join Example Shop');
    expect(sent).toEqual([{ url: '/api/join', body: { inviteId: NINA.id, replaceOwn: false } }]);
    await waitFor(() => expect(went).toHaveBeenCalledWith('/'));
  });

  it('takes no click before the page runs, and takes it as soon as the page does', async () => {
    const page = <JoinChoice email={EMAIL} invites={[NINA]} own={null} />;
    const box = document.body.appendChild(document.createElement('div'));
    box.innerHTML = renderToString(page);
    const buttons = [...box.querySelectorAll('button')];
    expect(buttons.map((button) => [button.textContent, button.disabled, button.getAttribute('aria-busy')])).toEqual([
      ['Join Example Shop', true, 'true'],
      ['Make my own workspace', true, 'true'],
      ['Use another account', true, 'true'],
    ]);
    const root = await act(async () => hydrateRoot(box, page));
    expect(buttons.map((button) => [button.isConnected, button.disabled, button.getAttribute('aria-busy')])).toEqual(
      buttons.map(() => [true, false, null]),
    );
    await press('Join Example Shop');
    expect(sent).toHaveLength(1);
    await act(async () => root.unmount());
    box.remove();
  });

  it('opens the app for a person who made their choice and pressed Back at Zernio, and does nothing before a choice', async () => {
    const shownAgain = () => window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    answer = { status: 200, body: { to: 'https://zernio.test/oauth/authorize?state=s' } };
    render(<JoinChoice email={EMAIL} invites={[NINA]} own={null} />);
    shownAgain();
    expect(went).not.toHaveBeenCalled();
    await press('Make my own workspace');
    await waitFor(() => expect(went).toHaveBeenCalledExactlyOnceWith('https://zernio.test/oauth/authorize?state=s'));
    shownAgain();
    expect(went).toHaveBeenLastCalledWith('/');
  });

  it('goes on to the page that the person asked for before the login, but a new workspace opens its set-up', async () => {
    const next = '/settings?tab=x';
    render(<JoinChoice email={EMAIL} invites={[NINA]} own={null} next={next} />);
    await press('Join Example Shop');
    await waitFor(() => expect(went).toHaveBeenLastCalledWith(next));
    cleanup();
    render(<JoinChoice email={EMAIL} invites={[]} own={{ state: 'member' }} next={next} />);
    went.mockReset();
    await press('Open my workspace');
    expect(went).toHaveBeenLastCalledWith(next);
    cleanup();
    answer.body = { to: '/setup' };
    render(<JoinChoice email={EMAIL} invites={[NINA]} own={null} next={next} />);
    await press('Make my own workspace');
    await waitFor(() => expect(went).toHaveBeenLastCalledWith('/setup'));
  });

  it('joins by the link that the person opened, and names no address when the invite gives none', async () => {
    const token = 'T'.repeat(43);
    render(<JoinChoice email={EMAIL} invites={[{ ...NINA, inviterEmail: null }]} own={null} link={{ id: NINA.id, token }} />);
    expect(screen.getByText(/invited pam@example.org to/).textContent).toBe('Nina Example invited pam@example.org to Example Shop.');
    await press('Join Example Shop');
    expect(sent).toEqual([{ url: '/api/join', body: { invite: token, replaceOwn: false } }]);
  });

  it('makes an own workspace on the word of the person', async () => {
    answer.body = { to: '/setup' };
    render(<JoinChoice email={EMAIL} invites={[NINA]} own={null} />);
    await press('Make my own workspace');
    expect(sent).toEqual([{ url: '/api/join/own', body: {} }]);
    await waitFor(() => expect(went).toHaveBeenCalledWith('/setup'));
  });

  it('joins with one click, also when an empty workspace of their own goes with it', async () => {
    render(<JoinChoice email={EMAIL} invites={[NINA]} own={{ state: 'empty' }} />);
    expect(screen.queryByRole('button', { name: 'Make my own workspace' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Open my workspace' })).toBeTruthy();
    await press('Join Example Shop');
    expect(sent).toEqual([{ url: '/api/join', body: { inviteId: NINA.id, replaceOwn: true } }]);
  });

  it('says what a used workspace holds, that nothing was changed, and what to do; it offers no join', () => {
    render(<JoinChoice email={EMAIL} invites={[NINA]} own={{ state: 'used', uses: ['key', 'chat'], free: true }} />);
    expect(screen.getByText(/Your own workspace has an API key and chats in it/).textContent).toContain('Nothing was changed');
    expect(screen.getByText(/Ask Nina Example to invite another email address of yours/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Join/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Open my workspace' })).toBeTruthy();
    expect(screen.getByText(/Or delete your own workspace in Settings/)).toBeTruthy();
    cleanup();
    // Not the one that their sign-up made: it may be shared, or not theirs to delete.
    render(<JoinChoice email={EMAIL} invites={[NINA]} own={{ state: 'used', uses: ['key'], free: false }} />);
    expect(screen.queryByText(/delete your own workspace/)).toBeNull();
  });

  it.each(['member', 'suspended', 'unknown'] as const)('offers no join to a person whose workspace is %s, and says why', (state) => {
    render(<JoinChoice email={EMAIL} invites={[NINA]} own={{ state }} />);
    expect(screen.getByText(/[Nn]othing was changed/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Join/ })).toBeNull();
  });

  it('shows the words of a refusal, and lets the person choose again', async () => {
    answer = { status: 409, body: { error: 'Madison has no free workspace now. You are on the waitlist.' } };
    render(<JoinChoice email={EMAIL} invites={[NINA]} own={null} />);
    await press('Make my own workspace');
    expect(await screen.findByText(/You are on the waitlist/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Join Example Shop' }) as HTMLButtonElement).disabled).toBe(false);
    expect(went).not.toHaveBeenCalled();
  });

  it('is in plain words when nothing answers, or only the page of a proxy does, and lets the person choose again', async () => {
    const answers = [() => Promise.reject(new TypeError('Failed to fetch')), async () => new Response('<h1>502</h1>', { status: 502 })];
    for (const answered of answers) {
      vi.stubGlobal('fetch', answered);
      render(<JoinChoice email={EMAIL} invites={[NINA]} own={null} />);
      await press('Join Example Shop');
      expect(await screen.findByText(/look before you try again\.$/)).toBeTruthy();
      expect(screen.queryByText(/Failed to fetch|502/)).toBeNull();
      expect((screen.getByRole('button', { name: 'Join Example Shop' }) as HTMLButtonElement).disabled).toBe(false);
      cleanup();
    }
  });

  it('is no dead end when the invite is gone, or for the wrong account', async () => {
    render(<JoinChoice email={EMAIL} invites={[]} own={null} link={{ id: NINA.id, token: 'T'.repeat(43) }} />);
    expect(screen.getByRole('heading', { name: 'No invite waits for you' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Make my own workspace' })).toBeTruthy();
    // An unsent message of the chat is not for the next person of this browser.
    sessionStorage.setItem('madison-draft', 'A question of the person before');
    await press('Use another account');
    expect(h.signOut).toHaveBeenCalled();
    await waitFor(() => expect(went).toHaveBeenCalledWith('/'));
    expect(sessionStorage.getItem('madison-draft')).toBeNull();
  });

  it('does not say that the invite is gone to a person who came back without its link: it can be open', () => {
    render(<JoinChoice email={EMAIL} invites={[]} own={null} />);
    expect(screen.getByRole('heading', { name: 'Open the link of your invite' })).toBeTruthy();
    expect(screen.queryByText(/canceled|expired/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Make my own workspace' })).toBeTruthy();
  });

  it('says that the logout for another account failed, and stays: the session may still be open', async () => {
    h.signOut.mockRejectedValueOnce(new Error('offline'));
    render(<JoinChoice email={EMAIL} invites={[]} own={null} />);
    await press('Use another account');
    expect(await screen.findByText('Madison could not log you out. Try again.')).toBeTruthy();
    expect(went).not.toHaveBeenCalled();
    await press('Use another account');
    await waitFor(() => expect(went).toHaveBeenCalledWith('/'));
  });
});
