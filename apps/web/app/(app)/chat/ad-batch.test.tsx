// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider } from '@/components/ui/confirm-dialog';
import { type Batch, batchNotice } from './ad-batch';
import type { PushedChange } from './chat-api';
import { DEMO_AD_CHANGES } from './demo-ad-changes';
import { StagedChangesSidebar } from './StagedChangesSidebar';
import type { RowState } from './staged-change-view';

const h = vi.hoisted(() => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/components/ui/sonner', () => ({ toast: h.toast }));
vi.mock('@/components/ui/resize-handle', () => ({ ResizeHandle: () => null }));
vi.mock('@/hooks/use-viewer-time-zone', () => ({ useViewerTimeZone: () => 'UTC' }));

const ad = (id: string, more: object = {}) => ({ ...DEMO_AD_CHANGES.adSetCreate, id, targetName: `Ad ${id}`, version: 'v1', ...more });
const notices = () => [...h.toast.success.mock.calls, ...h.toast.error.mock.calls].map(([text]) => text as string);

/** Madison's routes, as they answer for ads that Zernio writes one after the other. */
let staged: ReturnType<typeof ad>[] = [];
let confirmed: PushedChange[] = [];
let sent: string[] = [];
/** The answer to a confirm. */
let answers: (id: string) => Response | Promise<Response> = () => Response.json({ ok: true });
/** Confirmed, not sent, and staged again. */
let returned: { changeId: string; reason: string | null }[] = [];
/** The ids of each call that confirms several. */
let together: string[][] = [];
/** What Madison does with such a call: the ids that she does not send yet. */
let takes: (ids: string[]) => Response | Promise<Response> = () => Response.json({ oneByOne: true });
const taken =
  (waits: string[] = [], refused: object[] = []) =>
  (ids: string[]) => {
    for (const id of ids) outcome(id, waits.includes(id) ? 'waiting' : 'in_progress');
    return Response.json({ sent: ids, refused }, { status: 202 });
  };
let stopped: string[] = [];
const back = (id: string, reason?: string) => {
  confirmed = confirmed.filter(({ changeId }) => changeId !== id);
  staged = [...staged, ad(id)];
  returned = [...returned, { changeId: id, reason: reason ?? null }];
};
const outcome = (id: string, how: PushedChange['outcome'], reason: string | null = null) => {
  const change = ad(id);
  confirmed = [
    {
      id: `r-${id}`,
      changeId: id,
      at: '2026-12-22T09:30:00.000Z',
      by: 'mia@example.com',
      outcome: how,
      reason,
      currency: null,
      valuesLeftOut: 0,
      change,
    },
    ...confirmed.filter(({ changeId }) => changeId !== id),
  ];
  staged = staged.filter((one) => one.id !== id);
};
const running = (id: string) => {
  outcome(id, 'in_progress');
  return Response.json({ inProgress: true }, { status: 202 });
};

const sidebar = (sessionId: string) => (
  <QueryClientProvider client={new QueryClient()}>
    <ConfirmProvider>
      <StagedChangesSidebar
        sessionId={sessionId}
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
      />
    </ConfirmProvider>
  </QueryClientProvider>
);
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
async function confirmAll(count: number) {
  const name = `Confirm ${count === 1 ? '1 change' : `${count} changes`}`;
  await wait(50);
  fireEvent.click(screen.getByRole('button', { name }));
  await wait(50);
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name }));
  await wait(50);
}
const signs = () => screen.getAllByRole('status').map((one) => one.textContent);

beforeEach(() => {
  vi.useFakeTimers();
  [staged, confirmed, sent, returned, together, stopped] = [[], [], [], [], [], []];
  takes = () => Response.json({ oneByOne: true });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/pushed-changes')) {
        const isPushed = ({ outcome: how }: PushedChange) => how === 'pushed';
        return Response.json({
          changes: confirmed.filter(isPushed).slice(0, 50),
          pushedIds: confirmed.filter(isPushed).map(({ changeId }) => changeId),
          open: confirmed.filter((one) => !isPushed(one)),
          returned,
          more: false,
        });
      }
      if (url.includes('/sessions/')) return Response.json({ changes: staged, canDecide: true });
      if (url.endsWith('/stop')) {
        for (const id of stopped) back(id);
        return Response.json({ stopped });
      }
      if (url.endsWith('/confirmations')) {
        const ids = (JSON.parse(String(init?.body)) as { changes: { changeId: string }[] }).changes.map(({ changeId }) => changeId);
        together.push(ids);
        return takes(ids);
      }
      const id = url.split('/').at(-1)!;
      sent.push(id);
      return answers(id);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('a confirm of ads that take their time', () => {
  it('says nothing while one is in progress, also after ten minutes, and tells it done when Zernio says so', async () => {
    staged = [ad('a1')];
    answers = running;
    render(sidebar('long'));
    await confirmAll(1);
    expect(signs()).toEqual(['In progress']);
    await wait(10 * 60_000);
    expect(signs()).toEqual(['In progress']);
    expect(notices()).toEqual([]);
    outcome('a1', 'pushed');
    await wait(5_100);
    expect(notices()).toEqual(['1 change confirmed on the ad network.']);
    await wait(60_000);
    expect(notices()).toHaveLength(1);
  });

  it('sends all of one click with one call, and each one ends on its own', async () => {
    staged = [ad('b1', { createdAt: '2026-01-01' }), ad('b2', { createdAt: '2026-01-02' }), ad('b3', { createdAt: '2026-01-03' })];
    takes = taken();
    render(sidebar('two'));
    await confirmAll(3);
    expect(together).toEqual([['b1', 'b2', 'b3']]);
    expect(sent).toEqual([]);
    expect(signs()).toEqual(['In progress', 'In progress', 'In progress']);
    // One call: nothing to stop.
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    outcome('b1', 'pushed');
    outcome('b3', 'pushed');
    await wait(5_100);
    expect(signs()).toEqual(['In progress']);
    expect(notices()).toEqual([]);
    outcome('b2', 'failed', 'It failed. Nothing was created.');
    await wait(5_100);
    expect(notices()).toEqual(['1 of 3 changes failed.']);
    expect(screen.getByText('It failed. Nothing was created.')).toBeTruthy();
    expect(together).toHaveLength(1);
  });

  it('keeps one that Madison did not take, with its reason, not ticked', async () => {
    staged = [ad('h1'), ad('h2')];
    takes = (ids) => taken([], [{ changeId: 'h2', error: 'The values changed.', notSent: false }])(ids.filter((id) => id !== 'h2'));
    render(sidebar('refused'));
    await confirmAll(2);
    expect(signs().toSorted()).toEqual(['Failed', 'In progress']);
    expect(screen.getByText('The values changed.')).toBeTruthy();
    expect(screen.getByText('0 of 1 change selected')).toBeTruthy();
    outcome('h1', 'pushed');
    await wait(5_100);
    expect(notices()).toEqual(['1 of 2 changes not confirmed.']);
  });

  it('sends nothing twice when no answer came, and goes by the list', async () => {
    staged = [ad('i1'), ad('i2')];
    takes = (ids) => {
      taken()(ids);
      throw new TypeError('lost');
    };
    render(sidebar('lost'));
    await confirmAll(2);
    expect(signs()).toEqual(['In progress', 'In progress']);
    outcome('i1', 'pushed');
    outcome('i2', 'pushed');
    await wait(5_100);
    expect(notices()).toEqual(['2 changes confirmed on the ad network.']);
    expect([together.length, sent.length]).toEqual([1, 0]);
  });

  it('goes one by one with a Madison that cannot take them together', async () => {
    staged = [ad('j1', { createdAt: '2026-01-01' }), ad('j2', { createdAt: '2026-01-02' })];
    answers = running;
    render(sidebar('older'));
    await confirmAll(2);
    expect([together.length, sent]).toEqual([1, ['j1', 'j2']]);
    expect(signs()).toEqual(['In progress', 'In progress']);
  });

  it('tells a job that failed at once as failed, by the list', async () => {
    staged = [ad('f1')];
    answers = (id) => {
      outcome(id, 'failed', 'It failed. Nothing was created.');
      return Response.json({ error: 'It failed.', code: 'internal_error' }, { status: 502 });
    };
    render(sidebar('at-once'));
    await confirmAll(1);
    await wait(1_000);
    expect(notices()).toEqual(['The change failed.']);
  });

  it('tells a confirm whose time was over as not sent, and the change stays staged', async () => {
    staged = [ad('g1')];
    const error = 'Not confirmed. Zernio was too slow, so nothing was sent. Try again in a minute.';
    answers = () => Response.json({ error, code: 'temporarily_unavailable' }, { status: 503 });
    render(sidebar('too-late'));
    await confirmAll(1);
    await wait(1_000);
    expect(notices()).toEqual(['The change was not sent.']);
    expect(screen.getByText(error)).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Confirmed ad changes' })).toBeNull();
  });

  it('tells another 503 as not confirmed: it does not say that nothing was sent', async () => {
    staged = [ad('g1')];
    answers = () => Response.json({ error: 'Zernio is not there.', code: 'internal_error' }, { status: 503 });
    render(sidebar('other-503'));
    await confirmAll(1);
    await wait(1_000);
    expect(notices()).toEqual(['The change was not confirmed.']);
  });

  it('shows after a reload those that wait, also to a new page, and Stop leaves them staged and selected', async () => {
    staged = [ad('d1', { createdAt: '2026-01-01' }), ad('d2', { createdAt: '2026-01-02' })];
    takes = taken(['d2']);
    const { unmount } = render(sidebar('away'));
    await confirmAll(2);
    expect(signs().toSorted()).toEqual(['In progress', 'Waiting']);
    unmount();
    // Zernio still lists one that Madison did not send yet.
    staged = [ad('d2')];
    render(sidebar('away'));
    await wait(50);
    expect(signs().toSorted()).toEqual(['In progress', 'Waiting']);
    expect(screen.getByRole('button', { name: 'Waiting to send 1 change…' }).hasAttribute('disabled')).toBe(true);
    expect(screen.queryByRole('button', { name: /^Dismiss/ })).toBeNull();
    staged = [];
    stopped = ['d2'];
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await wait(50);
    expect(signs()).toEqual(['In progress', 'Staged']);
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Confirm 1 change' }).hasAttribute('disabled')).toBe(false);
    outcome('d1', 'pushed');
    await wait(5_100);
    expect(notices()).toEqual(['1 change confirmed on the ad network.']);
    expect([together.length, sent.length]).toEqual([1, 0]);
  });

  it('shows one that came back as staged with the reason, not ticked, and a new confirm of it starts clean', async () => {
    staged = [ad('k1'), ad('k2')];
    takes = taken(['k2']);
    render(sidebar('back'));
    await confirmAll(2);
    outcome('k1', 'pushed');
    back('k2', 'Not sent: the login changed.');
    await wait(5_100);
    expect(notices()).toEqual(['1 of 2 changes not sent.']);
    // The staged changes are read less often.
    await wait(30_000);
    expect(screen.getByText('Not sent: the login changed.')).toBeTruthy();
    expect(screen.getByText('0 of 1 change selected')).toBeTruthy();
    answers = (id) => {
      returned = [];
      return running(id);
    };
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }));
    await confirmAll(1);
    expect(sent).toEqual(['k2']);
    expect(signs()).toEqual(['In progress']);
    expect(notices()).toHaveLength(1);
  });

  it('gives back one that somebody stopped on another page: staged and selected, and the rest ends with its notice', async () => {
    staged = [ad('s1'), ad('s2')];
    takes = taken(['s2']);
    render(sidebar('elsewhere'));
    await confirmAll(2);
    back('s2');
    await wait(35_000);
    expect(signs()).toEqual(['In progress', 'Staged']);
    expect(screen.getByText('1 of 1 change selected')).toBeTruthy();
    outcome('s1', 'pushed');
    await wait(5_100);
    expect(notices()).toEqual(['1 change confirmed on the ad network.']);
  });

  it('tells the end of 60, which is more than one page of the list, and shows none of them as staged', async () => {
    const ids = Array.from({ length: 60 }, (_, at) => `m${at + 1}`);
    staged = ids.map((id) => ad(id));
    takes = taken();
    render(sidebar('sixty'));
    await confirmAll(60);
    for (const id of ids) outcome(id, 'pushed');
    // The list of the staged ones is older.
    staged = ids.map((id) => ad(id));
    await wait(21_000);
    expect(notices()).toEqual(['60 changes confirmed on the ad network.']);
    expect(screen.queryByRole('button', { name: /^Confirm/ })).toBeNull();
  });

  it('takes the tick from one that came back, also when the person had ticked it', async () => {
    staged = [ad('t1'), ad('t2')];
    takes = taken(['t2']);
    render(sidebar('ticked'));
    await wait(50);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select none' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }));
    await confirmAll(2);
    back('t2', 'Not sent: the login changed.');
    await wait(35_000);
    expect(screen.getByText('0 of 1 change selected')).toBeTruthy();
  });

  it('lets a person confirm a new one while others wait', async () => {
    outcome('l1', 'waiting');
    staged = [ad('l1'), ad('l2')];
    answers = running;
    render(sidebar('more'));
    await confirmAll(1);
    expect(sent).toEqual(['l2']);
    expect(signs().toSorted()).toEqual(['In progress', 'Waiting']);
  });

  it('shows after a reload what is staged, selected and with no word that it was sent', async () => {
    outcome('e1', 'in_progress');
    staged = [ad('e2')];
    render(sidebar('reloaded'));
    await wait(50);
    expect(signs()).toEqual(['In progress', 'Staged']);
    expect(screen.getByText('1 of 1 change selected')).toBeTruthy();
    await wait(5 * 60_000);
    expect(sent).toEqual([]);
  });
});

describe('the notice at the end of a batch', () => {
  const notice = (states: RowState[], outcomes: (PushedChange['outcome'] | 'not_sent' | null)[] = [], finished = true) => {
    const order = states.map((_, at) => ad(String(at)));
    const batch: Batch = {
      decision: states[0]?.decision ?? 'approve',
      order,
      states: new Map(states.map((state, at) => [String(at), state])),
      finished,
    };
    const standing = new Map(outcomes.flatMap((how, at) => (how ? [[String(at), how] as const] : [])));
    return batchNotice({ batch, standing })?.text ?? null;
  };
  const done = { kind: 'done', decision: 'approve' } as const;
  const started = { kind: 'started', decision: 'approve' } as const;
  const refused = { kind: 'failed', decision: 'approve', message: 'x', mayBeSent: false } as const;
  const lost = { ...refused, mayBeSent: true };
  const late = { ...refused, notSent: true };

  it.each([
    ['all done', [done, done], [], '2 changes confirmed on the ad network.'],
    ['one still runs', [done, started], [null, 'in_progress'], null],
    ['one that ran failed', [done, started], [null, 'failed'], '1 of 2 changes failed.'],
    ['the only one failed', [refused], ['failed'], 'The change failed.'],
    ['one was refused, and nobody read how it stands', [done, refused], [null, 'unknown'], '1 of 2 changes not confirmed.'],
    ['one was refused', [done, refused], [], '1 of 2 changes not confirmed.'],
    ['one was not sent', [done, late], [], '1 of 2 changes not sent.'],
    ['one was not sent, and an older confirm of it has no result', [late], ['unknown'], 'The change was not confirmed.'],
    ['no answer', [lost], [], 'The result of the change is unknown.'],
    ['no answer, and Zernio has it in progress', [lost], ['in_progress'], null],
    ['one still waits', [done, started], [null, 'waiting'], null],
    ['one came back', [done, started], [null, 'not_sent'], '1 of 2 changes not sent.'],
    ['one was refused, and an older confirm of it came back', [done, refused], [null, 'not_sent'], '1 of 2 changes not confirmed.'],
    ['no answer, and Zernio is done', [lost], ['pushed'], '1 change confirmed on the ad network.'],
    ['different problems', [done, refused, lost], [], '2 of 3 changes have a problem.'],
    ['a discard', [{ ...done, decision: 'reject' }], [], '1 change discarded.'],
    ['a discard that did not work', [{ ...refused, decision: 'reject' }], [], 'The change was not discarded.'],
  ] as [string, RowState[], (PushedChange['outcome'] | 'not_sent' | null)[], string | null][])('%s', (_name, states, outcomes, text) => {
    expect(notice(states, outcomes)).toBe(text);
    if (text) expect(text.length).toBeLessThan(50);
  });
  it('says nothing before the end', () => {
    expect(notice([done, { kind: 'running', decision: 'approve' }], [], false)).toBeNull();
  });
});
