// @vitest-environment jsdom
import { useState, type KeyboardEvent } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ChatCatalog } from '@madison/core/madison';
import { MADISON_QUERY_KEY } from '../paged-list';
import { TokenField } from './TokenField';
import { readDraft, readSelection } from './token-field-dom';
import type { MenuField } from './use-catalog-menu';

const ALERT = '65f1a2b3c3d4e5f6a7b8c9d0';
const CATALOG: ChatCatalog = {
  commands: [
    { name: 'chart', kind: 'tool', title: 'Chart', description: '', hint: null, group: 'Tools' },
    { name: 'charts', kind: 'tool', title: 'Charts', description: '', hint: null, group: 'Tools' },
    { name: 'keyword-audit', kind: 'skill', title: 'Keyword audit', description: '', hint: null, group: 'Analyse' },
  ],
  references: [
    { ref: 'products/gravel-bikes', kind: 'product', title: 'Gravel bikes', description: '', group: 'Products', mediaType: null },
    { ref: `alert/${ALERT}`, kind: 'alert', title: 'Bike bags is overspending', description: '', group: 'Alerts', mediaType: null },
  ],
};
// The key `use-catalog-menu.ts` reads the catalog under.
const CATALOG_KEY = [...MADISON_QUERY_KEY, 'chat', 'catalog'];

interface Shown {
  catalog?: ChatCatalog | null;
  value?: string;
  disabled?: boolean;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  onPasteFiles?: (files: File[]) => void;
}

function show({ catalog = CATALOG, value = '', ...props }: Shown = {}) {
  const client = new QueryClient();
  if (catalog) client.setQueryData(CATALOG_KEY, catalog);
  const changes = vi.fn<(value: string) => void>();
  const carets = vi.fn<(draft: { text: string; caret: number; afterPill: boolean }) => void>();
  const handle: { current: MenuField | null; set: (value: string) => void } = { current: null, set: () => {} };
  function Form() {
    const [text, setText] = useState(value);
    handle.set = setText;
    return (
      <>
        <label htmlFor="prompt">Prompt</label>
        <TokenField
          {...props}
          ref={(field) => {
            handle.current = field;
          }}
          id="prompt"
          placeholder="What should Madison do?"
          value={text}
          onValueChange={(next) => {
            changes(next);
            setText(next);
          }}
          onCaretChange={carets}
        />
        <button type="button">Elsewhere</button>
      </>
    );
  }
  render(
    <QueryClientProvider client={client}>
      <Form />
    </QueryClientProvider>,
  );
  return { client, changes, carets, handle };
}

const field = () => screen.getByRole('textbox', { name: 'Prompt' });
const text = () => readDraft(field()).text;
const pills = () => [...field().querySelectorAll('[data-token]')].map((host) => host.textContent);
const caret = () => readSelection(field())?.focus;
/** Shows the field, puts the caret at `at` (the end when left out) and hands back a user to type with. */
function editing({ at, ...shown }: Shown & { at?: number } = {}) {
  const made = show(shown);
  act(() => {
    made.handle.current?.focus();
    made.handle.current?.setCaret(at ?? text().length);
  });
  return { ...made, user: userEvent.setup() };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('TokenField value', () => {
  it('shows the tokens of the value it is given as pills, a command as it is typed and a reference by its title, each titled with its raw token', () => {
    show({ value: `/keyword-audit for @products/gravel-bikes and @alert/${ALERT}` });

    expect(pills()).toEqual(['/keyword-audit', 'Gravel bikes', 'Bike bags is overspending']);
    expect([...field().querySelectorAll('[data-token] > [title]')].map((chip) => chip.getAttribute('title'))).toEqual([
      '/keyword-audit',
      '@products/gravel-bikes',
      `@alert/${ALERT}`,
    ]);
    expect(text()).toBe(`/keyword-audit for @products/gravel-bikes and @alert/${ALERT}`);
  });

  it('names a record the catalog does not list by its kind and the start of its id, and leaves what is no token as text', () => {
    show({ value: 'see @signal/65f0000000000000000000b7, not /etc/hosts or mia@example.com' });

    expect(pills()).toEqual(['Signal 65f00000']);
    expect(field().textContent).toBe('see Signal 65f00000, not /etc/hosts or mia@example.com');
  });

  it('shows tokens as text until the catalog has arrived, then as pills, without changing the value', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise(() => {})),
    );
    const { client, changes } = show({ catalog: null, value: '/keyword-audit for @products/gravel-bikes' });
    expect(pills()).toEqual([]);

    client.setQueryData(CATALOG_KEY, CATALOG);

    await waitFor(() => expect(pills()).toEqual(['/keyword-audit', 'Gravel bikes']));
    expect(changes).not.toHaveBeenCalled();
  });

  it('follows a value set from outside, and puts the caret at its end when it has the focus', () => {
    const { handle } = editing({ value: 'draft' });

    act(() => handle.set('/charts and @products/gravel-bikes'));

    expect(text()).toBe('/charts and @products/gravel-bikes');
    expect(pills()).toEqual(['/charts', 'Gravel bikes']);
    expect(caret()).toBe(34);
  });

  it('is a multi-line textbox named by its label, with its placeholder, and takes the focus on a click on the label', async () => {
    show();

    expect(field().getAttribute('aria-multiline')).toBe('true');
    expect(field().getAttribute('aria-placeholder')).toBe('What should Madison do?');
    await userEvent.setup().click(screen.getByText('Prompt'));
    expect(document.activeElement).toBe(field());
  });

  it('cannot be edited or focused by Tab while disabled', () => {
    show({ disabled: true, value: '/charts' });

    expect(field().getAttribute('contenteditable')).toBe('false');
    expect(field().getAttribute('aria-disabled')).toBe('true');
    expect(field().tabIndex).toBe(-1);
    expect(pills()).toEqual(['/charts']);
  });
});

describe('TokenField typing', () => {
  it('reports every keystroke as the plain string', async () => {
    const { user, changes } = editing();

    await user.keyboard('hi @x');

    expect(changes.mock.calls.map(([value]) => value)).toEqual(['h', 'hi', 'hi ', 'hi @', 'hi @x']);
    expect(text()).toBe('hi @x');
  });

  it('keeps a command as text while it is being typed, so a longer name can follow, and makes it a pill at the space', async () => {
    const { user } = editing();

    await user.keyboard('/chart');
    expect(pills()).toEqual([]);
    await user.keyboard('s');
    expect(pills()).toEqual([]);
    await user.keyboard(' ');

    expect(pills()).toEqual(['/charts']);
    expect([text(), caret()]).toEqual(['/charts ', 8]);
    await user.keyboard('now');
    expect([text(), caret()]).toEqual(['/charts now', 11]);
  });

  it('makes a reference typed in full a pill at the space, and the token being typed a pill when the field is left', async () => {
    const { user } = editing();

    await user.keyboard('ask @products/gravel-bikes ');
    expect(pills()).toEqual(['Gravel bikes']);

    await user.keyboard('{Enter}/chart');
    expect(pills()).toEqual(['Gravel bikes']);
    await user.click(screen.getByRole('button', { name: 'Elsewhere' }));
    expect(pills()).toEqual(['Gravel bikes', '/chart']);
    expect(text()).toBe('ask @products/gravel-bikes \n/chart');
  });

  it('turns a pill back into text when a letter is typed against it: the value then holds one longer name', async () => {
    const { user } = editing({ value: '/chart' });
    expect(pills()).toEqual(['/chart']);

    await user.keyboard('s');
    expect([text(), pills(), caret()]).toEqual(['/charts', [], 7]);

    await user.keyboard(' ');
    expect(pills()).toEqual(['/charts']);
  });

  it('says where the caret is after every change, and whether it stands right after a pill', async () => {
    const { user, carets } = editing({ value: 'a @products/gravel-bikes ' });

    await user.keyboard('b');
    expect(carets).toHaveBeenLastCalledWith({ text: 'a @products/gravel-bikes b', caret: 26, afterPill: false });
    await user.keyboard('{Backspace}{Backspace}');
    expect(carets).toHaveBeenLastCalledWith({ text: 'a @products/gravel-bikes', caret: 24, afterPill: true });
  });
});

describe('TokenField keys', () => {
  it('removes the whole pill on Backspace right after it and on Delete right before it', async () => {
    const { user, changes } = editing({ value: 'a @products/gravel-bikes b', at: 24 });

    await user.keyboard('{Backspace}');
    expect([text(), pills(), caret()]).toEqual(['a  b', [], 2]);
    expect(changes).toHaveBeenLastCalledWith('a  b');

    cleanup();
    const again = editing({ value: 'a @products/gravel-bikes b', at: 2 });
    await again.user.keyboard('{Delete}');
    expect([text(), pills(), caret()]).toEqual(['a  b', [], 2]);
  });

  it('deletes one character where there is no pill', async () => {
    const { user } = editing({ value: 'a @products/gravel-bikes b' });

    await user.keyboard('{Backspace}');
    expect([text(), pills()]).toEqual(['a @products/gravel-bikes ', ['Gravel bikes']]);
  });

  it('steps over a pill as one unit with the arrow keys', async () => {
    const { user } = editing({ value: 'a @products/gravel-bikes b', at: 24 });

    await user.keyboard('{ArrowLeft}');
    expect(caret()).toBe(2);
    await user.keyboard('{ArrowRight}');
    expect(caret()).toBe(24);
  });

  it('starts a new line on Enter and types on from there', async () => {
    const { user } = editing({ value: '/charts ' });

    await user.keyboard('{Enter}more');

    expect([text(), pills(), caret()]).toEqual(['/charts \nmore', ['/charts'], 13]);
  });

  it('replaces a selection that holds a pill, on Backspace and on Enter', async () => {
    const { user } = editing({ value: 'a @products/gravel-bikes b' });
    act(() => document.getSelection()?.setBaseAndExtent(field().firstChild as Node, 1, field().childNodes[2], 1));

    await user.keyboard('{Backspace}');
    expect([text(), pills(), caret()]).toEqual(['ab', [], 1]);

    act(() => document.getSelection()?.setBaseAndExtent(field().firstChild as Node, 0, field().firstChild as Node, 1));
    await user.keyboard('{Enter}');
    expect([text(), caret()]).toEqual(['\nb', 1]);
  });

  it('gives a key to its owner first and does nothing with one the owner took', async () => {
    const taken: string[] = [];
    const { user } = editing({
      value: 'a @products/gravel-bikes',
      onKeyDown: (event) => {
        taken.push(event.key);
        if (event.key === 'Enter' || event.key === 'Backspace') event.preventDefault();
      },
    });

    await user.keyboard('{Enter}{Backspace}b');

    expect(taken).toEqual(['Enter', 'Backspace', 'b']);
    expect([text(), pills()]).toEqual(['a @products/gravel-bikesb', []]);
  });

  it('keeps an empty field as it is on Backspace', async () => {
    const { user, changes } = editing();

    await user.keyboard('{Backspace}{Delete}');

    expect(text()).toBe('');
    expect(changes).not.toHaveBeenCalled();
    await user.keyboard('a');
    expect(text()).toBe('a');
  });

  it('goes back one burst of typing on Ctrl+Z and forward again on Ctrl+Shift+Z', async () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const { user } = editing();

    await user.keyboard('/charts ');
    now += 5_000;
    await user.keyboard('for');
    now += 5_000;
    await user.keyboard(' May');
    expect(text()).toBe('/charts for May');

    await user.keyboard('{Control>}z{/Control}');
    expect([text(), pills()]).toEqual(['/charts for', ['/charts']]);
    await user.keyboard('{Control>}z{/Control}');
    expect(text()).toBe('/charts ');
    await user.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
    expect([text(), caret()]).toEqual(['/charts for', 11]);
    await user.keyboard('{Control>}z{/Control}{Control>}z{/Control}{Control>}z{/Control}');
    expect(text()).toBe('');
  });

  it('undoes a value set from outside as one step', async () => {
    const { user, handle } = editing({ value: 'mine' });

    act(() => handle.set('mine and @products/gravel-bikes '));
    await user.keyboard('{Control>}z{/Control}');

    expect([text(), pills()]).toEqual(['mine', []]);
  });
});

describe('TokenField clipboard', () => {
  it('copies and cuts the raw string, tokens included', async () => {
    const { user } = editing({ value: 'a @products/gravel-bikes b' });
    act(() => document.getSelection()?.setBaseAndExtent(field().firstChild as Node, 1, field().childNodes[2], 1));

    const copied = await user.copy();
    expect(copied?.getData('text/plain')).toBe(' @products/gravel-bikes ');
    expect(text()).toBe('a @products/gravel-bikes b');

    const cut = await user.cut();
    expect(cut?.getData('text/plain')).toBe(' @products/gravel-bikes ');
    expect([text(), pills(), caret()]).toEqual(['ab', [], 1]);
  });

  it('pastes plain text over the selection, its tokens as pills, also one the paste ends in', async () => {
    const { user } = editing({ value: 'ask ' });

    await user.paste(`about\r\n/keyword-audit for @alert/${ALERT}`);

    expect(text()).toBe(`ask about\n/keyword-audit for @alert/${ALERT}`);
    expect(pills()).toEqual(['/keyword-audit', 'Bike bags is overspending']);
    expect(caret()).toBe(text().length);
  });

  /** A paste with this text and these files, as the browser gives it. */
  const pasteWith = ({ text: plain, files }: { text: string; files: File[] }) =>
    fireEvent.paste(field(), {
      clipboardData: {
        items: [{ kind: 'string', getAsFile: () => null }, ...files.map((file) => ({ kind: 'file', getAsFile: () => file }))],
        getData: () => plain,
      },
    });
  const png = (name: string) => new File(['x'], name, { type: 'image/png' });

  it.each([
    ['no text', ''],
    ['its name', 'shot.png'],
    ['its path', '/home/mia/My pictures/shot.png\n'],
    ['its Windows path', 'C:\\Users\\mia\\shot.png'],
  ])('hands a pasted file that comes with %s to its owner, and pastes nothing', (_what, plain) => {
    const onPasteFiles = vi.fn();
    editing({ value: 'ask ', onPasteFiles });
    const image = png('shot.png');

    pasteWith({ text: plain, files: [image] });

    expect(onPasteFiles).toHaveBeenCalledWith([image]);
    expect(text()).toBe('ask ');
  });

  it('hands over several files that come with their names', () => {
    const onPasteFiles = vi.fn();
    editing({ value: '', onPasteFiles });
    const files = [png('a.png'), png('b.png')];

    pasteWith({ text: 'a.png\rb.png', files });

    expect(onPasteFiles).toHaveBeenCalledWith(files);
  });

  it('pastes the text of cells that come with a picture of them, and not the picture', () => {
    const onPasteFiles = vi.fn();
    editing({ value: 'ask ', onPasteFiles });

    pasteWith({ text: 'Campaign\tSpend\r\nSummer Sale\t340\r\n', files: [png('image.png')] });

    expect(text()).toBe('ask Campaign\tSpend\nSummer Sale\t340\n');
    expect(onPasteFiles).not.toHaveBeenCalled();
  });
});

describe('TokenField handle', () => {
  it('puts the caret at an offset of the string, at the end for one past it, and says what it contains', () => {
    const { handle } = show({ value: 'a @products/gravel-bikes b' });

    act(() => {
      handle.current?.focus();
      handle.current?.setCaret(24);
    });
    expect(document.activeElement).toBe(field());
    expect(caret()).toBe(24);

    act(() => handle.current?.setCaret(Number.POSITIVE_INFINITY));
    expect(caret()).toBe(26);
    expect(handle.current?.contains(field().querySelector('[data-token]') as Node)).toBe(true);
    expect(handle.current?.contains(screen.getByRole('button', { name: 'Elsewhere' }))).toBe(false);
  });
});
