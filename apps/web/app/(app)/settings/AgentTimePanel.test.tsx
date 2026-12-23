// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentTimePanel } from './AgentTimePanel';

vi.mock('@/hooks/use-viewer-time-zone', () => ({ useViewerTimeZone: () => 'Europe/Madrid' }));

const show = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AgentTimePanel />
    </QueryClientProvider>,
  );

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("today's agent time in Settings", () => {
  it('says what is used, the total, and when it starts again in the time of the viewer', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-21T15:00:00Z'), toFake: ['Date'] });
    const fetch = vi.fn(async (_url: string) =>
      Response.json({ usedSeconds: 5100, totalSeconds: 7200, resetsAt: '2026-12-22T00:00:00.000Z' }),
    );
    vi.stubGlobal('fetch', fetch);
    show();
    expect(await screen.findByText(/1 hour 25 minutes of 2 hours used today\./)).toBeTruthy();
    expect(screen.getByText('It starts again tomorrow at 01:00.')).toBeTruthy();
    expect(screen.getByRole('progressbar', { name: 'Agent time used today' }).getAttribute('aria-valuenow')).toBe('5100');
    expect(String(fetch.mock.calls[0]![0])).toBe('/api/settings/agent-time');
  });

  it('never says more than the total: a run can end a little over it', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ usedSeconds: 7300, totalSeconds: 7200, resetsAt: '2026-12-22T00:00:00.000Z' }));
    show();
    expect(await screen.findByText(/2 hours of 2 hours used today\./)).toBeTruthy();
  });

  it('says that a workspace with no hours has no agent time', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ usedSeconds: 0, totalSeconds: 0, resetsAt: '2026-12-22T00:00:00.000Z' }));
    show();
    expect(await screen.findByText('This workspace has no agent time.')).toBeTruthy();
    expect(screen.queryByText(/starts again/)).toBeNull();
  });

  it('says when it could not be read, and reads it again', async () => {
    let fails = true;
    vi.stubGlobal('fetch', async () =>
      fails
        ? Response.json({ message: 'Madison could not read the agent time of today. Try again in a minute.' }, { status: 503 })
        : Response.json({ usedSeconds: 0, totalSeconds: 7200, resetsAt: '2026-12-22T00:00:00.000Z' }),
    );
    show();
    expect(await screen.findByText(/could not read the agent time/)).toBeTruthy();
    fails = false;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/0 minutes of 2 hours used today\./)).toBeTruthy();
  });
});
