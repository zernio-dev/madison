// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AdsConnection, SetupAnswer, StoryOutcome } from '@madison/core/madison';
import { storyOf } from '@madison/core/madison/setup/story';

import { SetupPage } from './SetupPage';
import { rememberLogin } from './started-login';

vi.mock('next/navigation', () => ({
  usePathname: () => '/setup',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const ad = (platform: 'google' | 'meta'): AdsConnection => ({
  platform,
  state: 'missing',
  customerId: null,
  name: null,
  adAccountName: null,
  issues: [],
});
const live: SetupAnswer = {
  claude: { state: 'ok', setup: 'computer', kind: 'login', setting: null, plan: 'max' },
  claudeCode: null,
  agentDown: false,
  agentHasKey: true,
  zernio: 'connected',
  ads: [ad('google'), ad('meta')],
  complete: false,
  attention: true,
  zernioKey: { source: 'stored', last4: 'wxyz', canStore: true },
  company: { name: 'Dani Bikes', asksName: false },
  earlierData: null,
  story: null,
  nextRuns: null,
};
let asked: string[];
const open = (connect?: StoryOutcome) => {
  const answer = { ...live, story: storyOf({ record: { outcomes: connect ? { connect } : {}, brainRun: null }, live }) };
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      asked.push(String(input));
      if (String(input).startsWith('/api/setup?') || input === '/api/setup') return Response.json(answer);
      if (input === '/api/brain') return Response.json({ starter: true, nodes: [], edges: [] });
      return Response.json({ error: 'not in this test' }, { status: 500 });
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SetupPage firstRun />
    </QueryClientProvider>,
  );
};

beforeEach(() => {
  localStorage.clear();
  asked = [];
  window.history.replaceState(null, '', '/setup');
  rememberLogin({ state: 'a'.repeat(32), platform: 'google', again: false, told: true });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('a reload on the first step says that the login was not finished, and the way on without an ad account stays', async () => {
  open();
  expect(await screen.findByText('The Google Ads login was not finished.')).toBeTruthy();
  const goOn = screen.getByRole('button', { name: 'Continue without an ad account' }) as HTMLButtonElement;
  expect(goOn.disabled).toBe(false);
  expect(asked.filter((url) => url.startsWith('/api/setup/connect'))).toEqual([]);
});

it('a person who went on without an ad account stays on their step after a reload', async () => {
  open('no_ad_account');
  expect(await screen.findByRole('region', { name: /^Step [2-9] of / })).toBeTruthy();
  expect(screen.queryByText(/was not finished/)).toBeNull();
});
