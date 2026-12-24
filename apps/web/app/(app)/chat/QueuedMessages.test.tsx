// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { QueuedMessages } from './QueuedMessages';
import type { QueuedMessage } from './message-queue';

const SESSION_ID = '65f0000000000000000000ab';
const queued = (id: string, text: string): QueuedMessage => ({ id, sessionId: SESSION_ID, draft: { text, images: [] } });
const MESSAGES = [queued('a', 'First'), queued('b', 'Second'), queued('c', 'Third')];

describe('QueuedMessages', () => {
  it('shows nothing when no message waits', () => {
    const { container } = render(<QueuedMessages messages={[]} refusedId={null} onRetry={vi.fn()} onRemove={vi.fn()} />);
    expect(container.innerHTML).toBe('');
  });
  it('lists the waiting messages in the order they will go, each removable', () => {
    const onRemove = vi.fn();
    render(<QueuedMessages messages={MESSAGES} refusedId={null} onRetry={vi.fn()} onRemove={onRemove} />);
    expect(screen.getByText('3 messages send in order when Madison finishes')).toBeTruthy();
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['1First', '2Second', '3Third']);
    fireEvent.click(screen.getByRole('button', { name: 'Remove queued message 2' }));
    expect(onRemove).toHaveBeenCalledWith('b');
    expect(screen.queryByText('Not sent')).toBeNull();
  });
  it('marks a refused message and lets it be sent again', () => {
    const onRetry = vi.fn();
    render(<QueuedMessages messages={MESSAGES} refusedId="a" onRetry={onRetry} onRemove={vi.fn()} />);
    expect(screen.getByText('Not sent')).toBeTruthy();
    expect(screen.getByText('3 messages wait')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send again' }));
    expect(onRetry).toHaveBeenCalled();
  });
});
