// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfirmContext } from '@/components/ui/confirm-context';
import { runBatch } from './ad-batch';
import { DEMO_AD_CHANGES } from './demo-ad-changes';
import { StagedChangesSidebar } from './StagedChangesSidebar';

const h = vi.hoisted(() => ({ toast: { success: vi.fn(), error: vi.fn() }, panel: vi.fn(), confirm: vi.fn(), read: vi.fn() }));
vi.mock('@/components/ui/sonner', () => ({ toast: h.toast }));
vi.mock('./AdChangesPanel', async () => {
  const { useContext } = await import('react');
  const { ConfirmContext } = await import('@/components/ui/confirm-context');
  return {
    AdChangesPanel: (props: unknown) => {
      h.panel(props);
      h.confirm(useContext(ConfirmContext));
      return null;
    },
    useStagedAdChanges: (input: unknown) => {
      h.read(input);
      return { data: { changes: [] }, isLoading: false, error: null };
    },
  };
});
// Their list has its own tests (PushedChanges.test.tsx).
vi.mock('./PushedChanges', async (original) => ({
  ...(await original<object>()),
  usePushedChanges: () => ({ changes: [], open: [], pushedIds: [], returned: [], refetch: async () => {} }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const REFUSAL = 'This change makes the instructions every chat loads 40,412 bytes, over the limit of 40,000.';

const FILE = { path: 'knowledge/guidelines.md', status: 'modified' as const, additions: 1, deletions: 0, diff: '' };

function sidebar({
  decisionError,
  staged = [FILE],
  onDecide = () => {},
  lastDecision = null,
  reports = [],
}: {
  decisionError: string | null;
  staged?: (typeof FILE)[];
  onDecide?: (decision: 'approve' | 'reject') => void;
  lastDecision?: ComponentProps<typeof StagedChangesSidebar>['lastDecision'];
  reports?: ComponentProps<typeof StagedChangesSidebar>['reports'];
}) {
  return (
    <StagedChangesSidebar
      sessionId="s1"
      staged={staged}
      lastDecision={lastDecision}
      busy={false}
      deciding={false}
      decisionError={decisionError}
      width={{ width: 320 } as never}
      onDecide={onDecide}
      plan={null}
      reports={reports}
      onOpenReport={() => {}}
    />
  );
}

vi.mock('@/components/ui/resize-handle', () => ({ ResizeHandle: () => null }));

describe('StagedChangesSidebar knowledge', () => {
  it('shows a file that changed in the brain against the edit, and publishes over it as the person saw it, or discards', () => {
    const onDecide = vi.fn();
    const changed = { ...FILE, diff: '--- a/x\n+++ b/x\n@@ -1,1 +1,1 @@\n-theirs\n+mine', now: 'e2', whole: true };
    const conflict = { version: 'm1', files: [changed] };
    render(
      <StagedChangesSidebar
        {...sidebar({ decisionError: 'knowledge/guidelines.md changed', onDecide, staged: [FILE, { ...FILE, path: 'knowledge/b.md' }] })
          .props}
        conflict={conflict}
      />,
    );
    const files = screen.getByRole('list', { name: 'Files that changed in the brain' });
    expect(files.textContent).toContain('theirs');
    expect(files.textContent).toContain('mine');
    // The other staged file stays in its own list, and the plain refusal is not shown twice.
    expect(screen.getByRole('list', { name: 'Staged files' }).textContent).toContain('knowledge/b.md');
    expect(screen.queryByText('knowledge/guidelines.md changed')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Publish my version' }));
    expect(onDecide).toHaveBeenCalledWith('approve', conflict);
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(onDecide).toHaveBeenLastCalledWith('reject', conflict);
  });

  it('says that a change is not shown, or only a part of it, also while the rows are closed', () => {
    const none = { ...FILE, diff: 'Binary file x modified', now: 'e2', whole: false };
    const files = [
      { ...none, path: 'assets/a.png' },
      { ...none, path: 'knowledge/long.md', diff: '--- a/x\n+++ b/x\n@@ -1,1 +1,1 @@\n-a\n… (truncated)' },
      { ...none, path: 'knowledge/gone.md', status: 'deleted' as const },
      { ...none, path: 'knowledge/end.md', diff: '--- a/x\n+++ b/x', whole: true },
    ];
    render(<StagedChangesSidebar {...sidebar({ decisionError: null }).props} conflict={{ version: 'm1', files }} conflictAgain />);
    expect(screen.getByText(/4 files changed in the brain again since you looked/)).toBeTruthy();
    const rows = [...screen.getByRole('list', { name: 'Files that changed in the brain' }).children].map((row) => row.textContent);
    expect(rows[0]).toContain('the change is not shown here. Publishing replaces the newer file');
    expect(rows[1]).toContain('Only the first part of the change is shown here');
    expect(rows[2]).toContain('Publishing removes the newer file');
    expect(rows[3]).toContain('characters that do not show');
  });

  it('says in the closed row of a staged file that its change is not shown, or only a part of it', () => {
    const row = (name: string, diff: string) => ({ ...FILE, path: `knowledge/${name}.md`, diff });
    const lines = '--- a/x\n+++ b/x\n@@ -1,1 +1,1 @@\n-a\n+b';
    const staged = [
      row('whole', lines),
      row('long', `${lines}\n… (truncated)`),
      row('big', 'File knowledge/big.md modified: too big to show a diff'),
      row('large', 'This file is too large to show. Publish includes this change.'),
      row('left-out', '… (diff left out: this change is too big to show here)'),
      row('end', '--- a/x\n+++ b/x'),
    ];
    render(sidebar({ decisionError: null, staged }));
    const rows = [...screen.getByRole('list', { name: 'Staged files' }).children];
    expect(rows.map((one) => one.querySelector('button')!.getAttribute('aria-expanded'))).toEqual(rows.map(() => 'false'));
    const none = 'This file is too big, or not text, so the change is not shown here.';
    expect(rows.map((one) => one.querySelector('p')?.textContent ?? null)).toEqual([
      null,
      'Only the first part of the change is shown here.',
      none,
      none,
      none,
      'The two differ only in the end of the last line, or in characters that do not show.',
    ]);
    expect(screen.getByRole('button', { name: 'Publish' }).hasAttribute('disabled')).toBe(false);
  });

  it('says why a publish was refused and keeps the file there to publish again', () => {
    const onDecide = vi.fn();
    const { rerender } = render(sidebar({ decisionError: null, onDecide }));
    expect(screen.queryByText(REFUSAL)).toBeNull();
    rerender(sidebar({ decisionError: REFUSAL, onDecide }));
    expect(screen.getByText(REFUSAL)).toBeTruthy();
    expect(screen.getByTitle('knowledge/guidelines.md')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    expect(onDecide).toHaveBeenCalledWith('approve');
    // Someone else decided on the files: the old refusal is about nothing.
    rerender(sidebar({ decisionError: REFUSAL, staged: [], onDecide }));
    expect(screen.queryByText(REFUSAL)).toBeNull();
  });
});

describe('StagedChangesSidebar with nothing to show', () => {
  it('is not drawn at all: no panel, and no space for one', () => {
    const { container } = render(sidebar({ decisionError: null, staged: [] }));
    expect(container.innerHTML).toBe('');
    expect(screen.queryByRole('complementary', { name: 'Changes' })).toBeNull();
  });
  it('comes when a file is staged, and goes when it is decided, and tells the result in a toast', () => {
    const { rerender, container } = render(sidebar({ decisionError: null, staged: [] }));
    rerender(sidebar({ decisionError: null }));
    expect(screen.getByLabelText('Changes')).toBeTruthy();
    const decision = {
      kind: 'committed' as const,
      files: ['knowledge/guidelines.md'],
      sha: 'abcdef1234',
      pushed: true,
      by: null,
      error: null,
    };
    rerender(sidebar({ decisionError: null, staged: [], lastDecision: decision as never }));
    expect(container.innerHTML).toBe('');
    expect(h.toast.success).toHaveBeenCalledWith('Published abcdef1 to main', expect.anything());
    // The cloud publishes to the workspace's brain store: its session.committed has no sha.
    rerender(sidebar({ decisionError: null }));
    rerender(sidebar({ decisionError: null, staged: [], lastDecision: { ...decision, sha: null, by: null } as never }));
    expect(h.toast.success).toHaveBeenLastCalledWith('Published to the brain', expect.anything());
  });
  it('does not tell a decision that comes with the history of a conversation, after the sidebar was drawn with nothing', () => {
    const decision = { kind: 'discarded' as const, files: ['a.md'], sha: null, pushed: false, by: null, error: null };
    const { rerender } = render(sidebar({ decisionError: null, staged: [] }));
    rerender(sidebar({ decisionError: null, staged: [], lastDecision: decision as never }));
    expect(h.toast.success).not.toHaveBeenCalled();
  });
  it('does not tell an old decision again when it is first drawn', () => {
    const decision = { kind: 'discarded' as const, files: ['a.md'], sha: null, pushed: false, by: null, error: null };
    render(sidebar({ decisionError: null, lastDecision: decision as never }));
    expect(h.toast.success).not.toHaveBeenCalled();
  });
  it('stays for a report, which it lists', () => {
    render(sidebar({ decisionError: null, staged: [], reports: [{ reportId: 'r1', title: 'Weekly report', summary: null }] as never }));
    expect(screen.getByLabelText('Changes')).toBeTruthy();
  });
});

describe('StagedChangesSidebar demo ad changes', () => {
  const panelDecide = () => {
    const props = h.panel.mock.lastCall?.[0] as { decide?: (input: unknown) => Promise<void> } | undefined;
    return props?.decide;
  };

  it('never hands demo changes the real decide call, even with no fake given', async () => {
    render(
      <StagedChangesSidebar
        sessionId={null}
        demoAdChanges={[DEMO_AD_CHANGES.budget]}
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
      />,
    );
    await expect(panelDecide()?.({ changeId: DEMO_AD_CHANGES.budget.id, decision: 'approve' })).rejects.toThrow(
      'Demo data cannot be decided.',
    );
  });

  it("a real conversation decides with the real call, which names the conversation's id", async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ ok: true }));
    vi.stubGlobal('fetch', fetch);
    try {
      render(sidebar({ decisionError: null }));
      fireEvent.click(screen.getByRole('tab', { name: 'Ads' }));
      await panelDecide()?.({ changeId: DEMO_AD_CHANGES.budget.id, decision: 'reject' });
      expect(fetch.mock.calls.map(([url, init]) => [url, JSON.parse(String(init?.body))])).toEqual([
        [`/api/ad-changes/${DEMO_AD_CHANGES.budget.id}`, { decision: 'reject', sessionId: 's1', showsProgress: true }],
      ]);
      expect((h.panel.mock.lastCall?.[0] as { canDecide?: boolean } | undefined)?.canDecide).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("gives the Ads tab the app's one confirm dialog (AppProviders mounts it), not a second one of its own", () => {
    const appConfirm = vi.fn(async () => true);
    render(<ConfirmContext.Provider value={appConfirm}>{sidebar({ decisionError: null })}</ConfirmContext.Provider>);
    fireEvent.click(screen.getByRole('tab', { name: 'Ads' }));
    expect(h.confirm.mock.lastCall?.[0]).toBe(appConfirm);
  });
});

it('stops the timed read of the ad changes while a batch sends, and tells its end', async () => {
  render(sidebar({ decisionError: null }));
  expect(h.read.mock.lastCall![0]).toMatchObject({ paused: false });
  let answer = () => {};
  const { sessionId } = h.panel.mock.lastCall![0] as { sessionId: string | null };
  const batch = {
    chat: sessionId ?? 'demo',
    decision: 'approve' as const,
    changes: [DEMO_AD_CHANGES.budget],
    decide: () => new Promise<void>((resolve) => (answer = resolve)),
    onRefused: () => {},
    onDecided: () => {},
  };
  let ran = Promise.resolve();
  act(() => void (ran = runBatch(batch)));
  expect(h.read.mock.lastCall![0]).toMatchObject({ paused: true });
  expect(h.toast.success).not.toHaveBeenCalled();
  await act(async () => {
    answer();
    await ran;
  });
  expect(h.read.mock.lastCall![0]).toMatchObject({ paused: false });
  expect(h.toast.success).toHaveBeenCalledExactlyOnceWith('1 change confirmed on the ad network.', expect.anything());
});
