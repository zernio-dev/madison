// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ChatView } from './ChatView';

// The `?ask=` handoff from "Ask Madison" to the chat.
const search = vi.hoisted(() => ({ current: '' }));

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(search.current) }));
vi.mock('./MadisonChat', () => ({
  MadisonChat: (props: { ask: { title: string; text: string } | null; onAskStarted: () => void; ofSetup: boolean }) => (
    <>
      {props.ofSetup ? <p>of the set-up</p> : null}
      <p>chat view{props.ask ? `: ${props.ask.title}` : ''}</p>
      <button type="button" onClick={props.onAskStarted}>
        started
      </button>
    </>
  ),
}));

const show = (query: string) => {
  search.current = query;
  render(<ChatView userId="user-1" />);
};

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

describe('ChatView', () => {
  it('tells the chat that it is the one of the set-up', () => {
    search.current = '';
    const { rerender } = render(<ChatView userId="user-1" />);
    expect(screen.queryByText('of the set-up')).toBeNull();
    rerender(<ChatView userId="user-1" ofSetup />);
    expect(screen.getByText('of the set-up')).toBeTruthy();
  });

  it('shows the chat with no ask', () => {
    show('');
    expect(screen.getByText('chat view')).toBeTruthy();
  });

  it('hands the chat what Ask Madison stored, and forgets it and drops the token once the chat started', async () => {
    sessionStorage.setItem('madison-ask:t1', JSON.stringify({ title: 'Overspending', text: 'About your alert' }));
    window.history.replaceState(null, '', '/chat?ask=t1');
    show('ask=t1');

    expect(screen.getByText('chat view: Overspending')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'started' }));
    expect(sessionStorage.getItem('madison-ask:t1')).toBeNull();
    expect(`${window.location.pathname}${window.location.search}`).toBe('/chat');
  });

  it('drops only the token in place, keeping the conversation the chat already wrote', async () => {
    window.history.replaceState(null, '', '/chat?ask=t2&conversation=652f1c2e9b1e8a0012345678');
    show('ask=t2');

    await userEvent.click(screen.getByRole('button', { name: 'started' }));
    expect(`${window.location.pathname}${window.location.search}`).toBe('/chat?conversation=652f1c2e9b1e8a0012345678');
  });

  it('opens an empty chat for a token it no longer holds', () => {
    show('ask=gone');
    expect(screen.getByText('chat view')).toBeTruthy();
  });
});
