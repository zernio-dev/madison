// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { DrawerBody, DrawerShell } from '../drawer-shell';
import { toast } from '../sonner';

afterEach(() => {
  toast.dismiss();
  cleanup();
});

const shown = () => toast.getToasts().map((notice) => ('title' in notice ? notice.title : null));
const drawer = (open: boolean) => (
  <DrawerShell open={open} onOpenChange={() => undefined} title="Drawer">
    <DrawerBody>
      <p>Text</p>
    </DrawerBody>
  </DrawerShell>
);

describe('a drawer that opens', () => {
  it('closes the green notices that would cover its top, and keeps a failure and an Undo', async () => {
    const { rerender } = render(drawer(false));
    toast.success('Rule saved, paused');
    toast.error('Not saved');
    toast.success('Imported', { action: { label: 'Undo', onClick: () => undefined } });
    expect(shown()).toEqual(expect.arrayContaining(['Rule saved, paused', 'Not saved', 'Imported']));
    rerender(drawer(true));
    expect(await screen.findByRole('dialog', { name: 'Drawer' })).toBeTruthy();
    await waitFor(() => expect(shown()).not.toContain('Rule saved, paused'));
    expect(shown()).toEqual(expect.arrayContaining(['Not saved', 'Imported']));
    // A notice of an action in the open drawer stays.
    toast.success('Restored');
    rerender(drawer(true));
    expect(shown()).toContain('Restored');
  });
});
