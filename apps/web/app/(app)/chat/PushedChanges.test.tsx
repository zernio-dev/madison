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
const server = { staged: [] as unknown[], pages: [[]] as PushedChange[][], failing: false, canDecide: true };
const answer = async (url: string): Promise<Response> => {
  if (!String(url).includes('/pushed-changes')) return Response.json({ changes: server.staged, canDecide: server.canDecide });
  if (server.failing) return Response.json({ error: 'Madison is busy.' }, { status: 503 });
  const offset = Number(new URL(String(url), 'https://x').searchParams.get('offset'));
  let [index, seen] = [0, 0];
  while (seen < offset) seen += server.pages[index++]!.length;
  return Response.json({ changes: server.pages[index], more: index < server.pages.length - 1 });
};
const fetchMock = vi.fn(answer);

beforeEach(() => {
  Object.assign(server, { staged: [], pages: [[]], failing: false, canDecide: true });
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

  it('says of an unclear one that the result is not known, and names one without values by its id', async () => {
    server.pages = [[row({ id: 'r1', outcome: 'unknown' }), row({ id: 'r2', changeId: 'c2', change: null, by: 'local-owner' })]];
    server.pages[0]!.push(row({ id: 'r3', changeId: 'c3', change: null, outcome: 'unknown' }));
    draw();
    const list = await pushedList();
    const [unknown, old, lost] = [...list.children].map((item) => item.textContent);
    expect(unknown).toContain('Result unknown');
    expect(unknown).not.toContain('Check the ad account');
    expect(old).toMatch(/^Ad changeID c2.*you$/);
    expect(lost).toMatch(/^Ad changeResult unknownCheck the ad accountID c3/);
    fireEvent.click(within(list).getByRole('button'));
    expect(list.textContent).toContain('Check the ad account');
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
    draw();
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm 2 changes' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Confirm 2 changes' }));
    await screen.findByText(/1 of 2/);
    fireEvent.click(screen.getByRole('button', { name: 'Pushed' }));
    await pushedList();
    fireEvent.click(screen.getByRole('button', { name: 'Pending' }));
    expect(screen.getByText(/1 of 2/)).toBeTruthy();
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
    server.pages = [[row(), row({ id: 'r2', outcome: 'unknown' })]];
    const onReview = vi.fn();
    bar({ published: 2, onReview });
    expect(await screen.findByText('1 change pushed, 1 unknown')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    expect(onReview).toHaveBeenCalled();
  });
  it('never counts an unknown one as pushed, and names the files when there is no ad change', () => {
    const unknown = row({ outcome: 'unknown' });
    expect(pushedWords({ changes: [unknown], more: false, files: 2 })).toBe('1 result unknown');
    expect(pushedWords({ changes: [row(), unknown], more: true, files: 0 })).toBe('1+ changes pushed, 1 unknown');
    expect(pushedWords({ changes: [], more: false, files: 2 })).toBe('2 files published');
    expect(pushedWords({ changes: [], more: false, files: 0 })).toBeNull();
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
