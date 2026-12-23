// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';

import { BrainWaiting } from './BrainWaiting';

const RUN = '652f1c2e9b1e8a0012345678';
const show = (brainRun: string | null, run: object) => {
  vi.stubGlobal('fetch', async (url: string) =>
    Response.json(String(url) === '/api/setup' ? { ads: [], story: { steps: [], current: 'done', brainRun } } : run),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <BrainWaiting />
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
