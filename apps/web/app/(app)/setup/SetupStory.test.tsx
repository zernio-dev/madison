// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdsConnection, SetupAnswer, StoryOutcome, StoryStepId } from '@madison/core/madison';
import { storyOf } from '@madison/core/madison/setup/story';

import { SetupPage } from './SetupPage';

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/setup',
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(),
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
let posts: Array<{ url: string; body: unknown }>;
const answer = (): SetupAnswer => ({
  ...base,
  story: storyOf({ record: { outcomes, brainRun: null }, live: base }),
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
let zernioDown: boolean;
/** The model provider's answer, or null for none (the step then says Claude, as before). */
let modelAnswer: Record<string, unknown> | null;
/** The Zernio connection of a hosted workspace, or null where it works with an API key. */
let zernioLogin: Record<string, unknown> | null;
let keysRead = 0;
/** The keys of a hosted workspace with no Zernio connection, or null for no answer. */
let cloudKeys: Record<string, unknown> | null;
/** What Zernio lists for a platform that is connected. */
let adAccounts: unknown[];
/** What the save of a model key answers. */
let saveKey: () => Response | Promise<Response>;
const modelOf = (provider: string, running: string, chosenFrom: string | null = null) => ({
  choice: { provider, model: null, endpointUrl: null },
  stored: true,
  canStore: true,
  keys: {
    openai: { source: 'none', last4: null, canStore: true },
    gemini: { source: 'none', last4: null, canStore: true },
    endpoint: { source: 'none', last4: null, canStore: true },
  },
  agent: {
    chosen: chosenFrom ? provider : 'claude',
    chosenFrom,
    running,
    available: ['claude'],
    model: null,
    modelFrom: null,
    keysInSettings: { openai: false, gemini: false, endpoint: false },
  },
  codexLogin: 'none',
  codexSignIn: null,
  setup: 'computer',
});

beforeEach(() => {
  window.history.replaceState(null, '', '/setup');
  outcomes = {};
  base = live();
  posts = [];
  suggestions = [suggestion];
  zernioDown = false;
  modelAnswer = null;
  zernioLogin = null;
  keysRead = 0;
  cloudKeys = null;
  adAccounts = [];
  window.sessionStorage.clear();
  router.replace.mockClear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      if (init?.method === 'POST') posts.push({ url, body });
      if (url === '/api/setup/story') {
        outcomes = { ...outcomes, [body!.step as StoryStepId]: body!.outcome as StoryOutcome } as typeof outcomes;
        return Response.json({ story: answer().story });
      }
      if (url === '/api/setup/done') return Response.json({ ok: true });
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
      if (url.startsWith('/api/setup/rules')) return Response.json({ rules: [] });
      if (url === '/api/rules/options')
        return Response.json({
          accounts: [{ customerId: '123', platform: 'google', options: { every: ['1h'], filterOps: [], levels: [] } }],
        });
      if (url.startsWith('/api/setup/ad-accounts')) return Response.json({ adAccounts });
      if (url === '/api/setup') return Response.json(answer());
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
      if (url === '/api/settings/model' && cloudKeys) return Response.json(cloudKeys);
      if (url === '/api/settings/keys/anthropic' && init?.method === 'PUT') return saveKey();
      if (url === '/api/setup/model' && modelAnswer) return Response.json({ model: modelAnswer });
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
const at = (number: number, title: string) => screen.findByRole('region', { name: `Step ${number} of 5: ${title}` });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const stored = () => posts.filter(({ url }) => url === '/api/setup/story').map(({ body }) => body);

describe('the set-up as a story', () => {
  it('on a Codex install, step 2 asks for the Codex login in place of Claude and Claude Code', async () => {
    outcomes = { connect: 'done' };
    modelAnswer = modelOf('codex', 'codex', 'settings');
    // No Claude login at all: a Codex install needs none.
    base = live({
      claude: { state: 'needed', setup: 'docker', kind: null, setting: null },
      claudeCode: { installed: false, version: null },
      model: { runtime: 'codex', needed: true, signedIn: false, how: null },
    });
    open();
    const step = await at(2, 'Set up OpenAI');
    // The panel has the key field and the ChatGPT sign-in: no row says again that a sign-in is needed.
    expect(await within(step).findByLabelText('OpenAI API key', { selector: 'input' })).toBeTruthy();
    expect(within(step).queryByText('Login needed')).toBeNull();
    expect(within(step).queryByText('Claude Code')).toBeNull();
    expect(within(step).queryByRole('group', { name: /^Claude$/ })).toBeNull();
    // The save of the key is the one main button.
    expect(within(step).getByRole('button', { name: 'Save and continue' })).toBeTruthy();
    expect(within(step).queryByRole('button', { name: 'Continue' })).toBeNull();
    cleanup();
    // Signed in with OPENAI_API_KEY of .env: step 2 goes on, with no Claude login.
    base = live({
      claude: { state: 'needed', setup: 'docker', kind: null, setting: null },
      model: { runtime: 'codex', needed: false, signedIn: true, how: 'settings_key' },
    });
    open();
    const ready = await at(2, 'Set up OpenAI');
    // The panel has the key: no row says it again.
    expect(within(ready).queryByText('Logged in')).toBeNull();
    expect(ready.textContent).not.toMatch(/OPENAI_API_KEY|typed in this page/);
    expect((within(ready).getByRole('button', { name: 'Continue' }) as HTMLButtonElement).disabled).toBe(false);
    cleanup();
  });

  it('names a provider chosen only in the page in step 2, and keeps Claude while it does not run', async () => {
    outcomes = { connect: 'done' };
    modelAnswer = modelOf('gemini', 'claude');
    open();
    // The panel says why, and the step says what to do: each one time.
    const off = await at(2, 'Set up Gemini');
    expect(within(off).getByText('Until it runs, log in to Claude.')).toBeTruthy();
    expect(await within(off).findAllByText(/does not run in this Madison now/)).toHaveLength(1);
    cleanup();
    // Just chosen in the panel: the agent names Gemini while it checks it, and the set-up answer still has Claude.
    const switched = modelOf('gemini', 'gemini');
    modelAnswer = {
      ...switched,
      agent: { ...switched.agent, chosen: 'gemini', chosenFrom: 'app', available: ['claude', 'codex', 'gemini'], canSwitch: true },
    };
    open();
    const starting = await at(2, 'Set up Gemini');
    expect(
      within(starting).getByText('Gemini is starting: Madison checks it first. Until it runs, the provider before it keeps running.'),
    ).toBeTruthy();
    cleanup();
    // An agent that reports its start check: `starting` while it checks, what ran before runs; then its line if the check failed.
    modelAnswer = {
      ...switched,
      agent: {
        ...switched.agent,
        chosen: 'gemini',
        chosenFrom: 'app',
        running: 'claude',
        canSwitch: true,
        starting: 'gemini',
        startFailed: null,
      },
    };
    open();
    // One time: in the panel.
    const starts = within(await at(2, 'Set up Gemini'));
    expect(await starts.findAllByText(/Gemini is starting/)).toHaveLength(1);
    expect(starts.getByText('Gemini is starting: Madison checks it first. Until then, Claude runs.')).toBeTruthy();
    cleanup();
    const failed =
      'Gemini did not pass its start check, so Madison keeps Claude. Madison tries it again by itself; the service log says why.';
    modelAnswer = {
      ...switched,
      agent: {
        ...switched.agent,
        chosen: 'gemini',
        chosenFrom: 'app',
        running: 'claude',
        canSwitch: true,
        starting: null,
        startFailed: failed,
      },
    };
    open();
    const notStarted = within(await at(2, 'Set up Gemini'));
    expect(await notStarted.findAllByText(failed)).toHaveLength(1);
    expect(notStarted.getByText('Until it runs, log in to Claude.')).toBeTruthy();
    cleanup();
    // The agent tries it again: it is starting, with the last failure too.
    modelAnswer = {
      ...switched,
      agent: {
        ...switched.agent,
        chosen: 'gemini',
        chosenFrom: 'app',
        running: 'claude',
        canSwitch: true,
        starting: 'gemini',
        startFailed: failed,
      },
    };
    open();
    const again = within(await at(2, 'Set up Gemini'));
    expect(await again.findAllByText(/Gemini is starting/)).toHaveLength(1);
    expect(again.getAllByText(failed)).toHaveLength(1);
    cleanup();
    // From OpenAI to Gemini: OpenAI keeps the new work while Gemini starts, and the panel says so.
    modelAnswer = {
      ...switched,
      agent: {
        ...switched.agent,
        chosen: 'gemini',
        chosenFrom: 'app',
        running: 'codex',
        canSwitch: true,
        starting: 'gemini',
        startFailed: null,
      },
    };
    base = live({ model: { runtime: 'codex', needed: false, signedIn: true, how: 'chatgpt' } });
    open();
    const fromOpenAi = within(await at(2, 'Set up Gemini'));
    expect(await fromOpenAi.findAllByText(/Gemini is starting/)).toHaveLength(1);
    expect(fromOpenAi.getByText('Gemini is starting: Madison checks it first. Until then, OpenAI runs.')).toBeTruthy();
    cleanup();
    base = live();
    // No answer of the agent: step 2 claims nothing of the page's choice.
    modelAnswer = { ...modelOf('gemini', 'claude'), agent: null };
    open();
    expect(await at(2, 'Log in to Claude')).toBeTruthy();
    expect(screen.queryByText(/does not run in this Madison now/)).toBeNull();
    cleanup();
    // A Gemini install (MADISON_PROVIDER=gemini): everything on Gemini; its key decides, with no Claude login and no Claude rows.
    modelAnswer = modelOf('gemini', 'gemini', 'settings');
    const noClaude = { claude: { state: 'needed', setup: 'docker', kind: null, setting: null } } as const;
    base = live({ ...noClaude, model: { runtime: 'gemini', needed: true, signedIn: false, how: null } });
    open();
    const held = await at(2, 'Set up Gemini');
    // The panel has the key field: no row says again that a key is needed.
    expect(await within(held).findByLabelText('Gemini API key', { selector: 'input' })).toBeTruthy();
    expect(within(held).queryByText('Key needed')).toBeNull();
    expect(within(held).queryByText('Claude Code')).toBeNull();
    expect(within(held).queryByRole('group', { name: /^Claude$/ })).toBeNull();
    expect(within(held).getByRole('button', { name: 'Save and continue' })).toBeTruthy();
    expect(within(held).queryByRole('button', { name: 'Continue' })).toBeNull();
    cleanup();
    base = live({ ...noClaude, model: { runtime: 'gemini', needed: false, signedIn: true, how: 'app_key' } });
    open();
    const ready = await at(2, 'Set up Gemini');
    expect(within(ready).queryByText('Key set')).toBeNull();
    expect(ready.textContent).not.toMatch(/typed in this page/);
    expect((within(ready).getByRole('button', { name: 'Continue' }) as HTMLButtonElement).disabled).toBe(false);
    cleanup();
    base = live();
    modelAnswer = modelOf('claude', 'claude');
    open();
    expect(await at(2, 'Log in to Claude')).toBeTruthy();
  });

  it('saves the key with its main button, waits until the agent has it, and then goes on by itself', async () => {
    outcomes = { connect: 'done' };
    modelAnswer = modelOf('gemini', 'gemini', 'settings');
    const claude = { state: 'needed', setup: 'docker', kind: null, setting: null } as const;
    base = live({ claude, model: { runtime: 'gemini', needed: true, signedIn: false, how: null } });
    const fetchNow = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input) !== '/api/setup/model/keys/gemini') return fetchNow(input, init);
      const saved = modelOf('gemini', 'gemini', 'settings');
      modelAnswer = { ...saved, keys: { ...saved.keys, gemini: { source: 'stored', last4: 'e-up', canStore: true } } };
      return Response.json({ model: modelAnswer, checked: true });
    });
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <SetupPage firstRun />
      </QueryClientProvider>,
    );
    const step = await at(2, 'Set up Gemini');
    fireEvent.change(await within(step).findByLabelText('Gemini API key', { selector: 'input' }), {
      target: { value: `AIza${'x'.repeat(35)}` },
    });
    press('Save and continue');
    // Saved, and the agent does not have it yet: the step stays, and says what it waits for.
    expect(await within(step).findByText('Madison is checking the key…')).toBeTruthy();
    expect((within(step).getByRole('button', { name: 'Continue' }) as HTMLButtonElement).disabled).toBe(true);
    expect(stored()).toEqual([]);
    base = live({ claude, model: { runtime: 'gemini', needed: false, signedIn: true, how: 'app_key' } });
    await client.invalidateQueries();
    await at(3, 'Teach Madison your company');
    expect(stored()).toEqual([{ step: 'claude', outcome: 'done' }]);
  });

  it('walks the five steps in order, with one way on in each, and the last one opens the app', async () => {
    open();
    await at(1, 'Connect your ads');
    expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull();
    press('Continue');
    await at(2, 'Log in to Claude');
    press('Continue');
    const brain = await at(3, 'Teach Madison your company');
    // Nothing in the brain yet: Build is the main button, and Skip the way past it.
    expect(within(brain).queryByRole('button', { name: 'Continue' })).toBeNull();
    press('Skip');
    const rules = await at(4, 'Choose your starter alerts');
    expect(await screen.findByText('Cost per conversion too high')).toBeTruthy();
    expect(within(rules).queryByRole('button', { name: 'Skip' })).toBeNull();
    // Nothing is accepted: the button says what is left.
    press('Continue without these alerts');
    const last = await at(5, 'Madison is ready');
    const rows = within(last)
      .getAllByRole('listitem')
      .map((row) => row.textContent);
    expect(rows[0]).toBe('First checkNow');
    expect(rows[1]).toMatch(/^Daily report.*\d\d:\d\d/);
    // A report that is off in the schedules says so.
    expect(rows[2]).toBe('Weekly reportOff');
    press('Open Madison');
    await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith('/'));
    expect(stored()).toEqual([
      { step: 'connect', outcome: 'done' },
      { step: 'claude', outcome: 'done' },
      { step: 'brain', outcome: 'skipped' },
      { step: 'rules', outcome: 'done' },
    ]);
    // No rule was saved: the person accepted none.
    expect(posts.some(({ url }) => url === '/api/rules/suggestions')).toBe(false);
  });

  it('says once that Zernio did not answer for the suggestions and the new rule, and reads both again on Try again', async () => {
    outcomes = { connect: 'done', claude: 'done', brain: 'skipped' };
    zernioDown = true;
    open();
    const step = await at(4, 'Choose your starter alerts');
    expect(await within(step).findByText('Zernio did not answer. Try again.')).toBeTruthy();
    fireEvent.click(within(step).getByRole('button', { name: 'New rule' }));
    await vi.waitFor(() => expect(within(step).getByRole('button', { name: 'New rule' }).getAttribute('aria-busy')).not.toBe('true'));
    expect(within(step).getAllByText('Zernio did not answer. Try again.')).toHaveLength(1);
    zernioDown = false;
    fireEvent.click(within(step).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('dialog', { name: 'New rule' })).toBeTruthy();
    expect(await screen.findByText('Cost per conversion too high')).toBeTruthy();
  });

  it('closes the notices of a step when the step changes, not when the page opens; one that waits for the person stays', async () => {
    toasts.dismiss.mockClear();
    toasts.open = [{ id: 'chosen' }, { id: 'not checked', duration: Infinity }];
    open();
    await at(1, 'Connect your ads');
    expect(toasts.dismiss).not.toHaveBeenCalled();
    press('Continue');
    await at(2, 'Log in to Claude');
    expect(toasts.dismiss).toHaveBeenCalledExactlyOnceWith('chosen');
    toasts.open = [];
  });

  it('makes a rule at the starter alerts in the panel of the Rules page', async () => {
    outcomes = { connect: 'done', claude: 'done', brain: 'skipped' };
    open();
    const step = await at(4, 'Choose your starter alerts');
    fireEvent.click(within(step).getByRole('button', { name: 'New rule' }));
    const panel = within(await screen.findByRole('dialog', { name: 'New rule' }));
    expect(panel.getByRole('textbox', { name: /^The rule, in your words/ })).toBeTruthy();
  });

  it('saves a starter rule only on the click of Accept', async () => {
    outcomes = { connect: 'done', claude: 'done', brain: 'skipped' };
    open();
    await at(4, 'Choose your starter alerts');
    await screen.findByText('Cost per conversion too high');
    expect(posts).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    await vi.waitFor(() => expect(posts.map(({ url }) => url)).toEqual(['/api/rules/suggestions']));
    expect(posts[0]!.body).toMatchObject({ customerId: '123', key: 'cpa-high', decision: 'accept' });
    expect(await screen.findByText(/No suggestions right now/)).toBeTruthy();
    press('Continue');
    await at(5, 'Madison is ready');
    expect(stored()).toEqual([{ step: 'rules', outcome: 'done' }]);
  });

  it('resumes at the stored step after a reload, and Back shows an earlier step without storing anything', async () => {
    outcomes = { connect: 'done', claude: 'done' };
    open();
    await at(3, 'Teach Madison your company');
    cleanup();
    open();
    await at(3, 'Teach Madison your company');
    press('Back');
    await at(2, 'Log in to Claude');
    press('Back');
    await at(1, 'Connect your ads');
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    expect(posts).toEqual([]);
    // Continue there stores that step again, and the story goes on at the first step that is not finished.
    press('Continue');
    await at(3, 'Teach Madison your company');
  });

  it("opens the first step on the way back from Zernio's login, where the ad account is chosen", async () => {
    // At the brain, and at Claude's step, whose connections clean the address at once.
    for (const before of [{ connect: 'done', claude: 'done' }, { connect: 'done' }] as const) {
      outcomes = { ...before };
      window.history.replaceState(null, '', '/?connect=state-of-the-login');
      try {
        open();
        await at(1, 'Connect your ads');
        expect(posts).toEqual([]);
      } finally {
        cleanup();
        window.history.replaceState(null, '', '/');
      }
    }
  });

  it("the browser's Back shows the step before, and Forward the next one: neither leaves the set-up", async () => {
    outcomes = { connect: 'done', claude: 'done' };
    open();
    await at(3, 'Teach Madison your company');
    press('Skip');
    await at(4, 'Choose your starter alerts');
    expect(window.location.search).toBe('?step=rules');
    window.history.back();
    await at(3, 'Teach Madison your company');
    window.history.forward();
    await at(4, 'Choose your starter alerts');
    expect(stored()).toEqual([{ step: 'brain', outcome: 'skipped' }]);
    // An address of a step that is not reached yet, or of none, shows the stored one.
    for (const step of ['done', 'nope']) {
      cleanup();
      window.history.replaceState(null, '', `/setup?step=${step}`);
      open();
      await at(4, 'Choose your starter alerts');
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
      await screen.findByRole('region', { name: 'Step 2 of 4: Log in to Claude' });
      press('Continue');
      await screen.findByRole('region', { name: 'Step 3 of 4: Teach Madison your company' });
      press('Skip');
      const last = await screen.findByRole('region', { name: 'Step 4 of 4: Madison is ready' });
      expect(within(last).queryByText('First check')).toBeNull();
      // Meanwhile there is an ad account to choose: only the server knows it, and the first step has it.
      const fetchNow = vi.mocked(fetch).getMockImplementation()!;
      vi.mocked(fetch).mockImplementation(async (input, init) =>
        String(input) === '/api/setup/done'
          ? Response.json({ error: 'Choose an ad account.', details: { reason: 'choose_ad_account' } }, { status: 409 })
          : fetchNow(input, init),
      );
      press('Open Madison');
      await screen.findByRole('region', { name: 'Step 1 of 4: Connect your ads' });
      expect(screen.getByText('Choose an ad account.')).toBeTruthy();
      vi.mocked(fetch).mockImplementation(fetchNow);
      await vi.waitFor(() => expect(goOn()).toBeTruthy());
      press('Continue without an ad account');
      await screen.findByRole('region', { name: 'Step 4 of 4: Madison is ready' });
      expect(screen.queryByText('Choose an ad account.')).toBeNull();
      press('Open Madison');
      await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith('/'));
      expect(stored()).toEqual([
        { step: 'connect', outcome: 'no_ad_account' },
        { step: 'claude', outcome: 'done' },
        { step: 'brain', outcome: 'skipped' },
        { step: 'connect', outcome: 'no_ad_account' },
      ]);
    });

    it('connects one from the last step after all, and is asked for no step again', async () => {
      outcomes = { connect: 'no_ad_account', claude: 'done', brain: 'skipped' };
      base = live({ complete: false, ads: [none('google'), none('meta')] });
      open();
      const last = await screen.findByRole('region', { name: 'Step 4 of 4: Madison is ready' });
      expect(within(last).getByText('Ad account')).toBeTruthy();
      expect(within(last).getByRole('button', { name: 'Connect an ad account' }).textContent).toBe('Connect');
      expect(within(last).getByRole('button', { name: 'Open Madison' })).toBeTruthy();
      press('Connect an ad account');
      await screen.findByRole('region', { name: 'Step 1 of 4: Connect your ads' });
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
      await at(4, 'Choose your starter alerts');
      fireEvent.click(await screen.findByRole('button', { name: 'Continue without these alerts' }));
      const end = await at(5, 'Madison is ready');
      expect(within(end).getByText('First check')).toBeTruthy();
      expect(within(end).queryByRole('button', { name: 'Connect an ad account' })).toBeNull();
      expect(stored()).toEqual([
        { step: 'connect', outcome: 'done' },
        { step: 'rules', outcome: 'done' },
      ]);
    });

    it('comes back from the login to the first step, also when the address has no step', async () => {
      outcomes = { connect: 'no_ad_account', claude: 'done', brain: 'skipped' };
      base = live({ complete: false, ads: [none('google', 'not_chosen'), none('meta')] });
      window.history.replaceState(null, '', `/setup?connect=${'a'.repeat(32)}`);
      open();
      await screen.findByRole('region', { name: 'Step 1 of 4: Connect your ads' });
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
    outcomes = { connect: 'done', claude: 'done', brain: 'done', rules: 'done' };
    for (const [asked, to] of [
      ['/chat?conversation=abc', '/chat?conversation=abc'],
      ['https://evil.example/', '/'],
      ['//evil.example', '/'],
      ['/setup', '/'],
    ] as const) {
      router.replace.mockClear();
      open({ asked });
      await at(5, 'Madison is ready');
      press('Open Madison');
      await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith(to));
      cleanup();
    }
    // The way back from Zernio's login has no `next`: this tab still knows the page.
    open({ asked: '/rules' });
    await at(5, 'Madison is ready');
    cleanup();
    router.replace.mockClear();
    open();
    await at(5, 'Madison is ready');
    press('Open Madison');
    await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith('/rules'));
  });

  it('speaks of the Zernio connection where the workspace has one to make, and never of a key', async () => {
    const connection = { state: 'none', workspaceName: null, mayWrite: false, connectedBy: null };
    const none = (platform: 'google' | 'meta') => ads(platform, { state: 'missing', customerId: null, name: null });
    zernioLogin = connection;
    base = live({ cloud: true, complete: false, zernio: 'no_key', ads: [none('google'), none('meta')] });
    open();
    const first = await screen.findByRole('region', { name: 'Step 1 of 5: Connect your ads' });
    expect((await within(first).findAllByText('Connect Zernio first.')).length).toBeGreaterThan(0);
    expect(within(first).getByRole('group', { name: 'Zernio connection' })).toBeTruthy();
    expect(within(first).queryByText(/Zernio key first/)).toBeNull();
  });

  it('comes back from "Connect Zernio" to the first step; a later step in the address wins', async () => {
    const none = (platform: 'google' | 'meta') => ads(platform, { state: 'missing', customerId: null, name: null });
    zernioLogin = { state: 'connected', workspaceName: 'Acme', mayWrite: true, connectedBy: 'u1' };
    outcomes = { connect: 'no_ad_account', claude: 'done' };
    base = live({ cloud: true, complete: false, ads: [none('google'), none('meta')] });
    window.history.replaceState(null, '', '/setup?zernio=stored');
    open();
    const first = await screen.findByRole('region', { name: 'Step 1 of 4: Connect your ads' });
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
    // The same with a login that may only read: the way to give the right stays.
    zernioLogin = { state: 'connected', workspaceName: 'Acme', mayWrite: false, connectedBy: 'u1' };
    window.history.replaceState(null, '', '/setup?step=connect');
    open();
    expect(await screen.findByRole('button', { name: 'Allow changes' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Change the Zernio workspace' })).toBeNull();
    cleanup();
    // Zernio works by an API key, and nobody logged in: nothing says it.
    zernioLogin = { state: 'none' };
    base = live({ cloud: true, complete: false, ads: [none('google'), none('meta')] });
    window.history.replaceState(null, '', '/setup?step=connect');
    open();
    const withKey = await screen.findByRole('region', { name: 'Step 1 of 4: Connect your ads' });
    await within(withKey).findByRole('group', { name: 'Choose your ad accounts' });
    expect(within(withKey).queryByRole('group', { name: /^Zernio( key)?$/ })).toBeNull();
    cleanup();
    zernioLogin = { state: 'connected', workspaceName: 'Acme', mayWrite: true, connectedBy: 'u1' };
    window.history.replaceState(null, '', '/setup?zernio=stored&step=brain');
    open();
    await screen.findByRole('region', { name: 'Step 3 of 4: Teach Madison your company' });
  });

  it('self-hosted, shows on the first step what came of the way to Zernio, and opens there when it was skipped before', async () => {
    outcomes = { connect: 'skipped' };
    base = live({ complete: false, zernio: 'no_key', zernioKey: { source: 'reconnect', last4: null, canStore: true } });
    window.history.replaceState(null, '', '/setup?zernio=denied');
    open();
    const first = await screen.findByRole('region', { name: 'Step 1 of 5: Connect your ads' });
    expect(within(first).getByRole('group', { name: 'Zernio' })).toBeTruthy();
    await vi.waitFor(() => expect(window.location.search).toBe('?step=connect'));
  });

  it('offers no skip on a step that Madison needs, also when it was skipped before', async () => {
    const claude = { state: 'needed', setup: 'computer', kind: null, setting: null } as const;
    outcomes = { connect: 'skipped', claude: 'skipped', brain: 'skipped', rules: 'done' };
    base = live({ complete: false, zernio: 'no_key', claude });
    open();
    await at(1, 'Connect your ads');
    expect(screen.queryByRole('button', { name: /Skip|without/ })).toBeNull();
    cleanup();
    base = live({ complete: false, claude });
    window.history.replaceState(null, '', '/setup');
    open();
    await at(2, 'Log in to Claude');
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
      await at(2, 'Log in to Claude');
      window.history.back();
      await at(1, 'Connect your ads');
      window.history.forward();
      await at(2, 'Log in to Claude');
      refresh();
      expect(window.location.search).not.toContain('connect=used');
    } finally {
      window.history.pushState = real.push;
      window.history.replaceState = real.replace;
    }
  });

  it("the browser's Back out of the set-up leaves the address of the other page alone", async () => {
    outcomes = { connect: 'done', claude: 'done' };
    window.history.replaceState(null, '', '/chat?conversation=c1');
    window.history.pushState(null, '', '/setup');
    open();
    await at(3, 'Teach Madison your company');
    press('Back');
    await at(2, 'Log in to Claude');
    window.history.go(-2);
    await vi.waitFor(() => expect(window.location.pathname).toBe('/chat'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(window.location.search).toBe('?conversation=c1');
  });

  describe('the model of a hosted workspace', () => {
    const none = { state: 'none' };
    const keysOf = (anthropic: object = none) => ({
      keys: { zernio: none, anthropic, openai: none, gemini: none },
      model: { provider: 'claude', model: null },
      canStore: true,
      canChange: true,
    });
    const noKey = { state: 'needed', setup: 'computer', kind: 'api_key', setting: null } as const;
    beforeEach(() => {
      outcomes = { connect: 'done' };
      base = live({ cloud: true, complete: false, claude: noKey });
      cloudKeys = keysOf();
    });

    it('is a step with its key, which the later steps do not ask for again', async () => {
      let refuse = true;
      saveKey = () => {
        if (refuse) return Response.json({ error: 'Anthropic does not accept this key.' }, { status: 400 });
        base = { ...base, claude: { ...noKey, state: 'ok' } };
        cloudKeys = keysOf({ state: 'set', last4: 'e-up' });
        return Response.json({ ...cloudKeys, checked: true });
      };
      open();
      const step = await at(2, 'Choose your model');
      // One main button: it saves the key, and the set-up goes on by itself.
      const goOn = () => within(step).queryByRole('button', { name: 'Continue' }) as HTMLButtonElement | null;
      expect(goOn()).toBeNull();
      expect(within(step).queryByRole('button', { name: /Skip/ })).toBeNull();
      // The step cannot be skipped: it leads to a key of the provider that is picked.
      const keyPage = () =>
        within(step)
          .getByRole('link', { name: /^Get a key/ })
          .getAttribute('href');
      expect(keyPage()).toBe('https://platform.claude.com/settings/keys');
      fireEvent.click(within(step).getByRole('radio', { name: 'OpenAI' }));
      expect(keyPage()).toBe('https://platform.openai.com/api-keys');
      fireEvent.click(within(step).getByRole('radio', { name: 'Claude' }));
      const type = () => {
        fireEvent.change(within(step).getByLabelText('Anthropic API key'), { target: { value: 'made-up-key' } });
        press('Save and continue');
      };
      type();
      expect(await within(step).findByText('Anthropic does not accept this key.')).toBeTruthy();
      expect((within(step).getByLabelText('Anthropic API key') as HTMLInputElement).value).toBe('');
      expect(goOn()).toBeNull();
      refuse = false;
      type();
      const brain = await at(3, 'Teach Madison your company');
      expect(await within(brain).findByRole('button', { name: 'Build my brain' })).toBeTruthy();
      expect(within(brain).queryByLabelText('Anthropic API key')).toBeNull();
      press('Skip');
      await at(4, 'Choose your starter alerts');
      fireEvent.click(await screen.findByRole('button', { name: 'Continue without these alerts' }));
      await at(5, 'Madison is ready');
      expect(screen.queryByText(/key/i)).toBeNull();
      expect((screen.getByRole('button', { name: 'Open Madison' }) as HTMLButtonElement).disabled).toBe(false);
    });

    it('can be changed when its key is there', async () => {
      base = live({ cloud: true, claude: { ...noKey, state: 'ok' } });
      cloudKeys = keysOf({ state: 'set', last4: 'e-up' });
      open();
      const step = await at(2, 'Choose your model');
      fireEvent.click(await within(step).findByRole('button', { name: 'Change' }));
      expect(within(step).getByLabelText('Anthropic API key')).toBeTruthy();
      fireEvent.click(within(step).getByRole('button', { name: 'Cancel' }));
      expect(within(step).getByText('Key set')).toBeTruthy();
      // Another model that was picked and not saved: the line is still the one of the saved model.
      fireEvent.click(within(step).getByRole('button', { name: 'Change' }));
      fireEvent.click(within(step).getByRole('radio', { name: /Gemini/ }));
      fireEvent.click(within(step).getByRole('button', { name: 'Cancel' }));
      expect(within(step).queryByText(/Gemini/)).toBeNull();
      expect(within(step).getByText(/Claude/)).toBeTruthy();
    });

    it('keeps the model that works when the key of another one is refused', async () => {
      base = live({ cloud: true, claude: { ...noKey, state: 'ok' } });
      cloudKeys = keysOf({ state: 'set', last4: 'e-up' });
      const fetchNow = vi.mocked(fetch).getMockImplementation()!;
      vi.mocked(fetch).mockImplementation(async (input, init) =>
        String(input) === '/api/settings/keys/gemini'
          ? Response.json({ error: 'Google does not accept this key.' }, { status: 400 })
          : fetchNow(input, init),
      );
      open();
      const step = await at(2, 'Choose your model');
      fireEvent.click(await within(step).findByRole('button', { name: 'Change' }));
      fireEvent.click(within(step).getByRole('radio', { name: /Gemini/ }));
      fireEvent.change(within(step).getByLabelText(/Gemini.*API key/), { target: { value: 'made-up-key' } });
      press('Save and continue');
      expect(await within(step).findByText('Google does not accept this key.')).toBeTruthy();
      expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url) === '/api/settings/model')).toEqual([]);
    });
  });

  it('goes back to the step that broke when the end is refused', async () => {
    outcomes = { connect: 'done', claude: 'done', brain: 'done', rules: 'done' };
    open();
    await at(5, 'Madison is ready');
    const fetchNow = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input) !== '/api/setup/done') return fetchNow(input, init);
      base = live({ complete: false, claude: { state: 'needed', setup: 'computer', kind: null, setting: null } });
      return Response.json({ error: 'Sign Madison in to its model first.' }, { status: 409 });
    });
    press('Open Madison');
    await at(2, 'Log in to Claude');
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('goes back to a required step that stopped working, and says why Continue is off', async () => {
    outcomes = { connect: 'done', claude: 'done', brain: 'done', rules: 'done' };
    base = live({ complete: false, claude: { state: 'needed', setup: 'computer', kind: null, setting: null } });
    open();
    await at(2, 'Log in to Claude');
    expect((screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Log in to Claude first.')).toBeTruthy();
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
    expect(screen.getByRole('region', { name: 'Step 1 of 5: Connect your ads' })).toBeTruthy();
  });
});
