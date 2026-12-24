// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrainView } from './BrainView';
import { storageSize, type StorageAnswer } from './StorageView';
import { TEST_BRAIN } from './test-brain';

/** A notice is one paragraph: its headline, then the rest. */
const notice = (text: RegExp) => (_: string, node: Element | null) => node?.tagName === 'P' && text.test(node.textContent ?? '');

const h = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: h.success, error: h.error } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('next/dynamic', () => ({ default: () => () => <p>canvas</p> }));

const MB = 1024 * 1024;
const LINKED = TEST_BRAIN.edges.find((edge) => !edge.broken && edge.from !== edge.to)!;
const ANSWER: StorageAnswer = {
  bytes: 412 * MB,
  maxBytes: 500 * MB,
  files: 40,
  maxFiles: 5000,
  largest: [
    { path: 'assets/video.mp4', size: 24.5 * MB, version: 'e7' },
    { path: LINKED.to, size: 2 * MB, version: 'e8' },
  ],
  undo: null,
  importing: [],
  owner: true,
};
let storage: StorageAnswer;
let brain: () => Response;
const changes: unknown[] = [];
let answerChange: () => Response;

const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
  if (init?.method === 'POST') {
    changes.push(init.body ? JSON.parse(String(init.body)) : null);
    return answerChange();
  }
  if (String(url) === '/api/brain/storage') return Response.json(storage);
  if (String(url) === '/api/brain?own=1') return brain();
  return new Response(null, { status: 404 });
});

const show = (props: Partial<Parameters<typeof BrainView>[0]> = {}) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <BrainView cloud {...props} />
    </QueryClientProvider>,
  );

beforeEach(() => {
  storage = ANSWER;
  brain = () => Response.json(TEST_BRAIN);
  changes.length = 0;
  answerChange = () => Response.json({ result: { id: 'a'.repeat(40), added: 0, changed: 0, removed: 1 } });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('the storage of a cloud brain', () => {
  it('warns from 80% on with the way to the largest files, and an owner deletes one after a confirm that names it', async () => {
    show();
    expect(await screen.findByText(notice(/The brain is 82% full: 412 MB of 500 MB\. Delete files that you don't need\./))).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'See the largest files' }));
    expect(screen.getByRole('meter', { name: 'Storage used' }).getAttribute('aria-valuenow')).toBe('82');
    expect(screen.queryByRole('button', { name: /^Delete/ })).toBeNull();
    await userEvent.click(screen.getByRole('checkbox', { name: LINKED.to }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete 1 file' }));

    const dialog = within(await screen.findByRole('dialog', { name: 'Delete 1 file?' }));
    expect(dialog.getByText(LINKED.to)).toBeTruthy();
    expect(dialog.getByText(/^Linked from/).textContent).toContain(LINKED.from);
    expect(dialog.getByText('This frees 2 MB. You can undo it only until the brain changes again.')).toBeTruthy();
    expect(dialog.getByRole('button', { name: 'Export the brain first' })).toBeTruthy();
    expect(changes).toEqual([]);
    await userEvent.click(dialog.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(h.success).toHaveBeenCalled());
    expect(changes).toEqual([{ files: [{ path: LINKED.to, version: 'e8' }] }]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    answerChange = () => Response.json({ result: { id: 'b'.repeat(40), added: 1, changed: 0, removed: 0 } });
    h.success.mock.calls[0]![1].action.onClick();
    await waitFor(() => expect(h.success).toHaveBeenLastCalledWith('Undone: 1 file back in the brain'));
    expect(changes[1]).toEqual({ undo: 'a'.repeat(40) });
  });

  it('says why nothing was deleted, and when the links could not be read', async () => {
    brain = () => new Response(null, { status: 500 });
    answerChange = () => Response.json({ error: 'assets/video.mp4 changed or went away after you looked' }, { status: 409 });
    show({ openStorage: true });
    await userEvent.click(await screen.findByRole('checkbox', { name: 'assets/video.mp4' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete 1 file' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/The links between the files could not be read/)).toBeTruthy();
    await userEvent.click(dialog.getByRole('button', { name: 'Delete' }));
    await waitFor(() =>
      expect(h.error).toHaveBeenCalledWith('Nothing was deleted', {
        description: 'Assets/video.mp4 changed or went away after you looked',
      }),
    );
  });

  it('does not say that nothing was deleted when the server gives no clear no', async () => {
    answerChange = () => Response.json({ error: 'the store is away' }, { status: 500 });
    show({ openStorage: true });
    await userEvent.click(await screen.findByRole('checkbox', { name: 'assets/video.mp4' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete 1 file' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(h.error).toHaveBeenCalledWith('The delete may not have finished. Look at the list', expect.anything()));
  });

  it('names links to files that are not on the map, and says where links are not known', async () => {
    const files = ['knowledge/prices.pdf', 'assets/Price list.PDF', 'skills/ads/hooks.csv'];
    storage = { ...ANSWER, largest: files.map((path) => ({ path, size: MB, version: 'e1' })) };
    brain = () =>
      Response.json({ ...TEST_BRAIN, fileLinks: [{ from: 'knowledge/pricing.md', to: 'knowledge/prices.pdf' }], textsUnread: true });
    show({ openStorage: true });
    for (const path of files) await userEvent.click(await screen.findByRole('checkbox', { name: path }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete 3 files' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText('Linked from knowledge/pricing.md')).toBeTruthy();
    expect(dialog.getAllByText('Links to this file are not known')).toHaveLength(1);
    expect(dialog.getByText('Part of the skill ads')).toBeTruthy();
    expect(dialog.getByText(/Not every file was searched for links/)).toBeTruthy();
  });

  it("names no link from Madison's own files: they do not need the company's", async () => {
    brain = () => Response.json({ ...TEST_BRAIN, nodes: TEST_BRAIN.nodes.map((node) => ({ ...node, own: true })) });
    show({ openStorage: true });
    await userEvent.click(await screen.findByRole('checkbox', { name: LINKED.to }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete 1 file' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(LINKED.to)).toBeTruthy();
    expect(dialog.queryByText(/^Linked from/)).toBeNull();
  });

  it('says before a delete that some links are left out, also when some files were too large to look in', async () => {
    brain = () => Response.json({ ...TEST_BRAIN, partial: true, textsUnread: true });
    show({ openStorage: true });
    await userEvent.click(await screen.findByRole('checkbox', { name: 'assets/video.mp4' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete 1 file' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByText(/more than its map can show/)).toBeTruthy();
    expect(dialog.getByText(/Not every file was searched for links/)).toBeTruthy();
  });

  it('says that an import of another person runs, with nothing to do', async () => {
    storage = { ...ANSWER, bytes: MB, importing: [{ id: 'e'.repeat(64), done: 1500, total: 4200, running: true }] };
    show();
    expect(await screen.findByText('An import is running: 1,500 of 4,200 files are in the brain.')).toBeTruthy();
    expect(screen.queryByText(/not finished|Import the same zip again/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Keep the brain as it is' })).toBeNull();
  });

  it('says that an import is not finished, and lets a person keep the brain as it is', async () => {
    storage = { ...ANSWER, bytes: MB, importing: [{ id: 'f'.repeat(64), done: 1500, total: 4200, running: false }] };
    show();
    expect(
      await screen.findByText(notice(/An import is not finished: 1,500 of 4,200 files are in the brain\. Import the same zip again/)),
    ).toBeTruthy();
    answerChange = () => {
      storage = { ...storage, importing: [] };
      return Response.json({ ok: true });
    };
    fetchMock.mockClear();
    await userEvent.click(screen.getByRole('button', { name: 'Keep the brain as it is' }));
    await waitFor(() => expect(screen.queryByText(/An import is not finished/)).toBeNull());
    expect(String(fetchMock.mock.calls[0]![0])).toBe(`/api/brain/import?mode=end&id=${'f'.repeat(64)}`);
  });

  it('a member who is not an owner sees the files, whom to ask, and nothing to delete with', async () => {
    storage = { ...ANSWER, bytes: 500 * MB, owner: false, undo: { id: 'a'.repeat(40), files: 2 } };
    show({ openStorage: true });
    expect(await screen.findByText(notice(/The brain is full: 500 MB of 500 MB\..*Ask an owner of the workspace/))).toBeTruthy();
    expect(screen.getByText('assets/video.mp4')).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /Delete|Undo/ })).toBeNull();
  });

  it('offers the undo of the last delete after a reload, and counts files against their limit too', async () => {
    storage = { ...ANSWER, bytes: MB, files: 4500, undo: { id: 'c'.repeat(40), files: 2 } };
    show({ openStorage: true });
    expect(await screen.findByText(/The brain is 90% full: 4,500 of 5,000 files\./)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Undo the delete of 2 files' }));
    await waitFor(() => expect(changes).toEqual([{ undo: 'c'.repeat(40) }]));
  });

  it('is quiet below 80%, and not there for a self-hosted brain or the demo', async () => {
    storage = { ...ANSWER, bytes: 390 * MB };
    show();
    expect(await screen.findByRole('tab', { name: 'Storage' })).toBeTruthy();
    expect(screen.queryByText(/full/)).toBeNull();
    for (const props of [{ cloud: false }, { demo: true }]) {
      cleanup();
      fetchMock.mockClear();
      show({ ...props, openStorage: true });
      await screen.findByText('canvas');
      expect(screen.queryByRole('tab', { name: 'Storage' })).toBeNull();
      expect(fetchMock.mock.calls.map(([url]) => String(url))).not.toContain('/api/brain/storage');
    }
  });

  it('writes sizes as the limit counts them', () => {
    expect([12, 2048, 1.5 * MB, 499.6 * MB].map(storageSize)).toEqual(['12 B', '2 KB', '1.5 MB', '500 MB']);
  });
});
