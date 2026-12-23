// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MessageEditor } from './MessageEditor';

afterEach(cleanup);

const field = () => screen.getByRole('textbox', { name: 'Message text' }) as HTMLTextAreaElement;
const saveButton = () => screen.getByRole('button', { name: 'Save and send' }) as HTMLButtonElement;

describe('MessageEditor', () => {
  it('opens with the sent text, says what saving removes, and sends the new text', async () => {
    const onSave = vi.fn(async () => true);
    render(<MessageEditor text="Check spend" imageCount={0} onCancel={vi.fn()} onSave={onSave} />);
    expect(field().value).toBe('Check spend');
    expect(screen.getByText(/removes this message and every message below it/)).toBeTruthy();
    fireEvent.change(field(), { target: { value: '  Check Meta spend  ' } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(onSave).toHaveBeenCalledWith('Check Meta spend'));
  });
  it('stays open with the text as typed when the chat could not go back', async () => {
    const onSave = vi.fn(async () => false);
    render(<MessageEditor text="Check spend" imageCount={0} onCancel={vi.fn()} onSave={onSave} />);
    fireEvent.change(field(), { target: { value: 'Check Meta spend' } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    expect(field().value).toBe('Check Meta spend');
  });
  it('cannot save empty text, and cancels on the button or Escape', () => {
    const onCancel = vi.fn();
    render(<MessageEditor text="Check spend" imageCount={0} onCancel={onCancel} onSave={vi.fn(async () => true)} />);
    fireEvent.change(field(), { target: { value: '   ' } });
    expect(saveButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(2);
  });
  it('says the images of the message are not sent again', () => {
    render(<MessageEditor text="" imageCount={2} onCancel={vi.fn()} onSave={vi.fn(async () => true)} />);
    expect(screen.getByText(/Its images are not sent again/)).toBeTruthy();
  });
});
