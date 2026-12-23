// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Composer } from './Composer';
import { readDraft } from './token-field-dom';

afterEach(cleanup);

describe('Composer seed', () => {
  it('a new "Ask Madison to change this" replaces the older draft, also an edited one, and the two are never joined', async () => {
    const client = new QueryClient();
    const show = (seed: { token: string; text: string }) => (
      <QueryClientProvider client={client}>
        <Composer
          busy={false}
          planMode={false}
          model={null}
          mcpServers={[]}
          customTools={[]}
          seed={seed}
          onSend={vi.fn(async () => true)}
          onPlanMode={vi.fn()}
          onInterrupt={vi.fn()}
        />
      </QueryClientProvider>
    );
    const draft = () => readDraft(screen.getByRole('textbox')).text;
    const first = 'Please change the staged change "Update campaign" on the campaign "Search - Brand".';
    const second = 'Please change the staged change "Create ad set" on the ad set "Prospecting".';
    const { rerender } = render(show({ token: 'a', text: first }));
    expect(draft()).toBe(first);
    rerender(show({ token: 'b', text: second }));
    expect(draft()).toBe(second);
    // The person edits the draft, then asks the same again: the new ask replaces the edit.
    await userEvent.setup().type(screen.getByRole('textbox'), ' And the bid too.');
    expect(draft()).toBe(`${second} And the bid too.`);
    rerender(show({ token: 'c', text: second }));
    expect(draft()).toBe(second);
  });
});

describe('Composer told to send', () => {
  const show = (sendNow: string | null, onSend: (draft: { text: string; images: File[] }) => Promise<boolean>) => (
    <QueryClientProvider client={new QueryClient()}>
      <Composer
        busy={false}
        planMode={false}
        model={null}
        mcpServers={[]}
        customTools={[]}
        sendNow={sendNow}
        onSend={onSend}
        onInterrupt={vi.fn()}
      />
    </QueryClientProvider>
  );
  const box = () => screen.getByRole('textbox');

  it('sends the message that was refused, once for each time', async () => {
    const onSend = vi.fn(async () => false);
    const { rerender } = render(show(null, onSend));
    await userEvent.setup().type(box(), 'Check spend{Enter}');
    await waitFor(() => expect(readDraft(box()).text).toBe('Check spend'));
    expect(onSend).toHaveBeenCalledOnce();
    rerender(show('a', onSend));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(2));
    expect(onSend).toHaveBeenLastCalledWith({ text: 'Check spend', images: [] });
    // Refused again: the text is back in the box, and nothing goes by itself.
    await waitFor(() => expect(readDraft(box()).text).toBe('Check spend'));
    rerender(show('a', onSend));
    expect(onSend).toHaveBeenCalledTimes(2);
  });

  it('keeps the refused message before the words that were typed since, and leaves the send to the person', async () => {
    let refuse = (_: boolean) => {};
    const onSend = vi.fn(() => new Promise<boolean>((done) => (refuse = done)));
    const { rerender } = render(show(null, onSend));
    const user = userEvent.setup();
    await user.type(box(), 'Check spend{Enter}');
    await waitFor(() => expect(onSend).toHaveBeenCalledOnce());
    await user.type(box(), 'and cli');
    await act(async () => refuse(false));
    await waitFor(() => expect(readDraft(box()).text).toBe('Check spend and cli'));
    rerender(show('a', onSend));
    await act(() => new Promise((done) => setTimeout(done, 30)));
    expect(onSend).toHaveBeenCalledOnce();
  });
});

describe('Composer where there is no plan mode', () => {
  it('has no Plan button', () => {
    const show = (onPlanMode?: () => void) => (
      <QueryClientProvider client={new QueryClient()}>
        <Composer
          busy={false}
          planMode={false}
          model={null}
          mcpServers={[]}
          customTools={[]}
          onSend={vi.fn(async () => true)}
          onInterrupt={vi.fn()}
          onPlanMode={onPlanMode}
        />
      </QueryClientProvider>
    );
    const { rerender } = render(show(vi.fn()));
    expect(screen.getByRole('button', { name: 'Plan' })).toBeTruthy();
    rerender(show());
    expect(screen.queryByRole('button', { name: 'Plan' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Add assets' })).toBeTruthy();
  });
});

describe('Composer with files that a message does not take', () => {
  const file = (name: string, type: string, size = 3) => new File([new Uint8Array(size)], name, { type });
  const choose = async (...files: File[]) => {
    URL.createObjectURL = vi.fn(() => 'blob:fake');
    URL.revokeObjectURL = vi.fn();
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <Composer
          busy={false}
          planMode={false}
          model={null}
          mcpServers={[]}
          customTools={[]}
          onSend={vi.fn(async () => true)}
          onInterrupt={vi.fn()}
        />
      </QueryClientProvider>,
    );
    await userEvent.setup({ applyAccept: false }).upload(container.querySelector<HTMLInputElement>('input[type="file"]')!, files);
    return screen.queryByRole('alert')?.textContent ?? null;
  };
  const added = () => vi.mocked(URL.createObjectURL).mock.calls.map(([one]) => (one as File).name);

  it('adds the image and says why the other file is not there', async () => {
    expect(await choose(file('shoe.png', 'image/png'), file('plan.pdf', 'application/pdf'))).toMatch(/images only/);
    expect(added()).toEqual(['shoe.png']);
  });
  it('adds the small image and says why the large one is not there', async () => {
    expect(await choose(file('shoe.png', 'image/png'), file('large.png', 'image/png', 4 * 1024 * 1024 + 1))).toMatch(/at most 4 MB/);
    expect(added()).toEqual(['shoe.png']);
  });
  it('says nothing when each file is taken', async () => {
    expect(await choose(file('shoe.png', 'image/png'), file('hat.png', 'image/png'))).toBeNull();
    expect(added()).toEqual(['shoe.png', 'hat.png']);
  });
});
