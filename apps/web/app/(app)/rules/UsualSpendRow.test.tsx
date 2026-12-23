// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CheckSettingsAnswer, UsualSpend } from '@madison/core/madison/setup/check-settings-contract';
import type { UserRule } from '@madison/core/madison/user-rules/contract';
import { type DiagramSource, diagramOf } from '@madison/core/madison/user-rules/rule-diagram';

import { UsualSpendRow } from './UsualSpendRow';

const source = (condition: object): DiagramSource =>
  ({
    status: 'active',
    trigger: { type: 'schedule', every: '1h' },
    subjects: { each: 'campaign' },
    conditions: { all: [condition] },
    alert: {},
    steps: [{ type: 'notify.send' }],
  }) as DiagramSource;
const MONEY = source({ metric: 'spend', window: 'last_3d', op: '>', value: 100 });
const answerWith = (spend: Partial<UsualSpend>, canChange = true): CheckSettingsAnswer => ({
  spend: [{ customerId: 'g1', currency: 'EUR', amount: 1200, from: 'account', waits: false, ...spend }],
  times: { timeZone: 'UTC', daily: { hour: 6 }, weekly: 'off' },
  nextRuns: { hourly: null, daily: null, weekly: null, timeZone: 'UTC' },
  alertsBehind: false,
  canChange,
});

let answer: CheckSettingsAnswer | null;
let sent: { url: string; method: string; body: unknown }[];
beforeEach(() => {
  sent = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!init?.method || init.method === 'GET') return answer ? Response.json(answer) : new Response('{}', { status: 500 });
      sent.push({ url: String(input), method: init.method, body: JSON.parse(String(init.body)) });
      return Response.json(answerWith({ from: 'account' }));
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function show(rule: DiagramSource = MONEY, customerId = 'g1') {
  const row = { customerId, diagram: diagramOf(rule) } as Pick<UserRule, 'customerId' | 'diagram'>;
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <UsualSpendRow rule={row} />
    </QueryClientProvider>,
  );
}

describe('the usual spend of a check', () => {
  it('shows the number in use, with nothing to type or to clear', async () => {
    answer = answerWith({});
    show();
    expect(await screen.findByText('Madison sets the money limits of its checks for your usual spend: 1,200 EUR a day.')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('is not there for a check that takes any spend', async () => {
    answer = answerWith({});
    show(source({ metric: 'spend', window: 'last_3d', op: '>=', value: 0 }));
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await new Promise((done) => setTimeout(done, 20));
    expect(screen.queryByText(/usual spend/)).toBeNull();
  });

  it('says when some checks still have the limits of the number before', async () => {
    answer = answerWith({ waits: true });
    show();
    expect(
      await screen.findByText(
        'Madison sets the money limits of its checks for your usual spend: 1,200 EUR a day. Some checks still have older limits, such as one with an open alert.',
      ),
    ).toBeTruthy();
  });

  it('says that the spend of a new account is not known yet', async () => {
    answer = answerWith({ from: 'default', amount: 100 });
    show();
    expect(
      await screen.findByText('Madison sets the money limits of its checks for a spend of 100 EUR a day, until it knows your usual spend.'),
    ).toBeTruthy();
  });

  it('lets an owner clear a number that a person set, and a member only read it', async () => {
    answer = answerWith({ from: 'person' });
    show();
    expect(
      await screen.findByText('Madison sets the money limits of its checks for a spend of 1,200 EUR a day, set by hand.'),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(sent).toEqual([{ url: '/api/settings/checks/spend', method: 'DELETE', body: { customerId: 'g1' } }]);
    expect(await screen.findByText('Madison sets the money limits of its checks for your usual spend: 1,200 EUR a day.')).toBeTruthy();
    cleanup();
    answer = answerWith({ from: 'person' }, false);
    show();
    expect(await screen.findByText(/set by hand/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows nothing for a check with no money limit, another account, or settings that cannot be read', async () => {
    answer = answerWith({});
    for (const node of [
      () => show(source({ metric: 'clicks', window: 'last_3d', op: '>', value: 100 })),
      () => show(source({ metric: 'spend', window: 'last_3d', op: '>', value: 2, compareTo: 'usual' })),
      () => show(MONEY, 'other'),
    ]) {
      const { container } = node();
      await waitFor(() => expect(fetch).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(container.textContent).toBe('');
      cleanup();
    }
    answer = null;
    const { container } = show();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.textContent).toBe('');
  });
});
