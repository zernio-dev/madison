// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ chat: null as (() => void) | null }));
vi.mock('@/components/shell/SupportChat', () => ({ useSupportChat: () => h.chat }));

import { ZERNIO_SUPPORT } from '@/libs/site-links';

import { TeamIsHere } from './TeamIsHere';

afterEach(() => {
  cleanup();
  h.chat = null;
  window.history.replaceState(null, '', '/');
});

describe('the block for a person whose team is here already', () => {
  it('has a title and two choices, and says nothing else: not who the team is', () => {
    render(<TeamIsHere />);
    expect(document.body.textContent).toBe('Your team already uses MadisonAsk for an inviteContinue with my own workspace');
  });

  it('asks for the invite in the support chat, or on the support page where there is no chat', () => {
    render(<TeamIsHere />);
    expect(screen.getByRole('link', { name: 'Ask for an invite' }).getAttribute('href')).toBe(ZERNIO_SUPPORT);
    cleanup();
    h.chat = vi.fn();
    render(<TeamIsHere />);
    fireEvent.click(screen.getByRole('button', { name: 'Ask for an invite' }));
    expect(h.chat).toHaveBeenCalledExactlyOnceWith();
    // The person may still go on with their own.
    expect(screen.getByRole('button', { name: 'Continue with my own workspace' })).toBeTruthy();
  });

  it('closes for good on the own workspace: the address that a reload opens has no mark of a new workspace', () => {
    window.history.replaceState(null, '', '/setup?welcome=new&zernio=stored&step=connect');
    render(<TeamIsHere />);
    fireEvent.click(screen.getByRole('button', { name: 'Continue with my own workspace' }));
    expect(screen.queryByRole('group')).toBeNull();
    expect(window.location.pathname + window.location.search).toBe('/setup?step=connect');
  });
});
