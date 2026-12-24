// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';

import { BrainWaiting } from './BrainWaiting';

const RUN = '652f1c2e9b1e8a0012345678';
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('@/components/ui/sonner', () => ({ toast: toasts }));
/** `again`: what Try again answers; the run works after it. */
const show = (
  brainRun: string | null,
  run: object,
  { starter = true, mayBuild = true, outcome = 'done', again = () => Response.json({ sessionId: RUN }) } = {},
) => {
  let now = run;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const answer = again();
      if (answer.ok) now = { status: 'running', staged: [] };
      return answer;
    }
    return Response.json(
      String(url) === '/api/setup' ? { ads: [], story: { steps: [{ id: 'brain', outcome }], current: 'done', brainRun } } : now,
    );
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <BrainWaiting starter={starter} mayBuild={mayBuild} />
    </QueryClientProvider>,
  );
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('says that files of a build wait, with the way to publish them', async () => {
  show(RUN, { status: 'idle', staged: [{ path: 'CLAUDE.md', status: 'modified' }] });
  expect(await screen.findByText('1 brain file waits to be published.')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Open the chat' }).getAttribute('href')).toBe(`/chat?conversation=${RUN}`);
});

it('says nothing with no build, while one runs, and once its files are published', async () => {
  for (const [run, answer] of [
    [null, {}],
    [RUN, { status: 'running', staged: [{ path: 'CLAUDE.md', status: 'modified' }] }],
    [RUN, { status: 'idle', staged: [] }],
  ] as const) {
    show(run, answer);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(document.body.textContent).toBe('');
    cleanup();
  }
});

const REASON = 'Anthropic refused the key that Madison uses. The owner can change it in Settings.';
const OWN_REASON = 'Anthropic refused your key. Change it in Settings.';
const FAILED = { status: 'idle', staged: [], end: { text: REASON, error: true, failed: true } };

it('says that a build failed and why, and Try again starts it again', async () => {
  show(RUN, FAILED);
  expect(await screen.findByText('Madison could not finish your brain.')).toBeTruthy();
  expect(document.body.textContent).toContain(OWN_REASON);
  expect(document.body.textContent).not.toContain('to be published');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('Madison is building your brain.'));
  await vi.waitFor(() => expect(document.body.textContent).toBe(''));
});

it('says it with the files that wait, and keeps the bar when Madison did not start again', async () => {
  const again = () => Response.json({ error: 'Madison is not logged in to Claude now.' }, { status: 409 });
  show(RUN, { ...FAILED, staged: [{ path: 'CLAUDE.md', status: 'modified' }] }, { starter: false, again });
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  await vi.waitFor(() =>
    expect(toasts.error).toHaveBeenCalledWith('Madison did not start again', { description: 'Madison is not logged in to Claude now.' }),
  );
  expect(document.body.textContent).toContain(`${OWN_REASON} 1 brain file waits to be published.`);
});

it('follows a build that works: why it failed, and the files that come after its end, come to the page by themselves', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    let reads = 0;
    vi.stubGlobal('fetch', async (url: string) => {
      if (String(url) === '/api/setup') return Response.json({ ads: [], story: { steps: [], current: 'done', brainRun: RUN } });
      reads += 1;
      if (reads === 1) return Response.json({ status: 'running', staged: [] });
      return Response.json(reads === 2 ? FAILED : { ...FAILED, staged: [{ path: 'CLAUDE.md', status: 'modified' }] });
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BrainWaiting starter mayBuild />
      </QueryClientProvider>,
    );
    await vi.waitFor(() => expect(reads).toBe(1));
    expect(document.body.textContent).toBe('');
    await vi.advanceTimersByTimeAsync(10_100);
    expect(await screen.findByText('Madison could not finish your brain.')).toBeTruthy();
    await vi.advanceTimersByTimeAsync(10_100);
    expect(await screen.findByText(/1 brain file waits to be published\./)).toBeTruthy();
    // It is over: the reads end.
    await vi.advanceTimersByTimeAsync(60_000);
    const last = reads;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads).toBe(last);
  } finally {
    vi.useRealTimers();
  }
});

it('gives Try again to the person who does the set-up only, and says nothing once the brain is filled another way', async () => {
  show(RUN, FAILED, { mayBuild: false });
  expect(await screen.findByText('Madison could not finish your brain.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  expect(document.body.textContent).toContain(REASON);
  cleanup();
  // A part of its files is published: the reason stays, as the brain can miss the rest.
  show(RUN, FAILED, { starter: false, outcome: 'running' });
  expect(await screen.findByText('Madison could not finish your brain.')).toBeTruthy();
  expect(document.body.textContent).toContain(OWN_REASON);
  cleanup();
  show(RUN, FAILED, { starter: false });
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(document.body.textContent).toBe('');
});

it('says that a build was stopped while the brain misses it, with Try again', async () => {
  const stopped = { status: 'idle', staged: [], end: { text: 'The build was stopped.', error: false, failed: false, stopped: true } };
  show(RUN, stopped);
  expect(await screen.findByText('The build was stopped.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  cleanup();
  show(RUN, stopped, { starter: false });
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(document.body.textContent).toBe('');
});
