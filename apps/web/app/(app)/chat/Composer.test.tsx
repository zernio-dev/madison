// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MessageDraft } from './chat-api';
import { Composer } from './Composer';
import type { ModelButtonProps } from './ModelButton';
import { readDraft } from './token-field-dom';

afterEach(cleanup);

const MODEL: ModelButtonProps = {
  menu: {
    groups: [{ provider: 'claude', models: ['claude-opus-5-5'] }],
    current: { provider: 'claude', model: 'claude-opus-5-5' },
    chosen: false,
    defaults: {},
    connectable: [],
  },
  failed: false,
  answered: null,
  inChat: false,
  open: false,
  onOpenChange: vi.fn(),
  onChoose: vi.fn(),
  onNeedModel: vi.fn(),
  onConnect: vi.fn(),
  onRetry: vi.fn(),
};

describe('Composer seed', () => {
  it('a new "Ask Madison to change this" replaces the older draft, also an edited one, and the two are never joined', async () => {
    const client = new QueryClient();
    const show = (seed: { token: string; text: string }) => (
      <QueryClientProvider client={client}>
        <Composer
          busy={false}
          planMode={false}
          model={MODEL}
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
        model={MODEL}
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
          model={MODEL}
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
    expect(screen.getByRole('button', { name: 'Model: Opus 5.5' })).toBeTruthy();
  });
});

vi.mock('./chat-api', async (original) => ({
  ...(await original<object>()),
  startUpload: async () => ({ id: 'up-1', uploadUrl: 'https://storage.example.com/1' }),
  completeUpload: async () => {},
}));

/** Zernio's storage: each file waits there until `arrive`. */
const storage = { arrive: [] as (() => void)[] };
class FakeRequest {
  status = 200;
  upload = {};
  onload = () => {};
  open() {}
  setRequestHeader() {}
  abort() {}
  send() {
    storage.arrive.push(() => this.onload());
  }
}
beforeEach(() => {
  storage.arrive = [];
  vi.stubGlobal('XMLHttpRequest', FakeRequest);
});
afterEach(() => vi.unstubAllGlobals());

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
          model={MODEL}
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
    expect(await choose(file('shoe.png', 'image/png'), file('plan.pdf', 'application/pdf'))).toMatch(/^plan\.pdf: Only pictures/);
    expect(added()).toEqual(['shoe.png']);
  });
  it('adds twenty files, and says that a message takes no more', async () => {
    expect(await choose(...Array.from({ length: 21 }, (_, n) => file(`shoe-${n}.png`, 'image/png')))).toMatch(/at most 20 files/);
    expect(added()).toHaveLength(20);
  });
  it('says nothing when each file is taken', async () => {
    expect(await choose(file('shoe.png', 'image/png'), file('hat.png', 'image/png'))).toBeNull();
    expect(added()).toEqual(['shoe.png', 'hat.png']);
  });
});

it('sends the message only when its files are at Zernio, and puts all of it back when it is refused', async () => {
  URL.createObjectURL = vi.fn(() => 'blob:fake');
  URL.revokeObjectURL = vi.fn();
  const onSend = vi.fn(async (_draft: MessageDraft) => false);
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <Composer busy={false} planMode={false} model={MODEL} mcpServers={[]} customTools={[]} onSend={onSend} onInterrupt={vi.fn()} />
    </QueryClientProvider>,
  );
  const user = userEvent.setup();
  const hat = new File(['hat'], 'hat.png', { type: 'image/png' });
  await user.upload(container.querySelector<HTMLInputElement>('input[type="file"]')!, hat);
  const send = () => screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement;
  expect(screen.getByRole('progressbar', { name: 'hat.png' })).toBeTruthy();
  await user.type(screen.getByRole('textbox'), 'Make an ad{Enter}');
  expect(send().disabled).toBe(true);
  expect(onSend).not.toHaveBeenCalled();
  await act(async () => storage.arrive[0]!());
  await waitFor(() => expect(send().disabled).toBe(false));
  await user.click(send());
  await waitFor(() => expect(onSend).toHaveBeenCalledOnce());
  const [draft] = onSend.mock.calls[0]!;
  expect(draft).toMatchObject({ text: 'Make an ad', images: [hat], files: [{ name: 'hat.png', upload: 'up-1' }], stills: [] });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Remove hat.png' })).toBeTruthy());
  expect(readDraft(screen.getByRole('textbox')).text).toBe('Make an ad');
});

describe('Composer with large pictures while the first message creates the chat', () => {
  afterEach(() => vi.restoreAllMocks());
  /** Presses Send in a new chat, then shows `next` while the picture gets smaller. Resolves with what each version of the page got. */
  const pressThen = async (next: { chatId: string | null; createdChat?: string | null }, before: string | null = null) => {
    URL.createObjectURL = vi.fn(() => 'blob:fake');
    URL.revokeObjectURL = vi.fn();
    let decoded = () => {};
    vi.stubGlobal(
      'createImageBitmap',
      () => new Promise((resolve) => (decoded = () => resolve({ width: 10, height: 10, close: () => {} }))),
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ fillRect: () => {}, drawImage: () => {} } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done(new Blob(['small'], { type: 'image/jpeg' })));
    const [old, latest] = [vi.fn(async (_: MessageDraft) => true), vi.fn(async (_: MessageDraft) => true)];
    const client = new QueryClient();
    const page = (chat: { chatId: string | null; createdChat?: string | null }, onSend: typeof old) => (
      <QueryClientProvider client={client}>
        <Composer
          {...chat}
          busy={false}
          planMode={false}
          model={MODEL}
          mcpServers={[]}
          customTools={[]}
          onSend={onSend}
          onInterrupt={vi.fn()}
        />
      </QueryClientProvider>
    );
    const { container, rerender } = render(page({ chatId: null, createdChat: before }, old));
    const user = userEvent.setup();
    const large = new File([new Uint8Array(4 * 1024 * 1024 + 1)], 'large.png', { type: 'image/png' });
    await user.upload(container.querySelector<HTMLInputElement>('input[type="file"]')!, large);
    await act(async () => storage.arrive[0]!());
    await user.type(screen.getByRole('textbox'), 'Look{Enter}');
    rerender(page(next, latest));
    for (let step = 0; step < 5; step += 1) await act(async () => decoded());
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Send' })).toBeTruthy());
    return { old: old.mock.calls.length, latest: latest.mock.calls.length, box: readDraft(screen.getByRole('textbox')).text };
  };

  it('sends it once, to the chat as it is now', async () => {
    expect(await pressThen({ chatId: 'chat-1', createdChat: 'chat-1' })).toEqual({ old: 0, latest: 1, box: '' });
  });
  it('keeps it in the box when the person opened another chat', async () => {
    expect(await pressThen({ chatId: null })).toEqual({ old: 0, latest: 1, box: '' });
    cleanup();
    storage.arrive = [];
    expect(await pressThen({ chatId: 'chat-2', createdChat: null })).toEqual({ old: 0, latest: 0, box: 'Look' });
    cleanup();
    storage.arrive = [];
    // Also a chat that an earlier first message created.
    expect(await pressThen({ chatId: 'chat-1', createdChat: 'chat-1' }, 'chat-1')).toEqual({ old: 0, latest: 0, box: 'Look' });
  });
});

it('keeps a message with large pictures in the box until they are smaller, and sends it once', async () => {
  URL.createObjectURL = vi.fn(() => 'blob:fake');
  URL.revokeObjectURL = vi.fn();
  let decoded = () => {};
  vi.stubGlobal('createImageBitmap', () => new Promise((_resolve, reject) => (decoded = () => reject(new Error('not read')))));
  const onSend = vi.fn(async (_draft: MessageDraft) => true);
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <Composer busy={false} planMode={false} model={MODEL} mcpServers={[]} customTools={[]} onSend={onSend} onInterrupt={vi.fn()} />
    </QueryClientProvider>,
  );
  const user = userEvent.setup();
  const large = new File([new Uint8Array(4 * 1024 * 1024 + 1)], 'large.png', { type: 'image/png' });
  await user.upload(container.querySelector<HTMLInputElement>('input[type="file"]')!, large);
  await act(async () => storage.arrive[0]!());
  await user.type(screen.getByRole('textbox'), 'Look{Enter}{Enter}');
  expect(onSend).not.toHaveBeenCalled();
  expect(readDraft(screen.getByRole('textbox')).text).toBe('Look');
  // This browser cannot read the picture: it says so, and the message stays.
  for (let side = 0; side < 5; side += 1) await act(async () => decoded());
  await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/too large to send together/));
  expect(readDraft(screen.getByRole('textbox')).text).toBe('Look');
  await user.click(screen.getByRole('button', { name: 'Remove large.png' }));
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(onSend).toHaveBeenCalledOnce());
});
