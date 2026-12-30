// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider } from '@/components/ui/confirm-dialog';
import type { PushedChange } from './chat-api';
import { DEMO_AD_CHANGES } from './demo-ad-changes';
import { pushedWords } from './PushedChanges';
import { StagedChangesBar, StagedChangesSidebar } from './StagedChangesSidebar';

vi.mock('@/components/ui/resize-handle', () => ({ ResizeHandle: () => null }));
vi.mock('@/hooks/use-viewer-time-zone', () => ({ useViewerTimeZone: () => 'UTC' }));

const { level: _level, campaign: _campaign, adGroup: _group, ad: _ad, ...budget } = DEMO_AD_CHANGES.budget;
const row = (more: Partial<PushedChange> = {}): PushedChange => ({
  id: 'r1',
  changeId: 'c1',
  at: '2026-12-22T09:30:00.000Z',
  by: 'mia@example.com',
  outcome: 'pushed',
  reason: null,
  currency: 'EUR',
  valuesLeftOut: 0,
  change: {
    ...budget,
    id: 'c1',
    targetName: 'Search - Brand',
    diff: [{ field: 'budget.amount', before: 50, after: 60, beforeAvailable: true }],
  },
  ...more,
});

/** What the two routes answer: the staged changes, and the pages of the pushed ones. */
const server = { staged: [] as unknown[], pages: [[]] as PushedChange[][], open: [] as PushedChange[], failing: false, canDecide: true };
const answer = async (url: string): Promise<Response> => {
  if (!String(url).includes('/pushed-changes')) return Response.json({ changes: server.staged, canDecide: server.canDecide });
  if (server.failing) return Response.json({ error: 'Madison is busy.' }, { status: 503 });
  const offset = Number(new URL(String(url), 'https://x').searchParams.get('offset'));
  let [index, seen] = [0, 0];
  while (seen < offset) seen += server.pages[index++]!.length;
  return Response.json({ changes: server.pages[index], more: index < server.pages.length - 1, open: server.open });
};
const fetchMock = vi.fn(answer);

beforeEach(() => {
  Object.assign(server, { staged: [], pages: [[]], open: [], failing: false, canDecide: true });
  fetchMock.mockImplementation(answer);
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function draw(props: Partial<ComponentProps<typeof StagedChangesSidebar>> = {}) {
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <ConfirmProvider>
        <StagedChangesSidebar
          sessionId="s1"
          staged={[]}
          lastDecision={null}
          busy={false}
          deciding={false}
          decisionError={null}
          width={{ width: 320 } as never}
          onDecide={() => {}}
          plan={null}
          reports={[]}
          onOpenReport={() => {}}
          {...props}
        />
      </ConfirmProvider>
    </QueryClientProvider>,
  );
  return client;
}
const bar = (props: Partial<ComponentProps<typeof StagedChangesBar>> = {}) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <StagedChangesBar sessionId="s1" busy={false} files={0} published={0} plan={false} onReview={() => {}} {...props} />
    </QueryClientProvider>,
  );
const pushedList = () => screen.findByRole('list', { name: 'Pushed ad changes' });

describe('the pushed ad changes in the panel', () => {
  it('opens on them when nothing waits, with the person, the time and, once open, the old and the new value', async () => {
    server.pages = [[row()]];
    draw();
    const list = await pushedList();
    expect(list.textContent).toContain('Search - Brand');
    expect(list.textContent).toMatch(/Tue,? 22 Dec 2026,? 09:30 · mia@example\.com/);
    expect(list.textContent).not.toContain('Result unknown');
    fireEvent.click(within(list).getByRole('button'));
    expect(list.textContent).toMatch(/€50.*€60/);
    expect(list.textContent).toContain(`Ad account ${budget.adAccountId} · ID ${budget.targetId}`);
    expect(list.textContent).not.toContain('Check the ad account');
  });

  it('names one without values by its id', async () => {
    server.pages = [[row({ id: 'r2', changeId: 'c2', change: null, by: 'local-owner' })]];
    draw();
    expect((await pushedList()).textContent).toMatch(/^Ad changeID c2.*you$/);
  });

  it('shows the name of a new object once', async () => {
    const change = { ...row().change!, creates: true, targetId: null, targetName: 'Spring launch' };
    const diff = [
      { field: 'name', before: null, after: 'Spring launch', beforeAvailable: false },
      { field: 'adSet.name', before: null, after: 'Cold audience', beforeAvailable: false },
    ];
    server.pages = [[row({ change: { ...change, diff } })]];
    draw();
    const list = await pushedList();
    fireEvent.click(within(list).getByRole('button'));
    expect(list.textContent!.split('Spring launch')).toHaveLength(2);
    expect(list.textContent).toContain('Cold audience');
  });

  it('keeps the name of a new ad set that is the same as the one of its ad', async () => {
    const change = { ...row().change!, creates: true, targetId: null, targetName: 'Spring launch' };
    const diff = ['adSet.name', 'name'].map((field) => ({ field, before: null, after: 'Spring launch', beforeAvailable: false }));
    server.pages = [[row({ change: { ...change, diff } })]];
    draw();
    const list = await pushedList();
    fireEvent.click(within(list).getByRole('button'));
    expect(within(list).getByLabelText('Values').textContent).toBe('Ad set, nameSpring launch');
  });

  it('reads the list again when a change waits no more, as after a confirm in another tab', async () => {
    server.staged = [DEMO_AD_CHANGES.budget];
    const client = draw();
    await screen.findByRole('button', { name: 'Confirm 1 change' });
    server.staged = [];
    server.pages = [[row()]];
    await client.refetchQueries({ queryKey: ['madison', 'ad-changes', 's1'], exact: true });
    expect(await pushedList()).toBeTruthy();
  });

  it('starts on the ones that wait when there are some; the tab goes to the others', async () => {
    server.staged = [DEMO_AD_CHANGES.budget];
    server.pages = [[row({ valuesLeftOut: 3 })]];
    draw();
    await screen.findByRole('button', { name: 'Confirm 1 change' });
    expect(screen.queryByRole('list', { name: 'Pushed ad changes' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Pushed' }));
    const list = await pushedList();
    fireEvent.click(within(list).getByRole('button'));
    expect(list.textContent).toContain('3 more values not kept');
    fireEvent.click(screen.getByRole('button', { name: 'Pending' }));
    expect(screen.getByRole('button', { name: 'Confirm 1 change' })).toBeTruthy();
  });

  it('keeps the choice of what to confirm while Pushed is open', async () => {
    server.staged = [DEMO_AD_CHANGES.budget, { ...DEMO_AD_CHANGES.budget, id: 'c2' }];
    server.pages = [[row()]];
    draw();
    await screen.findByRole('button', { name: 'Confirm 2 changes' });
    fireEvent.click(screen.getAllByRole('checkbox')[0]!);
    const left = screen.getByRole('button', { name: 'Confirm 1 change' });
    fireEvent.click(screen.getByRole('button', { name: 'Pushed' }));
    await pushedList();
    expect(screen.queryByRole('button', { name: /^Confirm/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Pending' }));
    expect(screen.getByRole('button', { name: 'Confirm 1 change' })).toBe(left);
  });

  it('keeps a batch that runs while Pushed is open', async () => {
    server.staged = [DEMO_AD_CHANGES.budget, { ...DEMO_AD_CHANGES.budget, id: 'c2' }];
    server.pages = [[row()]];
    let sent = 0;
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).includes('/pushed-changes')) return Response.json({ changes: server.pages[0], more: false });
      if (String(url).includes('/sessions/')) return Response.json({ changes: server.staged, canDecide: true });
      sent += 1;
      return new Promise<Response>(() => {});
    });
    draw({ sessionId: 'runs' });
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm 2 changes' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Confirm 2 changes' }));
    await screen.findByText('Confirming 2 changes…');
    fireEvent.click(screen.getByRole('button', { name: 'Pushed' }));
    await pushedList();
    fireEvent.click(screen.getByRole('button', { name: 'Pending' }));
    expect(screen.getByText('Confirming 2 changes…')).toBeTruthy();
    expect(sent).toBe(1);
  });

  it('opens on the files of a conversation that has nothing else', async () => {
    const file = { seq: 1, files: ['knowledge/a.md'], by: 'mia@example.com', at: '2026-12-22T09:30:00.000Z', sha: null };
    draw({ published: [file] });
    expect(await screen.findByRole('list', { name: 'Published files' })).toBeTruthy();
  });

  it('stays where it is when a later read of the staged changes fails', async () => {
    server.pages = [[row()]];
    const client = draw();
    await pushedList();
    const key = { queryKey: ['madison', 'ad-changes', 's1'], exact: true };
    fetchMock.mockImplementation(async () => Response.json({ error: 'Madison is busy.' }, { status: 503 }));
    await client.refetchQueries(key);
    expect(client.getQueryState(key.queryKey)?.status).toBe('error');
    expect(screen.getByRole('list', { name: 'Pushed ad changes' })).toBeTruthy();
  });

  it('loads the older ones on request, each one once', async () => {
    server.pages = [
      [row({ id: 'r3' }), row({ id: 'r2' })],
      [row({ id: 'r2' }), row({ id: 'r1' })],
    ];
    draw();
    const list = await pushedList();
    expect(list.children).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(list.children).toHaveLength(3));
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('says why the list did not load, also when nothing else is in the panel', async () => {
    server.failing = true;
    draw();
    expect(await screen.findByText(/Madison is busy/)).toBeTruthy();
  });

  it('says that nothing was pushed', async () => {
    server.staged = [DEMO_AD_CHANGES.budget];
    draw();
    fireEvent.click(await screen.findByRole('button', { name: 'Pushed' }));
    expect(await screen.findByText('No pushed ad changes')).toBeTruthy();
  });

  it('says why the list did not load, never that nothing was pushed', async () => {
    server.staged = [DEMO_AD_CHANGES.budget];
    server.failing = true;
    draw();
    fireEvent.click(await screen.findByRole('button', { name: 'Pushed' }));
    expect(await screen.findByText(/Madison is busy/)).toBeTruthy();
    expect(screen.queryByText('No pushed ad changes')).toBeNull();
  });
});

describe('the confirmed ad changes that are not on the ad network', () => {
  const lists = () => screen.findAllByRole('list', { name: 'Confirmed ad changes' });
  const running = row({ id: 'r1', changeId: 'c1', outcome: 'in_progress' });
  const failed = row({ id: 'r2', changeId: 'c2', outcome: 'failed', reason: 'It failed. Nothing was created.' });
  const unknown = row({ id: 'r3', changeId: 'c3', change: null, outcome: 'unknown' });

  it('stand under Pending with their sign and reason, outside of what can be selected, the unknown ones last', async () => {
    server.staged = [DEMO_AD_CHANGES.budget];
    server.open = [running, unknown, failed];
    server.pages = [[row({ id: 'r9', changeId: 'c9' })]];
    draw();
    const [first, last] = await lists();
    expect([...first!.children].map((item) => item.textContent)).toEqual([
      expect.stringMatching(/In progress/),
      expect.stringMatching(/Failed.*It failed\. Nothing was created\.Dismiss$/),
    ]);
    expect(last!.textContent).toMatch(/^Ad changeResult unknownID c3.*Check the ad account\.Dismiss$/);
    expect(within(first!.children[0] as HTMLElement).queryByRole('button', { name: /^Dismiss/ })).toBeNull();
    const staged = screen.getByRole('button', { name: 'Confirm 1 change' });
    expect(first!.compareDocumentPosition(last!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText('1 of 1 change selected')).toBeTruthy();
    expect(staged).toBeTruthy();
    for (const name of ['Ads', 'Pending'])
      expect(screen.getByRole(name === 'Ads' ? 'tab' : 'button', { name }).getAttribute('title')).toBe('An ad change failed');
    fireEvent.click(screen.getByRole('button', { name: 'Pushed' }));
    expect((await pushedList()).children).toHaveLength(1);
  });

  it('go away by Dismiss, which a member has not', async () => {
    server.open = [failed];
    draw();
    const sent: string[] = [];
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (!String(url).endsWith('/dismiss')) return answer(url);
      sent.push(`${url} ${String(init?.body)}`);
      server.open = [];
      return Response.json({ ok: true });
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss Search - Brand' }));
    await waitFor(() => expect(screen.queryByText(/It failed/)).toBeNull());
    expect(sent).toEqual(['/api/ad-changes/c2/dismiss {"sessionId":"s1"}']);
    cleanup();
    Object.assign(server, { open: [failed], canDecide: false });
    draw();
    await lists();
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Dismiss/ })).toBeNull());
  });

  it('move to Pushed by themselves when Zernio is done', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      server.open = [running];
      draw();
      await lists();
      Object.assign(server, { open: [], pages: [[row()]] });
      await vi.advanceTimersByTimeAsync(5_100);
      expect((await pushedList()).textContent).toContain('Search - Brand');
    } finally {
      vi.useRealTimers();
    }
  });
});

it('the Knowledge tab lists the published files, the newest first', () => {
  const file = (seq: number, path: string, sha: string | null) => ({
    seq,
    files: [path],
    by: 'mia@example.com',
    at: '2026-12-22T09:30:00.000Z',
    sha,
  });
  draw({ published: [file(1, 'knowledge/a.md', 'abcdef1234'), file(2, 'knowledge/b.md', null)] });
  fireEvent.click(screen.getByRole('tab', { name: 'Knowledge' }));
  const rows = [...screen.getByRole('list', { name: 'Published files' }).children].map((item) => item.textContent);
  expect(rows[0]).toMatch(/^knowledge\/b\.md\s*Published · Tue.* · mia@example\.com$/);
  expect(rows[1]).toMatch(/^knowledge\/a\.md\s*Published · abcdef1 · /);
});

describe('the bar below the wide layout', () => {
  it('says what was pushed when nothing waits, and opens the panel', async () => {
    server.pages = [[row()]];
    server.open = [row({ id: 'r2', outcome: 'unknown' })];
    const onReview = vi.fn();
    bar({ published: 2, onReview });
    expect(await screen.findByText('1 change pushed, 1 with an unknown result')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    expect(onReview).toHaveBeenCalled();
  });
  it('never counts one as pushed that is not done, and names the files when there is no ad change', () => {
    const words = (open: PushedChange['outcome'][], changes: PushedChange[] = [], more = false, files = 0) =>
      pushedWords({ changes, open: open.map((outcome) => row({ outcome })), more, files });
    expect(words(['unknown'], [], false, 2)).toBe('1 change with an unknown result');
    expect(words(['in_progress', 'failed', 'in_progress'], [row()], true)).toBe('1 change failed, 2 in progress, 1+ pushed');
    expect(words([], [row()], true)).toBe('1+ changes pushed');
    expect(words([], [], false, 2)).toBe('2 files published');
    expect(words([])).toBeNull();
  });
  it('says that the pushed ones did not load, and opens the panel, which can read them again', async () => {
    fetchMock.mockImplementation(async (url: string) =>
      String(url).includes('/pushed-changes') ? Response.json({ error: 'Madison is busy.' }, { status: 503 }) : answer(url),
    );
    const onReview = vi.fn();
    bar({ onReview });
    expect(await screen.findByText('The pushed changes did not load')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    expect(onReview).toHaveBeenCalled();
  });
  it('tells a person who cannot confirm the ad changes that they wait for approval, not for theirs', async () => {
    Object.assign(server, { staged: [budget], canDecide: false });
    const { unmount } = bar();
    expect(await screen.findByText('1 ad change waits for approval')).toBeTruthy();
    unmount();
    server.canDecide = true;
    bar();
    expect(await screen.findByText('1 ad change waits for your approval')).toBeTruthy();
  });
  it('says first what waits, and is not there for nothing', async () => {
    server.pages = [[row()]];
    const { unmount } = bar({ files: 1 });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(screen.getByText('1 knowledge edit waits for your approval')).toBeTruthy();
    unmount();
    server.pages = [[]];
    const { container } = bar();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
    // Both answers are drawn by now.
    await act(() => new Promise((done) => setTimeout(done, 20)));
    expect(container.innerHTML).toBe('');
  });
});
