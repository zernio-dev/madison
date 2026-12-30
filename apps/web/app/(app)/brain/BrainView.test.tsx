// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useLiveLists } from '../chat/live-lists';
import type { BrainCanvas } from './BrainCanvas';
import { BrainView } from './BrainView';
import { imageBrain, TEST_BRAIN } from './test-brain';

type CanvasProps = Parameters<typeof BrainCanvas>[0];
/** What the page gives the canvas. */
const drawn = vi.hoisted(() => ({ props: null as unknown }));
const canvas = () => drawn.props as CanvasProps;
const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('next/dynamic', () => ({
  default: () =>
    function Canvas(props: CanvasProps) {
      drawn.props = props;
      return <p>canvas</p>;
    },
}));

// Its own test: BrainWaiting.test.tsx.
vi.mock('./BrainWaiting', () => ({ BrainWaiting: () => null }));

const fetchMock = vi.fn<typeof fetch>();

function show(demo = false, transfer = false) {
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <BrainView demo={demo} transfer={transfer} />
    </QueryClientProvider>,
  );
}

/** An install with no company folder, unless a test says otherwise: the Files tab stays out. */
const noFolder = () =>
  Response.json({ error: { code: 'resource_not_found', message: 'There is no company folder here' } }, { status: 404 });

beforeEach(() => {
  fetchMock.mockImplementation(async (url) => (String(url) === '/api/brain/files' ? noFolder() : Response.error()));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('BrainView', () => {
  it('heads the map with its figures, a self-hosted always-loaded size against its cap among them', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(TEST_BRAIN));
    show();

    expect(await screen.findByText('canvas')).toBeTruthy();
    expect(screen.getByText('33 KB of 36 KB')).toBeTruthy();
    expect(screen.getByRole('meter', { name: /Always loaded/ }).getAttribute('aria-valuenow')).toBe('33000');
    expect(fetchMock.mock.calls[0][0]).toBe('/api/brain?own=1');
  });

  it('reads the map and the files again after a person published files in a chat', async () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const reads = () => fetchMock.mock.calls.map(([url]) => String(url)).sort();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockImplementation(async (url) => (String(url) === '/api/brain/files' ? noFolder() : Response.json(TEST_BRAIN)));
    render(<BrainView demo={false} transfer={false} />, { wrapper });
    await screen.findByText('canvas');
    expect(reads()).toEqual(['/api/brain/files', '/api/brain?own=1']);
    const { result } = renderHook(() => useLiveLists(null), { wrapper });
    const published = { seq: 1, sessionId: 's1', ts: '2026-12-28T10:00:00.000Z', type: 'session.committed', payload: { pushed: true } };
    act(() => result.current.live(published));
    await waitFor(() => expect(reads()).toEqual(['/api/brain/files', '/api/brain/files', '/api/brain?own=1', '/api/brain?own=1']));
  });

  it('offers "Build my brain" on an empty or example brain only, and it opens the chat with the company-brain skill', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ...TEST_BRAIN, starter: true }));
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'Build my brain' }));
    const href = String(push.mock.calls[0]?.[0]);
    expect(href).toMatch(/^\/chat\?ask=/);
    const stored = sessionStorage.getItem(`madison-ask:${new URL(href, 'http://x').searchParams.get('ask')}`);
    expect(JSON.parse(stored ?? '{}')).toEqual({ title: 'Build my brain', text: '/company-brain ' });
    cleanup();
    fetchMock.mockResolvedValueOnce(Response.json(TEST_BRAIN));
    show();
    await screen.findByText('canvas');
    expect(screen.queryByRole('button', { name: 'Build my brain' })).toBeNull();
    cleanup();
    // A service from before the flag sends none: no button.
    const { starter: _starter, ...older } = TEST_BRAIN;
    fetchMock.mockResolvedValueOnce(Response.json(older));
    show();
    await screen.findByText('canvas');
    expect(screen.queryByRole('button', { name: 'Build my brain' })).toBeNull();
  });

  it('opens a brain with more than the map shows, and says that some is left out', async () => {
    for (const left of [{ partial: true }, { textsUnread: true }]) {
      fetchMock.mockResolvedValueOnce(Response.json({ ...TEST_BRAIN, ...left }));
      show();
      await screen.findByText('canvas');
      expect(screen.getByText(/more than the map can show/)).toBeTruthy();
      // A count of none is not one: another file can have a link.
      expect(screen.getByRole('button', { name: 'Orphans–' })).toBeTruthy();
      expect(screen.getByText('– links')).toBeTruthy();
      cleanup();
    }
    fetchMock.mockResolvedValueOnce(Response.json({ ...TEST_BRAIN, partial: false }));
    show();
    await screen.findByText('canvas');
    expect(screen.queryByText(/more than the map can show/)).toBeNull();
  });

  it('says nothing of a map with all its texts when only assets are left out', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ...TEST_BRAIN, partial: true, textsLeftOut: false }));
    show();
    await screen.findByText('canvas');
    expect(screen.queryByText(/more than the map can show/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Orphans0' })).toBeTruthy();
    expect(screen.getByText('6 links')).toBeTruthy();
  });

  it('does not say that no link is broken when a link to an asset can be left out', async () => {
    const edges = TEST_BRAIN.edges.filter((edge) => !edge.broken);
    fetchMock.mockResolvedValueOnce(Response.json({ ...TEST_BRAIN, edges, partial: true, textsLeftOut: false }));
    show();
    await screen.findByText('canvas');
    expect(screen.getByRole('button', { name: 'Broken links–' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Orphans0' })).toBeTruthy();
    cleanup();
    fetchMock.mockResolvedValueOnce(Response.json({ ...TEST_BRAIN, edges, partial: false, textsLeftOut: false }));
    show();
    await screen.findByText('canvas');
    expect(screen.getByRole('button', { name: 'Broken links0' })).toBeTruthy();
  });

  it('gives the map the texts only, and the tab Assets every image', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(imageBrain()));
    show();
    await screen.findByText('canvas');
    expect(canvas().map.nodes).toHaveLength(61);
    expect(screen.getByText('60 files')).toBeTruthy();
    expect(screen.getByText('61 links')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Broken links2' })).toBeTruthy();
    await userEvent.click(screen.getByRole('tab', { name: 'Assets' }));
    expect(document.querySelectorAll('img[src*="photo-"]')).toHaveLength(5000);
  });

  it('keeps the map as it is for an asset: the file that led to it stays marked, and nothing moves', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(imageBrain()));
    show();
    await screen.findByText('canvas');
    act(() => canvas().onSelect('knowledge/n0.md'));
    const before = canvas();
    expect(before.selected).toBe('knowledge/n0.md');
    await userEvent.click(screen.getByRole('button', { name: /^Photo 3/ }));
    expect(await screen.findByRole('img', { name: 'Photo 3' })).toBeTruthy();
    expect(canvas().selected).toBe('knowledge/n0.md');
    expect(canvas().emphasis).toEqual(before.emphasis);
    expect(canvas().emphasis).toEqual(new Set(['knowledge/n0.md', 'knowledge/n1.md', 'knowledge/n59.md']));
    expect(canvas().focus).toBe(before.focus);
    // Back to a text: the map goes there.
    await userEvent.click(await screen.findByRole('button', { name: /^Note 0/ }));
    expect(canvas()).toMatchObject({ selected: 'knowledge/n0.md', focus: { id: 'knowledge/n0.md' } });
    act(() => canvas().onSelect(null));
    expect(canvas()).toMatchObject({ selected: null, emphasis: null });
  });

  it('marks nothing on the map for an asset that was opened in its tab', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(TEST_BRAIN));
    show();
    await userEvent.click(await screen.findByRole('tab', { name: 'Assets' }));
    await userEvent.click(screen.getByRole('button', { name: /Old logo/ }));
    fireEvent.click(screen.getByRole('tab', { name: 'Map', hidden: true }));
    await screen.findByText('canvas');
    expect(canvas()).toMatchObject({ selected: null, emphasis: null, focus: null });
  });

  it('says in a sentence that madison-agentd cannot be reached, with no raw error', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ error: { code: 'temporarily_unavailable', message: 'madison-agentd cannot be reached' } }, { status: 503 }),
    );
    show();

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(/can't reach madison-agentd/)).toBeTruthy();
    expect(within(alert).getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('draws the demo from the bundled sample without calling the server', async () => {
    show(true);

    expect(await screen.findByText('canvas')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows the assets as cards by folder: images drawn, other files by type, and finds one by search', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(TEST_BRAIN));
    show();
    await userEvent.click(await screen.findByRole('tab', { name: 'Assets' }));

    const folder = within(screen.getByRole('region', { name: 'assets/brand' }));
    const logo = folder.getByRole('button', { name: /Old logo/ });
    expect(logo.querySelector('img')?.getAttribute('src')).toBe('/api/brain/asset?path=assets%2Fbrand%2Fold-logo.svg');
    expect(folder.getByRole('button', { name: /Colours/ }).querySelector('img')).toBeNull();
    expect(screen.queryByText('canvas')).toBeNull();

    await userEvent.type(screen.getByRole('searchbox', { name: 'Search assets' }), 'old');
    expect(screen.queryByRole('button', { name: /Colours/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Old logo/ }));
    expect(within(screen.getByRole('dialog')).getByRole('img', { name: 'Old logo' })).toBeTruthy();
  });

  it('draws a file card when an image does not load, as with a service from before this view', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(TEST_BRAIN));
    show();
    await userEvent.click(await screen.findByRole('tab', { name: 'Assets' }));
    fireEvent.error(screen.getByRole('button', { name: /Old logo/ }).querySelector('img')!);
    expect(within(screen.getByRole('button', { name: /Old logo/ })).getByText('No preview')).toBeTruthy();
  });

  describe('Files', () => {
    const TREE = {
      children: [
        {
          name: 'knowledge',
          path: 'knowledge',
          type: 'folder',
          children: [{ name: 'icp.md', path: 'knowledge/icp.md', type: 'file', size: 12 }],
        },
        { name: 'empty', path: 'empty', type: 'folder', children: [] },
        { name: 'madison.yaml', path: 'madison.yaml', type: 'file', size: 5 },
        { name: 'logo.png', path: 'logo.png', type: 'file', size: 7 },
      ],
      truncated: false,
      hostPath: '/Users/me/madison/company',
      hostPathRelative: false,
    };
    const FILES: Record<string, unknown> = {
      'knowledge/icp.md': { kind: 'text', path: 'knowledge/icp.md', size: 12, markdown: true, content: '# Ideal customer\n\nBike shops.' },
      'madison.yaml': { kind: 'text', path: 'madison.yaml', size: 5, markdown: false, content: 'a: 1\n' },
      'logo.png': { kind: 'binary', path: 'logo.png', size: 7 },
      'big.txt': { kind: 'too_big', path: 'big.txt', size: 2_000_000 },
    };
    const serve = (tree: unknown = TREE) =>
      fetchMock.mockImplementation(async (input) => {
        const url = String(input);
        if (url === '/api/brain?own=1') return Response.json(TEST_BRAIN);
        if (url === '/api/brain/files') return Response.json(tree as object);
        const path = new URL(url, 'https://madison.test').searchParams.get('path') ?? '';
        return path in FILES ? Response.json(FILES[path] as object) : noFolder();
      });

    it('has no Files tab when the install has no company folder, and none in the demo', async () => {
      fetchMock.mockImplementation(async (url) => (String(url) === '/api/brain?own=1' ? Response.json(TEST_BRAIN) : noFolder()));
      show();
      await screen.findByText('canvas');
      expect(screen.queryByRole('tab', { name: 'Files' })).toBeNull();
      cleanup();
      show(true);
      await screen.findByText('canvas');
      expect(screen.queryByRole('tab', { name: 'Files' })).toBeNull();
    });

    it('has Export and Import on a self-hosted Madison with a company folder only', async () => {
      serve();
      show(false, true);
      expect(await screen.findByRole('button', { name: 'Export' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Import' })).toBeTruthy();
      cleanup();
      serve();
      show(false, false);
      await screen.findByRole('tab', { name: 'Files' });
      expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
      cleanup();
      fetchMock.mockImplementation(async (url) => (String(url) === '/api/brain?own=1' ? Response.json(TEST_BRAIN) : noFolder()));
      show(false, true);
      await screen.findByText('canvas');
      expect(screen.queryByRole('button', { name: 'Import' })).toBeNull();
    });

    it('opens and closes folders, folders first, and shows a markdown file rendered', async () => {
      serve();
      show();
      await userEvent.click(await screen.findByRole('tab', { name: 'Files' }));
      const tree = within(screen.getByRole('navigation', { name: 'Company folder' }));
      expect(tree.getAllByRole('button').map((button) => button.textContent)).toEqual(['knowledge', 'empty', 'madison.yaml', 'logo.png']);
      expect(tree.queryByRole('button', { name: 'icp.md' })).toBeNull();

      await userEvent.click(tree.getByRole('button', { name: 'knowledge' }));
      expect(tree.getByRole('button', { name: 'knowledge' }).getAttribute('aria-expanded')).toBe('true');
      await userEvent.click(tree.getByRole('button', { name: 'icp.md' }));
      expect(await screen.findByRole('heading', { name: 'Ideal customer' })).toBeTruthy();
      expect(fetchMock.mock.calls.some(([url]) => url === '/api/brain/file?path=knowledge%2Ficp.md')).toBe(true);

      await userEvent.click(tree.getByRole('button', { name: 'knowledge' }));
      expect(tree.queryByRole('button', { name: 'icp.md' })).toBeNull();
      await userEvent.click(tree.getByRole('button', { name: 'empty' }));
      expect(tree.getByText('Empty')).toBeTruthy();
    });

    it('shows the title of the front matter as the heading, and not the front matter', async () => {
      const markdown = (content: string) => ({ kind: 'text', path: 'knowledge/icp.md', size: 12, markdown: true, content });
      const front = '---\ntitle: The company\ndescription: What it is\n---\n\n';
      for (const [content, headings] of [
        [`${front}Bike shops.`, ['The company']],
        [`${front}# Our company\n\nBike shops.`, ['Our company']],
      ] as const) {
        serve();
        FILES['knowledge/icp.md'] = markdown(content);
        show();
        await userEvent.click(await screen.findByRole('tab', { name: 'Files' }));
        await userEvent.click(screen.getByRole('button', { name: 'knowledge' }));
        await userEvent.click(screen.getByRole('button', { name: 'icp.md' }));
        const article = within(await screen.findByRole('article'));
        expect(await article.findByText('Bike shops.')).toBeTruthy();
        expect(article.getAllByRole('heading', { level: 1 }).map((heading) => heading.textContent)).toEqual(headings);
        expect(article.queryByText(/description/)).toBeNull();
        cleanup();
      }
    });

    it('shows other text in a mono block, and one line for a file that is not text', async () => {
      serve();
      show();
      await userEvent.click(await screen.findByRole('tab', { name: 'Files' }));
      await userEvent.click(screen.getByRole('button', { name: 'madison.yaml' }));
      const block = await screen.findByText('a: 1', { normalizer: (text) => text.trim() });
      expect(block.tagName).toBe('PRE');
      await userEvent.click(screen.getByRole('button', { name: 'logo.png' }));
      expect(await screen.findByText('This file is not text, so it is not shown.')).toBeTruthy();
      expect(screen.queryByText('a: 1')).toBeNull();
    });

    it('says when a file is over the limit', async () => {
      serve({ ...TREE, children: [{ name: 'big.txt', path: 'big.txt', type: 'file', size: 2_000_000 }] });
      show();
      await userEvent.click(await screen.findByRole('tab', { name: 'Files' }));
      await userEvent.click(screen.getByRole('button', { name: 'big.txt' }));
      expect(await screen.findByText(/Files over 1 MB are not shown/)).toBeTruthy();
    });

    it('shows the folder path on the host with a copy button, and has no button that opens it', async () => {
      serve();
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
      show();
      await userEvent.click(await screen.findByRole('tab', { name: 'Files' }));
      expect(screen.getByText('/Users/me/madison/company')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Open folder' })).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: 'Copy the folder path' }));
      expect(writeText).toHaveBeenCalledWith('/Users/me/madison/company');
    });

    it('says "in your Madison folder" when the host path is a relative one', async () => {
      serve({ ...TREE, hostPath: './company', hostPathRelative: true });
      show();
      await userEvent.click(await screen.findByRole('tab', { name: 'Files' }));
      expect(screen.getByText('./company in your Madison folder')).toBeTruthy();
    });

    it('works when the map cannot be read', async () => {
      serve();
      fetchMock.mockImplementation(async (input) =>
        String(input) === '/api/brain?own=1'
          ? Response.json({ error: { code: 'temporarily_unavailable', message: 'x' } }, { status: 503 })
          : Response.json(TREE),
      );
      show();
      await userEvent.click(await screen.findByRole('tab', { name: 'Files' }));
      expect(screen.getByRole('navigation', { name: 'Company folder' })).toBeTruthy();
    });
  });
});
