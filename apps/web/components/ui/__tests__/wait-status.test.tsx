// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { OpenSupportChat } from '@/components/shell/SupportChat';
import { WaitProblem } from '../wait-status';

const h = vi.hoisted(() => ({ chat: null as OpenSupportChat | null }));
vi.mock('@/components/shell/SupportChat', () => ({ useSupportChat: () => h.chat }));

afterEach(() => {
  cleanup();
  h.chat = null;
});

describe('the way on of a wait that failed', () => {
  const buttons = () => [...document.querySelectorAll('a, button')].map(({ textContent }) => textContent);
  const billing = { text: 'Open Zernio billing', href: 'https://zernio.com/dashboard/billing' };

  it('has Try again beside the page of Zernio, for after the person was there', () => {
    const again = vi.fn();
    const { rerender } = render(
      <WaitProblem onRetry={again} way={billing}>
        It needs a card.
      </WaitProblem>,
    );
    expect(buttons()).toEqual(['Open Zernio billing', 'Try again']);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(again).toHaveBeenCalledOnce();
    // The row has its own Try again.
    rerender(<WaitProblem way={billing}>It needs a card.</WaitProblem>);
    expect(buttons()).toEqual(['Open Zernio billing']);
  });

  it('has only the page of Madison where the connection is made again', () => {
    render(
      <WaitProblem onRetry={vi.fn()} way={{ text: 'Open Settings', href: '/settings' }}>
        The connection ended.
      </WaitProblem>,
    );
    expect(buttons()).toEqual(['Open Settings']);
  });
});

describe('Contact support of a wait that failed', () => {
  it('is a link to the support page where there is no chat', () => {
    render(<WaitProblem>It failed.</WaitProblem>);
    expect(screen.getByRole('link', { name: 'Contact support' }).getAttribute('href')).toBe('https://zernio.com/support');
  });

  it('leaves the dialog, then opens the chat with the id of the error and not its text', () => {
    const order: string[] = [];
    const chat = vi.fn<OpenSupportChat>(() => void order.push('chat'));
    h.chat = chat;
    render(<WaitProblem leave={() => order.push('leave')}>Madison could not save it. (Error ID: ABCD2345)</WaitProblem>);
    fireEvent.click(screen.getByRole('button', { name: 'Contact support' }));
    expect(order).toEqual(['leave', 'chat']);
    expect(chat).toHaveBeenCalledExactlyOnceWith({ errorId: 'ABCD2345' });
  });

  it('gives no id when the text has none', () => {
    const chat = vi.fn<OpenSupportChat>();
    h.chat = chat;
    render(<WaitProblem>The login was not finished.</WaitProblem>);
    fireEvent.click(screen.getByRole('button', { name: 'Contact support' }));
    expect(chat).toHaveBeenCalledExactlyOnceWith({ errorId: undefined });
  });
});
