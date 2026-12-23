// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useConfirm } from '@/components/ui/confirm-dialog';

import { AppProviders } from '../AppProviders';

const nav = vi.hoisted(() => ({ pathname: '/rules' }));
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname }));

afterEach(() => {
  nav.pathname = '/rules';
  cleanup();
  vi.restoreAllMocks();
});

/** A page outside the Ads tab that asks before it deletes, as list-view-parts.tsx and form-view.tsx do. */
function DeletesAfterAsking() {
  const confirm = useConfirm();
  const [answers, setAnswers] = useState<boolean[]>([]);
  return (
    <>
      <button
        type="button"
        onClick={async () => {
          const yes = await confirm({ title: 'Delete "Spend watch"?', confirmLabel: 'Delete rule' });
          setAnswers((current) => [...current, yes]);
        }}
      >
        Delete
      </button>
      <output aria-label="answers">{answers.join(',')}</output>
    </>
  );
}

describe('AppProviders', () => {
  it("gives every useConfirm() the app's dialog, never the browser's: Cancel and Escape confirm nothing, the button confirms", async () => {
    const native = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(
      <AppProviders>
        <DeletesAfterAsking />
      </AppProviders>,
    );
    const answers = () => screen.getByLabelText('answers').textContent;
    const ask = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText('Delete "Spend watch"?')).toBeTruthy();
      return dialog;
    };

    fireEvent.click(within(await ask()).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(answers()).toBe('false'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.keyDown(await ask(), { key: 'Escape' });
    await waitFor(() => expect(answers()).toBe('false,false'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(within(await ask()).getByRole('button', { name: 'Delete rule' }));
    await waitFor(() => expect(answers()).toBe('false,false,true'));
    expect(native).not.toHaveBeenCalled();
  });

  it('answers an open confirm "no" when the person goes to another page, and closes it there', async () => {
    const view = () => (
      <AppProviders>
        <DeletesAfterAsking />
      </AppProviders>
    );
    const page = render(view());
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    // Back in the browser: the layout stays, the path changes.
    nav.pathname = '/chat';
    page.rerender(view());
    await waitFor(() => expect(screen.getByLabelText('answers').textContent).toBe('false'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
