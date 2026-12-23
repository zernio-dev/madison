// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { MADISON_QUERY_KEY } from '../paged-list';
import { Composer } from './Composer';
import { keepDraft, leaveWhenSignedOut } from '@/libs/auth/signed-out';
import { readDraft, readSelection } from './token-field-dom';

// The server's page shows the message box before the browser has the page's code. What a person types in that time is only in
// the DOM: React must take it over, not clear it.

let root: Root | null = null;
let container: HTMLElement;
const onSend = vi.fn(async () => true);
const recovered = vi.fn();

const CATALOG = {
  commands: [{ name: 'chart', kind: 'tool', title: 'Chart', description: '', hint: null, group: 'Tools' }],
  references: [],
};
function newClient() {
  const client = new QueryClient();
  // The key `use-catalog-menu.ts` reads the catalog under.
  client.setQueryData([...MADISON_QUERY_KEY, 'chat', 'catalog'], CATALOG);
  return client;
}

const page = (seed: { token: string; text: string } | null = null, client = newClient()) => (
  <QueryClientProvider client={client}>
    <Composer
      busy={false}
      planMode={false}
      model={null}
      mcpServers={[]}
      customTools={[]}
      seed={seed}
      onSend={onSend}
      onPlanMode={vi.fn()}
      onInterrupt={vi.fn()}
    />
  </QueryClientProvider>
);

const box = () => screen.getByRole('textbox', { name: 'Message Madison' });
const send = () => screen.getByRole('button', { name: 'Send' });

/** As the browser puts typed text in an editable element that no code looks after yet. */
function typeBeforeReady(text: string) {
  const typed = document.createTextNode(text);
  box().focus();
  box().append(typed);
  document.getSelection()?.collapse(typed, text.length);
}

const ready = (seed: { token: string; text: string } | null = null) =>
  act(async () => {
    root = hydrateRoot(container, page(seed), { onRecoverableError: recovered });
  });

beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'));
  container.innerHTML = renderToString(page());
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container.remove();
  vi.clearAllMocks();
});

it('keeps text typed before the page is ready, with the caret where it was, and Send sends it', async () => {
  const before = box();
  typeBeforeReady('Hello Madison');
  await ready();
  expect(recovered).not.toHaveBeenCalled();
  expect(box()).toBe(before);
  expect(readDraft(box()).text).toBe('Hello Madison');
  expect(readSelection(box())?.focus).toBe('Hello Madison'.length);
  await waitFor(() => expect((send() as HTMLButtonElement).disabled).toBe(false));
  const user = userEvent.setup();
  await user.keyboard(', hi');
  expect(readDraft(box()).text).toBe('Hello Madison, hi');
  await user.click(send());
  await waitFor(() => expect(onSend).toHaveBeenCalledWith({ text: 'Hello Madison, hi', images: [] }));
  await waitFor(() => expect(readDraft(box()).text).toBe(''));
});

it('puts text typed before the page is ready after the text of an Ask Madison, and Send sends both', async () => {
  typeBeforeReady('why did it stop?');
  await ready({ token: 'a', text: '@campaign/1 ' });
  expect(recovered).not.toHaveBeenCalled();
  expect(readDraft(box()).text).toBe('@campaign/1 why did it stop?');
  await userEvent.setup().click(send());
  await waitFor(() => expect(onSend).toHaveBeenCalledWith({ text: '@campaign/1 why did it stop?', images: [] }));
});

it('turns Send on for an Ask Madison on a full page load, when nothing was typed', async () => {
  await ready({ token: 'a', text: '@campaign/1 ' });
  expect(readDraft(box()).text).toBe('@campaign/1 ');
  expect((send() as HTMLButtonElement).disabled).toBe(false);
  // The class of the grey hint belongs to an empty value.
  expect(box().className).not.toContain('before:content-[attr(aria-placeholder)]');
});

it('keeps the draft of an ended session and puts the text typed before the page is ready after it', async () => {
  vi.stubGlobal('location', { ...window.location, assign: vi.fn() });
  leaveWhenSignedOut(new Response(null, { status: 401 }));
  keepDraft('A long question kept');
  vi.unstubAllGlobals();
  typeBeforeReady('hi');
  await ready();
  expect(readDraft(box()).text).toBe('A long question kept hi');
});

it.each([
  ['some text', 'Show a '],
  ['nothing', ''],
])('opens the command menu after %s was typed before the page is ready', async (_, early) => {
  typeBeforeReady(early);
  await ready();
  expect(screen.queryByRole('listbox')).toBeNull();
  await userEvent.setup().keyboard('/');
  expect((await screen.findByRole('option', { name: /chart/i })).textContent).toContain('chart');
});

it('is empty, with Send off, when nothing was typed', async () => {
  await ready();
  expect(recovered).not.toHaveBeenCalled();
  expect(readDraft(box()).text).toBe('');
  expect((send() as HTMLButtonElement).disabled).toBe(true);
});
