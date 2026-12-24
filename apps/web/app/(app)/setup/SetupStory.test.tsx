// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdsConnection, SetupAnswer, StoryOutcome, StoryStepId } from '@madison/core/madison';
import { storyOf } from '@madison/core/madison/setup/story';

import { Connections } from './Connections';
import { SetupPage } from './SetupPage';

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
/** `window.location.replace`: a full load. */
const load = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  usePathname: () => '/setup',
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
const toasts = vi.hoisted(() => ({ dismiss: vi.fn(), open: [] as { id: string; duration?: number }[] }));
vi.mock('@/components/ui/sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), dismiss: toasts.dismiss, getToasts: () => toasts.open },
}));

const ads = (platform: 'google' | 'meta', over: Partial<AdsConnection> = {}): AdsConnection => ({
  platform,
  state: 'connected',
  customerId: '123',
  name: 'Acme Ads',
  adAccountName: null,
  issues: [],
  ...over,
});
const live = (over: Partial<SetupAnswer> = {}): SetupAnswer => ({
  claude: { state: 'ok', setup: 'computer', kind: 'login', setting: null, plan: 'max' },
  claudeCode: null,
  agentDown: false,
  agentHasKey: true,
  zernio: 'connected',
  ads: [ads('google'), ads('meta', { state: 'missing', customerId: null, name: null })],
  complete: true,
  attention: false,
  zernioKey: { source: 'stored', last4: 'wxyz', canStore: true },
  company: { name: 'Dani Bikes', asksName: false },
  earlierData: null,
  story: null,
  nextRuns: { hourly: '2026-12-20T17:07:00.000Z', daily: '2026-12-21T06:20:00.000Z', weekly: null, timeZone: 'UTC' },
  ...over,
});

/** The fake server: it keeps the outcomes as the real one does, and answers the story from them. */
let outcomes: Partial<Record<StoryStepId, StoryOutcome>>;
let base: SetupAnswer;
/** The chat of a brain build, and what its route answers. */
let brainRun: string | null;
let brainDown = false;
let run: object;
let posts: Array<{ url: string; body: unknown }>;
const answer = (): SetupAnswer => ({
  ...base,
  story: storyOf({ record: { outcomes, brainRun }, live: base }),
});
const suggestion = {
  id: '123:cpa-high',
  key: 'cpa-high',
  customerId: '123',
  platform: 'google',
  name: 'Cost per conversion too high',
  why: 'Alerts above 36.75 USD over 7 days.',
  draft: {
    customerId: '123',
    name: 'Cost per conversion too high',
    level: 'campaign',
    every: '1d',
    times: [],
    scope: { campaignIds: [], excludedCampaignIds: [], adSetIds: [], adIds: [] },
    quietHours: null,
    filters: [],
    match: 'all',
    conditions: [],
    confirmChecks: 1,
    change: null,
  },
};
let suggestions: (typeof suggestion)[];
/** What the server says of Madison's own alerts. */
let alerts: object[];
/** What a look at the set-up answers. */
let setupAnswer: (url: string) => Response | Promise<Response>;
let zernioDown: boolean;
/** The Zernio connection of a hosted workspace, or null where it works with an API key. */
let zernioLogin: Record<string, unknown> | null;
let keysRead = 0;
/** The keys of a hosted workspace with no Zernio connection, or null for no answer. */
let cloudKeys: Record<string, unknown> | null;
/** What Zernio lists for a platform that is connected. */
let adAccounts: unknown[];
/** What the save of a step waits for. */
let storySave: () => Promise<void>;
let letStorySave: () => void;
beforeEach(() => {
  window.history.replaceState(null, '', '/setup');
  outcomes = {};
  brainRun = null;
  brainDown = false;
  base = live();
  posts = [];
  suggestions = [suggestion];
  alerts = [];
  setupAnswer = () => Response.json(answer());
  zernioDown = false;
  zernioLogin = null;
  keysRead = 0;
  cloudKeys = null;
  adAccounts = [];
  storySave = async () => {};
  window.sessionStorage.clear();
  load.mockClear();
  // jsdom loads no page. The rest of the address stays the real one.
  const { location } = window;
  const read = (_: object, key: string) => (key === 'replace' ? load : location[key as keyof Location]);
  vi.stubGlobal('location', new Proxy({}, { get: read }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      if (init?.method === 'POST') posts.push({ url, body });
      if (url === '/api/setup/story') {
        await storySave();
        outcomes = { ...outcomes, [body!.step as StoryStepId]: body!.outcome as StoryOutcome } as typeof outcomes;
        return Response.json({ story: answer().story });
      }
      if (url === '/api/setup/done') return Response.json({ ok: true });
      if (url === `/api/setup/brain/${brainRun}`) return Response.json(run);
      if (url === '/api/brain' && brainDown) return Response.json({ error: 'Not now.' }, { status: 502 });
      if (url === '/api/brain') return Response.json({ starter: true, nodes: [], edges: [] });
      if (zernioDown && url.startsWith('/api/rules/'))
        return Response.json({ error: 'Zernio did not answer. Try again.' }, { status: 502 });
      if (url === '/api/rules/suggestions') {
        if (init?.method === 'POST') {
          suggestions = [];
          return Response.json({ rule: { id: 'r' } }, { status: 201 });
        }
        return Response.json({ items: suggestions, canWrite: true, readOnlyBecause: null });
      }
      if (url.startsWith('/api/setup/rules')) return Response.json({ rules: alerts });
      if (url === '/api/rules/options')
        return Response.json({
          accounts: [{ customerId: '123', platform: 'google', options: { every: ['1h'], filterOps: [], levels: [] } }],
        });
      if (url.startsWith('/api/setup/ad-accounts')) return Response.json({ adAccounts });
      if (url.replace('?look=quick', '') === '/api/setup') return setupAnswer(url);
      if (url === '/api/settings/keys' && zernioLogin) {
        keysRead += 1;
        const none = { state: 'none' };
        return Response.json({
          keys: { zernio: none, anthropic: none, openai: none, gemini: none },
          model: { provider: 'claude', model: null },
          canStore: true,
          canChange: true,
          zernioLogin,
        });
      }
      if (url === '/api/settings/keys' && cloudKeys) return Response.json(cloudKeys);
      if (url === '/api/settings/keys/anthropic' && init?.method === 'PUT') {
        base = { ...base, claude: { ...base.claude!, state: 'ok' }, modelNone: undefined };
        return Response.json({ ...cloudKeys, checked: true });
      }
      return Response.json({ error: `no ${url}` }, { status: 404 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const open = ({ asked }: { asked?: string } = {}) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SetupPage firstRun asked={asked} />
    </QueryClientProvider>,
  );
/** A person with a model has four steps, and one without it three: the brain needs the model. */
const at = (number: number, title: string, of = 4) => screen.findByRole('region', { name: `Step ${number} of ${of}: ${title}` });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const stored = () => posts.filter(({ url }) => url === '/api/setup/story').map(({ body }) => body);

describe('while Zernio has not answered yet', () => {
  const NOT_YET = { state: 'unknown' as const, name: null, checking: true as const };
  const waiting = (over: Partial<SetupAnswer> = {}) =>
    live({ zernio: 'unknown', later: true, ads: [ads('google', NOT_YET), ads('meta', { ...NOT_YET, customerId: null })], ...over });
  let answerFull: (response: Response) => void;
  const openSlow = () => {
    base = waiting();
    setupAnswer = (url) => (url.includes('look=quick') ? Response.json(answer()) : new Promise((resolve) => (answerFull = resolve)));
    open();
  };
  /** Zernio answers, and so does each later look. */
  const zernioSays = async (now: SetupAnswer) => {
    base = now;
    setupAnswer = () => Response.json(answer());
    await vi.waitFor(() => expect(answerFull).toBeDefined());
    answerFull(Response.json(answer()));
  };
  beforeEach(() => {
    answerFull = undefined as never;
  });

  it('shows the step with "Checking…" on each row, and no state, no button and no error', async () => {
    openSlow();
    const step = within(await at(1, 'Connect your ads'));
    expect(step.getAllByText('Checking…')).toHaveLength(2);
    for (const text of ['Connected', 'Not known', 'No answer', /does not answer/, 'Choose an ad account first.'])
      expect(step.queryByText(text)).toBeNull();
    expect(step.getAllByRole('button').map(({ textContent }) => textContent)).toEqual(['Continue']);
    await zernioSays(live());
    expect(await step.findByText('Connected')).toBeTruthy();
    expect(step.queryByText('Checking…')).toBeNull();
  });

  it('keeps a press on Continue until the answer is there, and then goes on', async () => {
    openSlow();
    await at(1, 'Connect your ads');
    press('Continue');
    expect((screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement).disabled).toBe(true);
    expect(stored()).toEqual([]);
    await zernioSays(live());
    await at(2, 'Teach Madison your company');
    expect(stored()).toEqual([{ step: 'connect', outcome: 'done' }]);
  });

  it('brings the step of the brain when the answer about the model came late', async () => {
    outcomes = { connect: 'done' };
    base = live({ claude: null });
    const quick = answer();
    base = live();
    setupAnswer = (url) => Response.json(url.includes('look=quick') ? { ...quick, later: true } : answer());
    open();
    expect(await at(2, 'Teach Madison your company')).toBeTruthy();
  });

  it('does not go on after a press when the login has ended, and shows it', async () => {
    openSlow();
    const step = within(await at(1, 'Connect your ads'));
    press('Continue');
    await zernioSays(live({ ads: [ads('google', { state: 'reconnect' }), ads('meta', { state: 'missing', customerId: null })] }));
    expect(await step.findByRole('button', { name: 'Reconnect Google Ads' })).toBeTruthy();
    expect(stored()).toEqual([]);
  });

  it.each([
    [
      'ends with no answer of Zernio',
      () =>
        Response.json({ ...answer(), ...live({ zernio: 'unknown', ads: [ads('google', { state: 'unknown' })] }), story: answer().story }),
    ],
    ['fails', () => Response.json({ error: 'down' }, { status: 502 })],
  ])('says what it says today when the full look %s', async (_how, full) => {
    openSlow();
    const step = within(await at(1, 'Connect your ads'));
    await vi.waitFor(() => expect(answerFull).toBeDefined());
    answerFull(full());
    expect(await step.findByText('Zernio does not answer. Madison tries again.')).toBeTruthy();
    expect(step.queryByText('Checking…')).toBeNull();
  });

  it('does not ask for a choice of an ad account while Zernio gives no answer', async () => {
    const none = { state: 'unknown' as const, name: null, customerId: null };
    base = live({ zernio: 'unknown', ads: [ads('google', none), ads('meta', none)] });
    open();
    const step = within(await at(1, 'Connect your ads'));
    expect(await step.findByText('Wait for Zernio to answer.')).toBeTruthy();
    expect(step.queryByText('Choose an ad account first.')).toBeNull();
  });
});

describe('the set-up as a story', () => {
  it('walks the four steps in order, with one way on in each, and the last one opens the app', async () => {
    open();
    await at(1, 'Connect your ads');
    expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull();
    press('Continue');
    const brain = await at(2, 'Teach Madison your company');
    // Nothing in the brain yet: Build is the main button, and Skip the way past it.
    expect(within(brain).queryByRole('button', { name: 'Continue' })).toBeNull();
    press('Skip');
    const rules = await at(3, 'Choose your starter alerts');
    expect(await screen.findByText('Cost per conversion too high')).toBeTruthy();
    expect(within(rules).queryByRole('button', { name: 'Skip' })).toBeNull();
    // Nothing is accepted: the button says what is left.
    press('Continue without these alerts');
    const last = await at(4, 'Madison is ready');
    const rows = within(last)
      .getAllByRole('listitem')
      .map((row) => row.textContent);
    expect(rows[0]).toBe('First checkNow');
    expect(rows[1]).toMatch(/^Daily check.*\d\d:\d\d/);
    // One that is off in the schedules says so.
    expect(rows[2]).toBe('Weekly checkOff');
    press('Open Madison');
    await vi.waitFor(() => expect(load).toHaveBeenCalledWith('/'));
    expect(stored()).toEqual([
      { step: 'connect', outcome: 'done' },
      { step: 'brain', outcome: 'skipped' },
      { step: 'rules', outcome: 'done' },
    ]);
    // No rule was saved: the person accepted none.
    expect(posts.some(({ url }) => url === '/api/rules/suggestions')).toBe(false);
  });

  it('gives the time of the next check to a person who comes back after the first one ran', async () => {
    outcomes = { connect: 'done', brain: 'skipped', rules: 'done' };
    base = live({ checked: true });
    open();
    const last = await at(4, 'Madison is ready');
    // In the time zone of the person.
    const parts = { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' } as const;
    const at17 = new Intl.DateTimeFormat(undefined, parts).format(new Date('2026-12-20T17:07:00.000Z'));
    expect(within(last).getAllByRole('listitem')[0]!.textContent).toBe(`Next check${at17}`);
    expect(screen.queryByText('First check')).toBeNull();
  });

  it('opens the first step, with no error over it, when Zernio stopped working before the end', async () => {
    outcomes = { connect: 'done', brain: 'skipped', rules: 'done' };
    open();
    await at(4, 'Madison is ready');
    const fetchNow = vi.mocked(fetch).getMockImplementation()!;
    const error = 'The set-up is not finished: connect Zernio and choose an ad account first.';
    vi.mocked(fetch).mockImplementation(async (input, init) =>
      String(input) === '/api/setup/done'
        ? Response.json({ error, details: { reason: 'not_connected' } }, { status: 409 })
        : fetchNow(input, init),
    );
    press('Open Madison');
    await at(1, 'Connect your ads');
    expect(screen.queryByText(error)).toBeNull();
    expect(load).not.toHaveBeenCalled();
  });

  it('says once that Zernio did not answer for the suggestions and the new rule, and reads both again on Try again', async () => {
    outcomes = { connect: 'done', brain: 'skipped' };
    zernioDown = true;
    open();
    const step = await at(3, 'Choose your starter alerts');
    expect(await within(step).findByText('Zernio did not answer. Try again.')).toBeTruthy();
    fireEvent.click(within(step).getByRole('button', { name: 'New rule' }));
    await vi.waitFor(() => expect(within(step).getByRole('button', { name: 'New rule' }).getAttribute('aria-busy')).not.toBe('true'));
    expect(within(step).getAllByText('Zernio did not answer. Try again.')).toHaveLength(1);
    zernioDown = false;
    fireEvent.click(within(step).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('dialog', { name: 'New rule' })).toBeTruthy();
    expect(await screen.findByText('Cost per conversion too high')).toBeTruthy();
  });

  it('a build that failed leaves the step undone: Skip in the place of Continue, and Try again as the main button', async () => {
    outcomes = { connect: 'done' };
    brainRun = '652f1c2e9b1e8a0012345678';
    run = { status: 'idle', staged: [], end: { text: 'No credit left. Then try again.', error: true, failed: true } };
    open();
    const step = await at(2, 'Teach Madison your company');
    expect(await within(step).findByText('Madison could not finish your brain.')).toBeTruthy();
    expect(within(step).getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(within(step).queryByRole('button', { name: 'Continue' })).toBeNull();
    press('Skip');
    await at(3, 'Choose your starter alerts');
    expect(stored()).toEqual([{ step: 'brain', outcome: 'skipped' }]);
  });

  it.each([
    ['works', { status: 'running', staged: [], end: null }, 'Continue'],
    [
      'was stopped',
      { status: 'idle', staged: [], end: { text: 'The build was stopped.', error: false, failed: false, stopped: true } },
      'Skip',
    ],
    ['wrote nothing', { status: 'idle', staged: [], end: { text: 'The page has no text.', error: false, failed: false } }, 'Skip'],
    [
      'has files to publish',
      { status: 'idle', staged: [{ path: 'CLAUDE.md', status: 'modified', additions: 1, deletions: 0, diff: '' }], end: null },
      'Continue without publishing',
    ],
  ])('a build that %s: the way on, and what it stores', async (_, state, label) => {
    outcomes = { connect: 'done' };
    brainRun = '652f1c2e9b1e8a0012345678';
    run = state;
    open();
    const step = await at(2, 'Teach Madison your company');
    fireEvent.click(await within(step).findByRole('button', { name: label }));
    await at(3, 'Choose your starter alerts');
    expect(stored()).toEqual([{ step: 'brain', outcome: label === 'Continue' ? 'done' : 'skipped' }]);
  });

  it('has the way on when a build is kept and the brain cannot be read', async () => {
    outcomes = { connect: 'done' };
    brainRun = '652f1c2e9b1e8a0012345678';
    brainDown = true;
    open();
    const step = await at(2, 'Teach Madison your company');
    fireEvent.click(await within(step).findByRole('button', { name: 'Skip' }));
    await at(3, 'Choose your starter alerts');
  });

  it('closes the notices of a step when the step changes, not when the page opens; one that waits for the person stays', async () => {
    toasts.dismiss.mockClear();
    toasts.open = [{ id: 'chosen' }, { id: 'not checked', duration: Infinity }];
    open();
    await at(1, 'Connect your ads');
    expect(toasts.dismiss).not.toHaveBeenCalled();
    press('Continue');
    await at(2, 'Teach Madison your company');
    expect(toasts.dismiss).toHaveBeenCalledExactlyOnceWith('chosen');
    toasts.open = [];
  });

  it('makes a rule at the starter alerts in the panel of the Rules page', async () => {
    outcomes = { connect: 'done', brain: 'skipped' };
    open();
    const step = await at(3, 'Choose your starter alerts');
    fireEvent.click(within(step).getByRole('button', { name: 'New rule' }));
    const panel = within(await screen.findByRole('dialog', { name: 'New rule' }));
    expect(panel.getByRole('textbox', { name: /^The rule, in your words/ })).toBeTruthy();
  });

  it('saves a starter rule only on the click of Accept', async () => {
    outcomes = { connect: 'done', brain: 'skipped' };
    open();
    await at(3, 'Choose your starter alerts');
    await screen.findByText('Cost per conversion too high');
    expect(posts).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    await vi.waitFor(() => expect(posts.map(({ url }) => url)).toEqual(['/api/rules/suggestions']));
    expect(posts[0]!.body).toMatchObject({ customerId: '123', key: 'cpa-high', decision: 'accept' });
    expect(await screen.findByText(/No suggestions right now/)).toBeTruthy();
    press('Continue');
    await at(4, 'Madison is ready');
    expect(stored()).toEqual([{ step: 'rules', outcome: 'done' }]);
  });

  it('resumes at the stored step after a reload, and Back shows an earlier step without storing anything', async () => {
    outcomes = { connect: 'done' };
    open();
    await at(2, 'Teach Madison your company');
    cleanup();
    open();
    await at(2, 'Teach Madison your company');
    press('Back');
    await at(1, 'Connect your ads');
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    expect(posts).toEqual([]);
    // Continue there stores that step again, and the story goes on at the first step that is not finished.
    press('Continue');
    await at(2, 'Teach Madison your company');
  });

  it("opens the first step on the way back from Zernio's login, where the ad account is chosen", async () => {
    outcomes = { connect: 'done' };
    window.history.replaceState(null, '', '/?connect=state-of-the-login');
    open();
    await at(1, 'Connect your ads');
    expect(posts).toEqual([]);
  });

  it("the browser's Back shows the step before, and Forward the next one: neither leaves the set-up", async () => {
    outcomes = { connect: 'done' };
    open();
    await at(2, 'Teach Madison your company');
    press('Skip');
    await at(3, 'Choose your starter alerts');
    expect(window.location.search).toBe('?step=rules');
    window.history.back();
    await at(2, 'Teach Madison your company');
    window.history.forward();
    await at(3, 'Choose your starter alerts');
    expect(stored()).toEqual([{ step: 'brain', outcome: 'skipped' }]);
    // An address of a step that is not reached yet, or of none, shows the stored one.
    for (const step of ['done', 'nope']) {
      cleanup();
      window.history.replaceState(null, '', `/setup?step=${step}`);
      open();
      await at(3, 'Choose your starter alerts');
    }
  });

  describe('a person with no ad account', () => {
    const none = (platform: 'google' | 'meta', state: AdsConnection['state'] = 'missing') =>
      ads(platform, { state, customerId: null, name: null });
    const goOn = () => screen.queryByRole('button', { name: 'Continue without an ad account' });
    const account = { connectionId: 'c', customerId: '123', name: 'Acme', businessName: null, currency: 'EUR' };

    it('goes on without one, and opens Madison; the rules step is left out, and no check is announced', async () => {
      base = live({ complete: false, ads: [none('google'), none('meta')] });
      open();
      const first = await at(1, 'Connect your ads');
      expect((within(first).getByRole('button', { name: 'Continue' }) as HTMLButtonElement).disabled).toBe(true);
      expect(within(first).getByRole('button', { name: 'Connect Google Ads' })).toBeTruthy();
      expect(within(first).queryByText('Choose an ad account first.')).toBeNull();
      press('Continue without an ad account');
      await screen.findByRole('region', { name: 'Step 2 of 3: Teach Madison your company' });
      press('Skip');
      const last = await screen.findByRole('region', { name: 'Step 3 of 3: Madison is ready' });
      expect(within(last).queryByText('First check')).toBeNull();
      // Meanwhile there is an ad account to choose: only the server knows it, and the first step has it.
      const fetchNow = vi.mocked(fetch).getMockImplementation()!;
      vi.mocked(fetch).mockImplementation(async (input, init) =>
        String(input) === '/api/setup/done'
          ? Response.json({ error: 'Choose an ad account.', details: { reason: 'choose_ad_account' } }, { status: 409 })
          : fetchNow(input, init),
      );
      press('Open Madison');
      await screen.findByRole('region', { name: 'Step 1 of 3: Connect your ads' });
      expect(screen.getByText('Choose an ad account.')).toBeTruthy();
      vi.mocked(fetch).mockImplementation(fetchNow);
      await vi.waitFor(() => expect(goOn()).toBeTruthy());
      press('Continue without an ad account');
      await screen.findByRole('region', { name: 'Step 3 of 3: Madison is ready' });
      expect(screen.queryByText('Choose an ad account.')).toBeNull();
      press('Open Madison');
      await vi.waitFor(() => expect(load).toHaveBeenCalledWith('/'));
      expect(stored()).toEqual([
        { step: 'connect', outcome: 'no_ad_account' },
        { step: 'brain', outcome: 'skipped' },
        { step: 'connect', outcome: 'no_ad_account' },
      ]);
    });

    it('connects one from the last step after all, and is asked for no step again', async () => {
      outcomes = { connect: 'no_ad_account', brain: 'skipped' };
      base = live({ complete: false, ads: [none('google'), none('meta')] });
      open();
      const last = await screen.findByRole('region', { name: 'Step 3 of 3: Madison is ready' });
      expect(within(last).getByText('Ad account')).toBeTruthy();
      expect(within(last).getByRole('button', { name: 'Connect an ad account' }).textContent).toBe('Connect');
      expect(within(last).getByRole('button', { name: 'Open Madison' })).toBeTruthy();
      press('Connect an ad account');
      await screen.findByRole('region', { name: 'Step 1 of 3: Connect your ads' });
      expect(window.location.search).toBe('?step=connect');
      cleanup();
      // Back from the login, with the new ad account chosen: the first step again, and no way on without one.
      base = live({ ads: [ads('google', { state: 'connected' }), none('meta')] });
      window.history.replaceState(null, '', `/setup?step=connect&connect=${'a'.repeat(32)}`);
      open();
      await at(1, 'Connect your ads');
      expect(goOn()).toBeNull();
      press('Continue');
      // The rules are the one step that a person with no ad account did not have.
      await at(3, 'Choose your starter alerts');
      fireEvent.click(await screen.findByRole('button', { name: 'Continue without these alerts' }));
      const end = await at(4, 'Madison is ready');
      expect(within(end).getByText('First check')).toBeTruthy();
      expect(within(end).queryByRole('button', { name: 'Connect an ad account' })).toBeNull();
      expect(stored()).toEqual([
        { step: 'connect', outcome: 'done' },
        { step: 'rules', outcome: 'done' },
      ]);
    });

    it('goes back to the last step from Connect while Zernio gives no answer', async () => {
      outcomes = { connect: 'no_ad_account', brain: 'skipped' };
      base = live({ complete: false, zernio: 'unknown', ads: [none('google', 'unknown'), none('meta', 'unknown')] });
      open();
      await screen.findByRole('region', { name: 'Step 3 of 3: Madison is ready' });
      press('Connect an ad account');
      const first = await screen.findByRole('region', { name: 'Step 1 of 3: Connect your ads' });
      expect(within(first).queryByText('Choose an ad account first.')).toBeNull();
      press('Continue');
      await screen.findByRole('region', { name: 'Step 3 of 3: Madison is ready' });
      expect(stored()).toEqual([]);
    });

    it('asks no more for an ad account once one is chosen', async () => {
      outcomes = { connect: 'no_ad_account', brain: 'skipped' };
      base = live({ complete: false, ads: [none('google', 'not_chosen'), none('meta')] });
      open();
      const fetchNow = vi.mocked(fetch).getMockImplementation()!;
      vi.mocked(fetch).mockImplementation(async (input, init) =>
        String(input) === '/api/setup/done'
          ? Response.json({ error: 'Choose an ad account.', details: { reason: 'choose_ad_account' } }, { status: 409 })
          : fetchNow(input, init),
      );
      await screen.findByRole('region', { name: 'Step 3 of 3: Madison is ready' });
      press('Open Madison');
      expect(await screen.findByText('Choose an ad account.')).toBeTruthy();
      base = live({ ads: [ads('google', { state: 'connected' }), none('meta')] });
      window.dispatchEvent(new Event('focus'));
      await vi.waitFor(() => expect(screen.queryByText('Choose an ad account.')).toBeNull());
    });

    it('comes back from the login to the first step, also when the address has no step', async () => {
      outcomes = { connect: 'no_ad_account', brain: 'skipped' };
      base = live({ complete: false, ads: [none('google', 'not_chosen'), none('meta')] });
      window.history.replaceState(null, '', `/setup?connect=${'a'.repeat(32)}`);
      open();
      await screen.findByRole('region', { name: 'Step 1 of 3: Connect your ads' });
    });

    it('is one whose connected platform has no ad account in it, and not one who has an ad account to choose', async () => {
      base = live({ complete: false, ads: [none('google', 'not_chosen'), none('meta')] });
      open();
      await at(1, 'Connect your ads');
      await vi.waitFor(() => expect(goOn()).toBeTruthy());
      cleanup();
      adAccounts = [{ ...account, timeZone: 'Europe/Madrid' }];
      open();
      await at(1, 'Connect your ads');
      await vi.waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('ad-accounts'))).toHaveLength(2));
      expect(goOn()).toBeNull();
    });

    it('is one whose ad accounts Madison cannot work on, and one whose list cannot be read', async () => {
      base = live({ complete: false, ads: [none('google', 'not_chosen'), none('meta')] });
      adAccounts = [{ ...account, timeZone: null }];
      open();
      await at(1, 'Connect your ads');
      await vi.waitFor(() => expect(goOn()).toBeTruthy());
      cleanup();
      const fetchNow = vi.mocked(fetch).getMockImplementation()!;
      vi.mocked(fetch).mockImplementation(async (input, init) =>
        String(input).includes('ad-accounts') ? Response.json({ error: 'The login ended.' }, { status: 502 }) : fetchNow(input, init),
      );
      open();
      await at(1, 'Connect your ads');
      await vi.waitFor(() => expect(goOn()).toBeTruthy());
    });

    it('is not one whose list Madison did not read, as it reads others now', async () => {
      base = live({ complete: false, ads: [none('google', 'not_chosen'), none('meta')] });
      const fetchNow = vi.mocked(fetch).getMockImplementation()!;
      const busy = { error: 'Try again in a minute.', details: { reason: 'lists_are_busy' } };
      vi.mocked(fetch).mockImplementation(async (input, init) =>
        String(input).includes('ad-accounts') ? Response.json(busy, { status: 503 }) : fetchNow(input, init),
      );
      open();
      await at(1, 'Connect your ads');
      await vi.waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('ad-accounts'))).toBe(true));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(goOn()).toBeNull();
    });

    it('is one whose only chosen ad account stopped working', async () => {
      base = live({ complete: false, ads: [ads('google', { state: 'reconnect' }), none('meta')] });
      open();
      await at(1, 'Connect your ads');
      await vi.waitFor(() => expect(goOn()).toBeTruthy());
      cleanup();
      base = live({ ads: [ads('google', { state: 'connected' }), none('meta')] });
      open();
      await at(1, 'Connect your ads');
      expect(goOn()).toBeNull();
    });

    it('is not known while Zernio is not connected or does not answer', async () => {
      for (const zernio of ['no_key', 'wrong_key', 'unknown'] as const) {
        base = live({ complete: false, zernio, ads: [none('google'), none('meta')] });
        open();
        await at(1, 'Connect your ads');
        expect(goOn()).toBeNull();
        cleanup();
      }
    });
  });

  it('opens the page that the person asked for before the set-up, and only a page of the app', async () => {
    outcomes = { connect: 'done', brain: 'done', rules: 'done' };
    for (const [asked, to] of [
      ['/chat?conversation=abc', '/chat?conversation=abc'],
      ['https://evil.example/', '/'],
      ['//evil.example', '/'],
      ['/setup', '/'],
    ] as const) {
      load.mockClear();
      open({ asked });
      await at(4, 'Madison is ready');
      press('Open Madison');
      await vi.waitFor(() => expect(load).toHaveBeenCalledWith(to));
      cleanup();
    }
    // The way back from Zernio's login has no `next`: this tab still knows the page.
    open({ asked: '/rules' });
    await at(4, 'Madison is ready');
    cleanup();
    load.mockClear();
    open();
    await at(4, 'Madison is ready');
    press('Open Madison');
    await vi.waitFor(() => expect(load).toHaveBeenCalledWith('/rules'));
  });

  it('speaks of the Zernio connection where the workspace has one to make, and never of a key', async () => {
    const connection = { state: 'none', workspaceName: null, mayWrite: false, connectedBy: null };
    const none = (platform: 'google' | 'meta') => ads(platform, { state: 'missing', customerId: null, name: null });
    zernioLogin = connection;
    base = live({ cloud: true, complete: false, zernio: 'no_key', ads: [none('google'), none('meta')] });
    open();
    const first = await screen.findByRole('region', { name: 'Step 1 of 4: Connect your ads' });
    expect((await within(first).findAllByText('Connect Zernio first.')).length).toBeGreaterThan(0);
    expect(within(first).getByRole('group', { name: 'Zernio connection' })).toBeTruthy();
    expect(within(first).queryByText(/Zernio key first/)).toBeNull();
  });

  it('comes back from "Connect Zernio" to the first step; a later step in the address wins', async () => {
    const none = (platform: 'google' | 'meta') => ads(platform, { state: 'missing', customerId: null, name: null });
    zernioLogin = { state: 'connected', workspaceName: 'Acme', mayWrite: true, connectedBy: 'u1' };
    outcomes = { connect: 'no_ad_account' };
    base = live({ cloud: true, complete: false, ads: [none('google'), none('meta')] });
    window.history.replaceState(null, '', '/setup?zernio=stored');
    open();
    const first = await screen.findByRole('region', { name: 'Step 1 of 3: Connect your ads' });
    // The login did it: there is no Zernio part to look at, and the ad accounts are the first one.
    expect(within(first).queryByRole('group', { name: /^Zernio( key)?$/ })).toBeNull();
    expect(within(first).getByRole('group', { name: 'Choose your ad accounts' })).toBeTruthy();
    // The same once the answer about the login is there. It has the Zernio workspace that the person picked, and the way to pick another one.
    const picked = await within(first).findByRole('group', { name: 'Zernio workspace' });
    expect(picked.textContent).toContain('Acme');
    expect(within(picked).getByRole('button', { name: 'Change the Zernio workspace' }).textContent).toBe('Change');
    expect(within(first).queryByRole('group', { name: /^Zernio( key)?$/ })).toBeNull();
    cleanup();
    // An ad account is chosen: Madison works in that workspace.
    base = live({ cloud: true, complete: false, ads: [ads('google', {}), none('meta')] });
    window.history.replaceState(null, '', '/setup?step=connect');
    keysRead = 0;
    open();
    const chosen = await screen.findByRole('region', { name: /^Step 1 of \d: Connect your ads$/ });
    await vi.waitFor(() => expect(keysRead).toBeGreaterThan(0));
    await new Promise((done) => setTimeout(done, 50));
    expect(within(chosen).queryByRole('button', { name: 'Change the Zernio workspace' })).toBeNull();
    expect(within(chosen).queryByRole('button', { name: 'Allow changes' })).toBeNull();
    cleanup();
    // The same with a login that may only read: the way to give the right is the main button, with one line for what, and going on
    // without it is the second one.
    zernioLogin = { state: 'connected', workspaceName: 'Acme', mayWrite: false, connectedBy: 'u1' };
    window.history.replaceState(null, '', '/setup?step=connect');
    open();
    const [allow, ...others] = await screen.findAllByRole('button', { name: 'Allow changes' });
    expect(others).toEqual([]);
    expect(allow!.className).toContain('bg-primary');
    expect(
      screen.getByText(
        /can’t create alerts or change anything\. To allow changes, choose “Read and write” for “Ads” and “Accounts and profiles” in Zernio\. Madison changes your ads only when you approve it, or by a rule that you set to automatic\.$/,
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Zernio workspace' })).toBeNull();
    const saved = new Promise<void>((resolve) => (letStorySave = resolve));
    storySave = () => saved;
    press('Continue without alerts');
    // While the step is saved, the way to Zernio is closed: the two would leave the page for two places.
    await vi.waitFor(() => expect((screen.getByRole('button', { name: 'Allow changes' }) as HTMLButtonElement).disabled).toBe(true));
    letStorySave();
    await vi.waitFor(() => expect(stored().at(-1)).toEqual({ step: 'connect', outcome: 'done' }));
    cleanup();
    // No ad account yet: choosing one comes first, and the right is beside the workspace.
    outcomes = { connect: 'no_ad_account' };
    base = live({ cloud: true, complete: false, ads: [none('google'), none('meta')] });
    window.history.replaceState(null, '', '/setup?step=connect');
    open();
    const beside = await screen.findByRole('group', { name: 'Zernio workspace' });
    expect(within(beside).getByRole('button', { name: 'Allow changes' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Continue without alerts' })).toBeNull();
    cleanup();
    // Zernio works by an API key, and nobody logged in: nothing says it.
    zernioLogin = { state: 'none' };
    base = live({ cloud: true, complete: false, ads: [none('google'), none('meta')] });
    window.history.replaceState(null, '', '/setup?step=connect');
    open();
    const withKey = await screen.findByRole('region', { name: 'Step 1 of 3: Connect your ads' });
    await within(withKey).findByRole('group', { name: 'Choose your ad accounts' });
    expect(within(withKey).queryByRole('group', { name: /^Zernio( key)?$/ })).toBeNull();
    cleanup();
    zernioLogin = { state: 'connected', workspaceName: 'Acme', mayWrite: true, connectedBy: 'u1' };
    window.history.replaceState(null, '', '/setup?zernio=stored&step=brain');
    open();
    await screen.findByRole('region', { name: 'Step 2 of 3: Teach Madison your company' });
  });

  describe('a login that may only read is said once in the first step', () => {
    const NO_RIGHT = 'Madison may not change ad rules in Zernio.';
    const said = () => document.body.textContent!.match(/can’t create alerts|can still only view|may not change ad rules/g);
    const none = (platform: 'google' | 'meta') => ads(platform, { state: 'missing', customerId: null, name: null });
    const TO_ALLOW = 'To allow changes, choose “Read and write” for “Ads” and “Accounts and profiles” in Zernio.';
    const row = `Madison can see your ads, but can’t create alerts or change anything. ${TO_ALLOW} Madison changes your ads only when you approve it, or by a rule that you set to automatic.`;
    beforeEach(() => {
      zernioLogin = { state: 'connected', workspaceName: 'Acme', mayWrite: false, connectedBy: 'u1' };
      alerts = [{ platform: 'google', customerId: '123', state: 'failed', nextTryAt: null, problem: NO_RIGHT }];
    });

    it.each([
      ['stored', row],
      ['still-read-only', `Nothing changed. Madison can still only view your ads. ${TO_ALLOW}`],
    ])('at once after the way back (%s), with nothing chosen: a person can still choose', async (result, says) => {
      base = live({
        cloud: true,
        complete: false,
        ads: [ads('google', { state: 'not_chosen', customerId: null, name: null }), none('meta')],
      });
      window.history.replaceState(null, '', `/setup?zernio=${result}`);
      open();
      expect(await screen.findByText(says)).toBeTruthy();
      expect(said()).toHaveLength(1);
      expect(screen.getAllByRole('button', { name: 'Allow changes' })).toHaveLength(1);
      expect((screen.getByRole('button', { name: 'Choose ad account' }) as HTMLButtonElement).disabled).toBe(false);
    });

    it('to a person with no ad account, who goes on without one', async () => {
      base = live({ cloud: true, complete: false, ads: [none('google'), none('meta')] });
      open();
      expect(await screen.findByText(row)).toBeTruthy();
      expect(said()).toHaveLength(1);
      expect(await screen.findByRole('button', { name: 'Continue without an ad account' })).toBeTruthy();
    });

    it('with an ad account chosen and a failed try of the alerts, also after a way back that changed nothing', async () => {
      base = live({ cloud: true });
      window.history.replaceState(null, '', '/setup?zernio=still-read-only');
      open();
      expect(await screen.findByRole('button', { name: 'Continue without alerts' })).toBeTruthy();
      await new Promise((resolve) => setTimeout(resolve, 50));
      // "Ads" can be right already, and the other one not.
      expect(screen.getByText(/choose “Read and write” for “Ads” and “Accounts and profiles” in Zernio/)).toBeTruthy();
      expect(said()).toHaveLength(1);
      expect(screen.getAllByRole('button', { name: 'Allow changes' })).toHaveLength(1);
    });

    it('while the next ad account is saved: the row says it, and the step does not', async () => {
      render(
        <QueryClientProvider client={new QueryClient()}>
          <Connections setup={live({ cloud: true })} guided part="connect" />
        </QueryClientProvider>,
      );
      expect(await screen.findByText(row)).toBeTruthy();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(said()).toHaveLength(1);
      expect(screen.getAllByRole('button', { name: 'Allow changes' })).toHaveLength(1);
    });
  });

  it('does not end as if all is ready while the login may only read: it asks for the right, and Madison opens without it too', async () => {
    outcomes = { connect: 'done', brain: 'skipped', rules: 'done' };
    base = live({ cloud: true });
    zernioLogin = { state: 'connected', workspaceName: 'Acme', mayWrite: false, connectedBy: 'u1' };
    open();
    const last = await at(4, 'Your alerts are missing');
    expect(within(last).getByText('Madison can see your ads, but can’t create alerts or change anything.')).toBeTruthy();
    expect(within(last).getAllByRole('button', { name: 'Allow changes' })).toHaveLength(1);
    expect(screen.queryByText('Madison is ready')).toBeNull();
    expect(screen.queryByText('First check')).toBeNull();
    press('Open Madison');
    await vi.waitFor(() => expect(load).toHaveBeenCalledWith('/'));
    expect(posts.some(({ url }) => url === '/api/setup/done')).toBe(true);
    cleanup();
    // The alerts were made before the login lost the right.
    alerts = [{ platform: 'google', customerId: '123', state: 'ready', nextTryAt: null, problem: null }];
    open();
    await at(4, 'Madison is ready');
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Allow changes' })).toBeNull());
    cleanup();
    alerts = [];
    // Back from Zernio with the right: the first step, and one press to the usual end.
    zernioLogin = { ...zernioLogin, mayWrite: true };
    window.history.replaceState(null, '', '/setup?zernio=renewed');
    open();
    await at(1, 'Connect your ads');
    press('Continue');
    const ready = await at(4, 'Madison is ready');
    expect(within(ready).getByText('First check')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Allow changes' })).toBeNull();
  });

  it.each([
    ['what the login may do', '/api/settings/keys', 'Madison could not check what it may do in Zernio.'],
    ['which alerts there are', '/api/setup/rules', 'Madison could not check its alerts.'],
  ])('says neither ready nor missing at the end before it knows %s, and opens Madison without an answer too', async (_, asked, problem) => {
    outcomes = { connect: 'done', brain: 'skipped', rules: 'done' };
    base = live({ cloud: true });
    zernioLogin = { state: 'connected', workspaceName: 'Acme', mayWrite: false, connectedBy: 'u1' };
    const fetchNow = vi.mocked(fetch).getMockImplementation()!;
    let fail = () => {};
    const noAnswer = new Promise<Response>((resolve) => {
      fail = () => resolve(Response.json({ error: 'Not now.' }, { status: 502 }));
    });
    vi.mocked(fetch).mockImplementation(async (input, init) => (String(input).startsWith(asked) ? noAnswer : fetchNow(input, init)));
    const claims = () => screen.queryAllByText(/Madison is ready|First check|alerts are missing|can’t create alerts/);
    open();
    const last = await at(4, 'The last step');
    expect(await within(last).findByLabelText('Loading the last step')).toBeTruthy();
    expect(claims()).toEqual([]);
    fail();
    expect(await screen.findByText(problem)).toBeTruthy();
    expect(claims()).toEqual([]);
    expect((screen.getByRole('button', { name: 'Open Madison' }) as HTMLButtonElement).disabled).toBe(false);
    vi.mocked(fetch).mockImplementation(fetchNow);
    press('Retry');
    await at(4, 'Your alerts are missing');
  });

  it.each([
    ['may only read', { mayWrite: false }, {}, 'Allow changes'],
    ['may write, with no ad account chosen', { mayWrite: true }, {}, 'Change'],
    ['may write, with an ad account chosen', { mayWrite: true }, { state: 'connected', customerId: '123', name: 'Acme Ads' }, null],
  ] as const)(
    'a refusal by rights names the button of the page that connects Zernio again: a login that %s',
    async (_, login, google, button) => {
      zernioLogin = { state: 'connected', workspaceName: 'Acme', connectedBy: 'u1', ...login };
      outcomes = { connect: 'no_ad_account' };
      const none = { state: 'missing', customerId: null, name: null } as const;
      base = live({ cloud: true, complete: false, ads: [ads('google', { ...none, ...google }), ads('meta', none)] });
      window.history.replaceState(null, '', '/setup?step=connect');
      const fetchNow = vi.mocked(fetch).getMockImplementation()!;
      vi.mocked(fetch).mockImplementation(async (input, init) =>
        init?.method === 'POST' && String(input).endsWith('/connect')
          ? Response.json({ error: 'Your login may not do this.', details: { zernioPage: 'rights' } }, { status: 409 })
          : fetchNow(input, init),
      );
      open();
      await vi.waitFor(() => expect(keysRead).toBeGreaterThan(0));
      await new Promise((done) => setTimeout(done, 50));
      if (button) await screen.findByText(button, { selector: 'button' });
      press('Connect Meta Ads');
      const says = await screen.findByText(/^Your login may not do this\./);
      expect(says.textContent).toBe(
        `Your login may not do this.${button ? ` Or press “${button}” and connect Zernio again with all rights.` : ''}`,
      );
    },
  );

  it('self-hosted, shows on the first step what came of the way to Zernio, and opens there when it was skipped before', async () => {
    outcomes = { connect: 'skipped' };
    base = live({ complete: false, zernio: 'no_key', zernioKey: { source: 'reconnect', last4: null, canStore: true } });
    window.history.replaceState(null, '', '/setup?zernio=denied');
    open();
    const first = await screen.findByRole('region', { name: 'Step 1 of 4: Connect your ads' });
    expect(within(first).getByRole('group', { name: 'Zernio' })).toBeTruthy();
    await vi.waitFor(() => expect(window.location.search).toBe('?step=connect'));
  });

  it('offers no skip on a step that Madison needs, also when it was skipped before', async () => {
    outcomes = { connect: 'skipped', brain: 'skipped', rules: 'done' };
    base = live({ complete: false, zernio: 'no_key' });
    open();
    await at(1, 'Connect your ads');
    expect(screen.queryByRole('button', { name: /Skip|without/ })).toBeNull();
  });

  it("keeps the step in the address when Next refreshes the page after the choice of an ad account, so the browser's Back finds it", async () => {
    // As Next does (app-router.js): it learns an address only from a call without its own state, and a refresh writes back the one it knows.
    const real = { push: window.history.pushState, replace: window.history.replaceState };
    const own = { __NA: true };
    let known = '/setup?connect=used';
    const learns = (write: typeof real.push) =>
      function (this: History, data: unknown, unused: string, url?: string | URL | null) {
        if (!(data as typeof own | null)?.__NA && url) known = String(url);
        return write.call(this, own, unused, url);
      };
    const refresh = () => real.replace.call(window.history, own, '', known);
    // The page took the login's parameters out before the story shows.
    real.replace.call(window.history, own, '', '/setup');
    window.history.pushState = learns(real.push);
    window.history.replaceState = learns(real.replace);
    try {
      open();
      await at(1, 'Connect your ads');
      refresh();
      expect(window.location.search).toBe('?step=connect');
      press('Continue');
      await at(2, 'Teach Madison your company');
      window.history.back();
      await at(1, 'Connect your ads');
      window.history.forward();
      await at(2, 'Teach Madison your company');
      refresh();
      expect(window.location.search).not.toContain('connect=used');
    } finally {
      window.history.pushState = real.push;
      window.history.replaceState = real.replace;
    }
  });

  it("the browser's Back out of the set-up leaves the address of the other page alone", async () => {
    outcomes = { connect: 'done' };
    window.history.replaceState(null, '', '/chat?conversation=c1');
    window.history.pushState(null, '', '/setup');
    open();
    await at(2, 'Teach Madison your company');
    press('Back');
    await at(1, 'Connect your ads');
    window.history.go(-2);
    await vi.waitFor(() => expect(window.location.pathname).toBe('/chat'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(window.location.search).toBe('?conversation=c1');
  });

  describe('without a model', () => {
    const NO_MODEL = {
      claude: { state: 'needed', setup: 'docker', kind: null, setting: null },
      modelNone: true,
      complete: false,
    } as const satisfies Partial<SetupAnswer>;

    it('goes from the ad accounts to the starter alerts and to the app: nothing asks for a login or a key', async () => {
      base = live(NO_MODEL);
      open();
      await at(1, 'Connect your ads', 3);
      press('Continue');
      await at(2, 'Choose your starter alerts', 3);
      fireEvent.click(await screen.findByRole('button', { name: 'Continue without these alerts' }));
      const last = await at(3, 'Madison is ready', 3);
      // No report comes without a model, so none is promised.
      expect(
        within(last)
          .getAllByRole('listitem')
          .map((row) => row.textContent),
      ).toEqual(['First checkNow']);
      expect(document.body.textContent).not.toMatch(/log in|key/i);
      press('Open Madison');
      await vi.waitFor(() => expect(load).toHaveBeenCalledWith('/'));
    });

    it('keeps a person on the step of the brain whose login goes meanwhile, until they skip it', async () => {
      outcomes = { connect: 'done' };
      open();
      await at(2, 'Teach Madison your company');
      let looks = 0;
      setupAnswer = () => ((looks += 1), Response.json(answer()));
      for (const over of [NO_MODEL, {}, NO_MODEL]) {
        base = live(over);
        looks = 0;
        window.dispatchEvent(new Event('focus'));
        await vi.waitFor(() => expect(looks).toBeGreaterThan(0));
        await act(() => new Promise((shown) => setTimeout(shown, 20)));
        await at(2, 'Teach Madison your company');
      }
      press('Skip');
      await screen.findByRole('region', { name: /Choose your starter alerts$/ });
      expect(outcomes.brain).toBe('skipped');
    });

    it('takes a person who stopped at the step of the model to the alerts, also from its old address', async () => {
      base = live(NO_MODEL);
      outcomes = { connect: 'done' };
      window.history.replaceState(null, '', '/setup?step=claude');
      open();
      await at(2, 'Choose your starter alerts', 3);
      expect(stored()).toEqual([]);
    });

    it('takes the model in a panel of the new rule, and then writes the rule: the person stays on the alerts', async () => {
      const none = { state: 'none' };
      cloudKeys = {
        keys: { zernio: none, anthropic: none, openai: none, gemini: none },
        model: { provider: 'claude', model: null },
        canStore: true,
        canChange: true,
      };
      outcomes = { connect: 'done' };
      base = live({ ...NO_MODEL, cloud: true });
      open();
      const step = await at(2, 'Choose your starter alerts', 3);
      fireEvent.click(within(step).getByRole('button', { name: 'New rule' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Add the key' }));
      fireEvent.change(await screen.findByLabelText('Anthropic API key'), { target: { value: 'made-up-key' } });
      press('Save');
      expect(await screen.findByRole('textbox', { name: /^The rule, in your words/ })).toBeTruthy();
      expect(screen.queryByLabelText('Anthropic API key')).toBeNull();
      expect(document.querySelector('[aria-label="Step 2 of 3: Choose your starter alerts"]')).toBeTruthy();
      expect(posts).toEqual([]);
    });
  });

  it('goes back to the step that broke when the end is refused', async () => {
    outcomes = { connect: 'done', brain: 'done', rules: 'done' };
    open();
    await at(4, 'Madison is ready');
    const fetchNow = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input) !== '/api/setup/done') return fetchNow(input, init);
      base = live({ complete: false, zernio: 'wrong_key' });
      return Response.json({ error: 'Connect Zernio first.' }, { status: 409 });
    });
    press('Open Madison');
    await at(1, 'Connect your ads');
    expect(load).not.toHaveBeenCalled();
  });

  it('goes back to a required step that stopped working, and says why Continue is off', async () => {
    outcomes = { connect: 'done', brain: 'done', rules: 'done' };
    base = live({
      complete: false,
      ads: [ads('google', { state: 'not_chosen', customerId: null }), ads('meta', { state: 'missing', customerId: null })],
    });
    open();
    await at(1, 'Connect your ads');
    expect((screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('says the reason when a step is not stored, and stays on it', async () => {
    const fetchNow = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) =>
      String(input) === '/api/setup/story'
        ? Response.json({ error: 'Connect Zernio and choose an ad account first.' }, { status: 409 })
        : fetchNow(input, init),
    );
    open();
    await at(1, 'Connect your ads');
    press('Continue');
    expect(await screen.findByText('Connect Zernio and choose an ad account first.')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Step 1 of 4: Connect your ads' })).toBeTruthy();
  });
});
