// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { AdsConnection, SetupAnswer, StoryStepId } from '@madison/core/madison';
import { isSetupComplete, needsAttention } from '@madison/core/madison/setup/contract';
import { STORY_STEPS, storyOf } from '@madison/core/madison/setup/story';
import type { RulesStatus } from '@madison/core/madison/setup/rules-contract';

import { AppShell } from '@/components/shell/AppShell';

import { SettingsView } from '../settings/SettingsView';
import { AppNotices } from './AppNotices';
import { adsText } from './connection-text';
import { SetupPage } from './SetupPage';
import { AccountsBadge, SetupBadge } from './SetupNotice';
import { SETUP_KEY } from './use-setup';

const h = vi.hoisted(() => ({
  pathname: '/setup',
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), dismiss: vi.fn(), getToasts: () => [] },
  router: { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() },
  /** `window.location.replace`: a full load. */
  load: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  usePathname: () => h.pathname,
  useRouter: () => h.router,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/components/ui/sonner', () => ({ toast: h.toast }));
vi.mock('@/libs/auth/client', () => ({ authClient: { signOut: vi.fn() } }));

const fetchMock = vi.fn<typeof fetch>();
const ads = (platform: 'google' | 'meta', over: Partial<AdsConnection> = {}): AdsConnection => ({
  platform,
  state: 'connected',
  customerId: '123',
  name: 'Acme Ads',
  adAccountName: null,
  issues: [],
  ...over,
});
const setup = (over: Partial<SetupAnswer> = {}): SetupAnswer => ({
  claude: { state: 'ok', setup: 'computer', kind: 'login', setting: null, plan: 'max' },
  claudeCode: null,
  agentDown: false,
  agentHasKey: true,
  zernio: 'connected',
  ads: [ads('google'), ads('meta')],
  complete: true,
  attention: false,
  zernioKey: { source: 'env', last4: null, canStore: true },
  company: null,
  earlierData: null,
  story: null,
  nextRuns: null,
  ...over,
});
/** The same answer with the story stored at `step`: every step before it was continued. */
const atStep = (answer: SetupAnswer, step: StoryStepId): SetupAnswer => {
  const steps = STORY_STEPS;
  const before = steps.slice(0, steps.indexOf(step)).filter((id) => id !== 'done');
  return {
    ...answer,
    story: storyOf({
      record: { outcomes: Object.fromEntries(before.map((id) => [id, 'done'])) as Partial<Record<StoryStepId, 'done'>>, brainRun: null },
      live: answer,
    }),
  };
};
const answer = (body: unknown, status = 200) => fetchMock.mockImplementation(async () => Response.json(body, { status }));
/** The set-up page, on a first run (`firstRun`) or opened later; Monitoring with its notices (`overApp`). */
const page = ({ firstRun = true } = {}) => <SetupPage firstRun={firstRun} />;
const overApp = () => (
  <AppNotices>
    <p>Monitoring</p>
  </AppNotices>
);
/** Where the page went. */
const leftFor = () => [...h.router.push.mock.calls, ...h.router.replace.mock.calls, ...h.load.mock.calls].map(([href]) => href);
const skipCookie = () => document.cookie.includes('madison-setup-skip=1');
const open = (view = page(), client = new QueryClient()) => render(<QueryClientProvider client={client}>{view}</QueryClientProvider>);

beforeEach(() => {
  // The step is in the address: each test starts with none.
  window.history.replaceState(null, '', '/setup');
  vi.clearAllMocks();
  document.cookie = 'madison-setup-skip=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT';
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  // jsdom loads no page. The rest of the address stays the real one.
  const { location } = window;
  const read = (_: object, key: string) => (key === 'replace' ? h.load : location[key as keyof Location]);
  vi.stubGlobal('location', new Proxy({}, { get: read }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the data of an earlier Madison', () => {
  const fresh = () =>
    fetchMock.mock.calls.filter(([url, init]) => String(url).endsWith('/api/setup/earlier-data') && init?.method === 'POST');
  it('says it was kept; "Start fresh" asks in a modal for the typed word, names what goes, and only then sends the choice', async () => {
    let state: SetupAnswer['earlierData'] = { setupWaits: true, choice: null };
    fetchMock.mockImplementation(async (url, init) => {
      if (String(url).endsWith('/api/setup/earlier-data') && init?.method === 'POST') {
        state = { setupWaits: true, choice: 'fresh' };
        return Response.json({ earlierData: state });
      }
      return Response.json(setup({ earlierData: state }));
    });
    open();
    const card = await screen.findByRole('group', { name: 'Earlier data' });
    expect(card.textContent).toContain('kept it');
    fireEvent.click(within(card).getByRole('button', { name: 'Start fresh' }));
    const modal = screen.getByRole('dialog', { name: 'Delete the earlier data?' });
    expect(modal.textContent).toContain('the database (the chats, reports, rules and findings');
    expect(modal.textContent).toContain('Your company folder and the settings file (.env) stay');
    const go = within(modal).getByRole('button', { name: 'Delete' }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    fireEvent.change(within(modal).getByLabelText('Type delete to confirm'), { target: { value: 'yes' } });
    expect(go.disabled).toBe(true);
    expect(fresh()).toHaveLength(0);
    fireEvent.change(within(modal).getByLabelText('Type delete to confirm'), { target: { value: 'delete' } });
    fireEvent.click(go);
    expect(await within(card).findByRole('status')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(card.textContent).toContain('deletes the earlier data now');
    expect(fresh()).toHaveLength(1);
    expect(JSON.parse(String(fresh()[0][1]?.body))).toEqual({ choice: 'fresh', confirm: 'delete' });
  });
  it('the modal: Cancel, the X and Escape close it and send nothing; a refusal shows in it, and Delete works again', async () => {
    let refuse = true;
    fetchMock.mockImplementation(async (url, init) => {
      if (String(url).endsWith('/api/setup/earlier-data') && init?.method === 'POST') {
        if (refuse) return Response.json({ error: 'Setup does not wait any more.' }, { status: 409 });
        return Response.json({ earlierData: { setupWaits: true, choice: 'fresh' } });
      }
      return Response.json(setup({ earlierData: { setupWaits: true, choice: null } }));
    });
    document.cookie = 'madison-setup-skip=1; path=/';
    open();
    const card = await screen.findByRole('group', { name: 'Earlier data' });
    const start = () => fireEvent.click(within(card).getByRole('button', { name: 'Start fresh' }));
    start();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    start();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    start();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fresh()).toHaveLength(0);
    start();
    const modal = screen.getByRole('dialog');
    fireEvent.change(within(modal).getByLabelText('Type delete to confirm'), { target: { value: 'delete' } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Delete' }));
    expect(await within(modal).findByText('Setup does not wait any more.')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBe(modal);
    expect(card.textContent).toContain('kept it');
    expect(skipCookie()).toBe(true);
    refuse = false;
    await vi.waitFor(() => expect((within(modal).getByRole('button', { name: 'Delete' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(within(modal).getByRole('button', { name: 'Delete' }));
    expect(await within(card).findByRole('status')).toBeTruthy();
    expect(fresh()).toHaveLength(2);
    // The next sign-in is an empty Madison: its set-up shows again.
    expect(skipCookie()).toBe(false);
  });
  it('"Keep it" keeps it: a done row on the first page', async () => {
    let state: SetupAnswer['earlierData'] = { setupWaits: true, choice: null };
    fetchMock.mockImplementation(async (url, init) => {
      if (String(url).endsWith('/api/setup/earlier-data') && init?.method === 'POST') {
        state = { setupWaits: true, choice: 'keep' };
        return Response.json({ earlierData: state });
      }
      return Response.json(setup({ earlierData: state }));
    });
    open();
    fireEvent.click(within(await screen.findByRole('group', { name: 'Earlier data' })).getByRole('button', { name: 'Keep it' }));
    await vi.waitFor(() => expect(screen.getByRole('group', { name: 'Earlier data' }).textContent).toContain('Kept'));
    expect(JSON.parse(String(fresh()[0][1]?.body))).toEqual({ choice: 'keep' });
  });
  it('when setup does not wait any more: no button that deletes, only the command, as text', async () => {
    answer(setup({ earlierData: { setupWaits: false, choice: null } }));
    open();
    const card = await screen.findByRole('group', { name: 'Earlier data' });
    expect(within(card).queryByRole('button', { name: 'Start fresh' })).toBeNull();
    expect(within(card).getByText('scripts/setup --fresh').tagName).toBe('CODE');
  });
  it('shows over the open app too, for a Madison that was set up before', async () => {
    answer(setup({ earlierData: { setupWaits: true, choice: null } }));
    open(overApp());
    expect(await screen.findByRole('group', { name: 'Earlier data' })).toBeTruthy();
    expect(screen.getByText('Monitoring')).toBeTruthy();
  });
});

describe('the step of the brain while the agent misses an answer', () => {
  const at = (
    over: Partial<SetupAnswer> = {},
    outcomes: Partial<Record<StoryStepId, 'done' | 'skipped'>> = { connect: 'done' },
  ): SetupAnswer => {
    const live = setup({ complete: false, ...over });
    return { ...live, story: storyOf({ record: { outcomes, brainRun: null }, live }) };
  };
  const DOWN = { agentDown: true, claude: null };
  /** The next look of the page, with its answer drawn. */
  const readAgain = (client: QueryClient) =>
    act(async () => {
      await client.refetchQueries({ queryKey: SETUP_KEY });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  let now: SetupAnswer;
  const start = async () => {
    now = at();
    fetchMock.mockImplementation(async (input, init) => {
      const path = String(input);
      if (path.endsWith('/api/setup/story') && init?.method) {
        now = at(DOWN, { connect: 'done', brain: 'skipped' });
        return Response.json({ story: now.story });
      }
      if (path === '/api/brain') return Response.json({ starter: true, nodes: [], edges: [] });
      return path.replace('?look=quick', '') === '/api/setup'
        ? Response.json(now)
        : Response.json({ error: 'not in this test' }, { status: 500 });
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    open(page(), client);
    await screen.findByRole('region', { name: 'Step 2 of 4: Teach Madison your company' });
    return client;
  };
  it('keeps the step, and goes on when the person skips it meanwhile', async () => {
    const client = await start();
    now = at(DOWN);
    // The server knows of no model now, so its story has no step for the brain.
    expect(now.story?.current).toBe('rules');
    await readAgain(client);
    expect(screen.getByRole('region', { name: 'Step 2 of 4: Teach Madison your company' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(await screen.findByRole('region', { name: /Choose your starter alerts/ })).toBeTruthy();
  });
  it('goes back to an earlier step that stopped working meanwhile', async () => {
    const client = await start();
    now = at({ ...DOWN, zernio: 'wrong_key' });
    await readAgain(client);
    expect(await screen.findByRole('region', { name: /Connect your ads/ })).toBeTruthy();
  });
});

describe('SetupPage', () => {
  it('stays on the set-up page when every step is done, and opens Monitoring only on "Open Madison", with a full load', async () => {
    answer(atStep(setup(), 'done'));
    open();
    expect(await screen.findByText('Set up Madison')).toBeTruthy();
    expect(leftFor()).toEqual([]);
    await vi.waitFor(() => expect((screen.getByRole('button', { name: 'Open Madison' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Open Madison' }));
    await vi.waitFor(() => expect(h.load).toHaveBeenCalledExactlyOnceWith('/'));
    // A move of the router would keep the frame of the set-up. No skip is needed: the end of the set-up is stored.
    expect(h.router.replace).not.toHaveBeenCalled();
    expect(skipCookie()).toBe(false);
    const done = fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/api/setup/done'));
    expect(done).toHaveLength(1);
    expect(done[0][1]?.method).toBe('POST');
  });
  it('opens the page asked for, and keeps the button off until the page leaves; it works again when the browser shows the page again', async () => {
    answer(atStep(setup(), 'done'));
    open(<SetupPage firstRun asked="/rules?from=a-mail" />);
    await vi.waitFor(() => expect((screen.getByRole('button', { name: 'Open Madison' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Open Madison' }));
    await vi.waitFor(() => expect(h.load).toHaveBeenCalledExactlyOnceWith('/rules?from=a-mail'));
    await act(() => new Promise((done) => setTimeout(done, 50)));
    const button = screen.getByRole('button', { name: 'Opening…' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(h.load).toHaveBeenCalledTimes(1);
    act(() => void window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true })));
    await vi.waitFor(() => expect((screen.getByRole('button', { name: 'Open Madison' }) as HTMLButtonElement).disabled).toBe(false));
  });
  it('stays on the page, and says why, when the Done button is not stored', async () => {
    fetchMock.mockImplementation(async (url, init) =>
      String(url).endsWith('/api/setup/done') && init?.method === 'POST'
        ? Response.json({ error: 'Madison could not save that. Try again.' }, { status: 503 })
        : Response.json(atStep(setup(), 'done')),
    );
    open();
    await vi.waitFor(() => expect((screen.getByRole('button', { name: 'Open Madison' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Open Madison' }));
    expect(await screen.findByText('Madison could not save that. Try again.')).toBeTruthy();
    expect(leftFor()).toEqual([]);
  });
  it('has Continue of the first step off until one ad account is chosen, and says why', async () => {
    answer(
      setup({
        complete: false,
        attention: true,
        ads: [
          ads('google', { state: 'not_chosen', customerId: null, name: null, adAccountName: null }),
          ads('meta', { state: 'not_chosen', customerId: null, name: null, adAccountName: null }),
        ],
      }),
    );
    open();
    const button = (await screen.findByRole('button', { name: 'Continue' })) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByText('Choose an ad account first.')).toBeTruthy();
    // Readable when off: the muted text colour, not the pale disabled grey of the UI kit.
    expect(button.className).toContain('look-v2:disabled:not-aria-busy:text-muted-foreground');
    expect(button.className).not.toContain('--text-disabled');
  });
  it('sees a platform that was connected in Zernio itself when the person comes back to the tab; Check again shows only when that look fails', async () => {
    const none = { customerId: null, name: null, adAccountName: null };
    const cloud = (meta: AdsConnection['state']) =>
      atStep(setup({ cloud: true, ads: [ads('google'), ads('meta', { ...none, state: meta })] }), 'connect');
    // As the browser says it when the tab is shown again.
    const comeBack = () => act(async () => void window.dispatchEvent(new Event('visibilitychange')));
    answer(cloud('missing'));
    open();
    expect(await screen.findByRole('button', { name: 'Connect Meta Ads' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
    answer({ error: 'down' }, 500);
    await comeBack();
    const again = await screen.findByRole('button', { name: 'Check again' });
    expect(screen.getByText('Madison could not check your ad accounts.')).toBeTruthy();
    answer(cloud('missing'));
    fireEvent.click(again);
    // The whole row goes, not only the words of the button while it checks.
    await vi.waitFor(() => expect(screen.queryByText('Madison could not check your ad accounts.')).toBeNull());
    // At once, although the last look is only a moment old and nothing needs attention.
    answer(cloud('not_chosen'));
    await comeBack();
    expect(await screen.findByRole('button', { name: 'Choose ad account' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Connect Meta Ads' })).toBeNull();
  });
  it('shows the same step after a reload', async () => {
    // One ad account is chosen, the other platform is open, and nothing was pressed: a new load of the page shows the same steps.
    answer(setup({ ads: [ads('google'), ads('meta', { state: 'not_chosen', customerId: null, name: null, adAccountName: null })] }));
    open();
    expect(await screen.findByRole('button', { name: 'Choose ad account' })).toBeTruthy();
    cleanup();
    open();
    expect(await screen.findByRole('button', { name: 'Choose ad account' })).toBeTruthy();
    expect(leftFor()).toEqual([]);
  });
  it('asks for action only on the missing steps', async () => {
    answer(
      setup({
        complete: false,
        attention: true,
        claude: { state: 'needed', setup: 'computer', kind: null, setting: null },
        ads: [ads('google'), ads('meta', { state: 'missing', customerId: null, name: null, adAccountName: null })],
      }),
    );
    open();
    expect(await screen.findByText('Set up Madison')).toBeTruthy();
    expect(leftFor()).toEqual([]);
    // The row for Meta Ads has one button, which opens the login in Zernio.
    expect(screen.getByRole('group', { name: 'Meta Ads' }).textContent).toBe('Meta AdsConnect');
    expect(screen.getByRole('button', { name: 'Connect Meta Ads' }).textContent).toBe('Connect');
    expect(screen.queryByRole('link', { name: /in Zernio$/ })).toBeNull();
    expect(screen.getByRole('group', { name: 'Google Ads' }).textContent).toContain('Google AdsAcme Ads123Connected');
  });
  it('shows the steps at once on a state that it has, also when a new look hangs', () => {
    fetchMock.mockImplementation(() => new Promise(() => {}));
    const client = new QueryClient();
    client.setQueryData(['madison-setup'], setup(), { updatedAt: Date.now() - 60_000 });
    open(undefined, client);
    expect(fetchMock).toHaveBeenCalled();
    expect(screen.getByText('Set up Madison')).toBeTruthy();
    expect(leftFor()).toEqual([]);
  });

  describe('while a person chooses an ad account', () => {
    const ACME = { connectionId: 'a', customerId: '123', name: 'Acme', businessName: null, currency: 'EUR', timeZone: 'Europe/Madrid' };
    const todo = (over: Partial<SetupAnswer> = {}) =>
      setup({
        complete: false,
        attention: true,
        ads: [
          ads('google', { state: 'not_chosen', customerId: null, name: null, adAccountName: null }),
          ads('meta', { state: 'not_chosen', customerId: null, name: null, adAccountName: null }),
        ],
        ...over,
      });
    /** The state that the page gets, what Zernio lists for Google, and the answer of the save. */
    let state: SetupAnswer;
    let google: () => Response;
    let save: () => Response | Promise<Response>;
    let client: QueryClient;
    const REFUSED = () => Response.json({ error: 'The company folder did not take the change' }, { status: 409 });
    const NOT_TOLD = () => Response.json({ ok: true, agentKnows: false });
    const row = (name: string) => within(screen.getByRole('group', { name }));
    const press = async (platform: string, name: string | RegExp) => fireEvent.click(await row(platform).findByRole('button', { name }));
    /** The picker is a dialog outside the row. */
    const pick = async (name: RegExp) => fireEvent.click(await screen.findByRole('option', { name }));
    /** React Query tells the page about a new state a moment after it has it. */
    const settle = () =>
      act(
        () =>
          new Promise<void>((resolve) => {
            setTimeout(resolve, 20);
          }),
      );
    const look = async () => {
      await act(() => client.refetchQueries());
      await settle();
    };
    let rulesNow: RulesStatus[];
    beforeEach(async () => {
      rulesNow = [];
      state = todo();
      google = () => Response.json({ adAccounts: [ACME] });
      save = () => Response.json({ ok: true, agentKnows: true });
      fetchMock.mockImplementation(async (input, init) => {
        if (String(input).includes('/api/setup/rules')) return Response.json({ rules: rulesNow });
        if (!String(input).includes('/ad-accounts')) return Response.json(state);
        if (init?.method === 'PUT') return save();
        return String(input).includes('platform=google') ? google() : Response.json({ adAccounts: [ACME] });
      });
      client = new QueryClient();
      open(undefined, client);
      await screen.findByText('Set up Madison');
    });
    /** A save that waits; what it answers ends it. */
    const slowSave = async () => {
      let end: (response: Response) => void = () => {};
      save = () =>
        new Promise((resolve) => {
          end = resolve;
        });
      await press('Meta Ads', 'Choose ad account');
      await pick(/^Acme/);
      await screen.findByText('Saving…');
      return (response: Response) => act(async () => end(response));
    };

    it('keeps the set-up page after the first ad account: it marks the platform done, offers the other one, and offers Continue', async () => {
      save = () => {
        state = setup({ ads: [ads('google'), ads('meta', { state: 'not_chosen', customerId: null, name: null, adAccountName: null })] });
        return Response.json({ ok: true, agentKnows: true });
      };
      await press('Google Ads', 'Choose ad account');
      await pick(/^Acme/);
      expect(await row('Meta Ads').findByRole('button', { name: 'Choose ad account' })).toBeTruthy();
      await settle();
      expect(screen.getByText('Set up Madison')).toBeTruthy();
      expect(leftFor()).toEqual([]);
      expect(row('Google Ads').getByText('Connected')).toBeTruthy();
      expect(row('Meta Ads').queryByText('Connected')).toBeNull();
      expect(screen.queryByRole('group', { name: 'Rules of Google Ads' })).toBeNull();
      expect(((await screen.findByRole('button', { name: 'Continue' })) as HTMLButtonElement).disabled).toBe(false);
    });
    it("shows how the server makes Madison's rules on the chosen ad account, and asks for none itself", async () => {
      save = () => {
        state = setup({ ads: [ads('google'), ads('meta', { state: 'not_chosen', customerId: null, name: null, adAccountName: null })] });
        rulesNow = [{ platform: 'google', customerId: '123', state: 'making', nextTryAt: null, problem: null }];
        return Response.json({ ok: true, agentKnows: true });
      };
      await press('Google Ads', 'Choose ad account');
      await pick(/^Acme/);
      const line = () => screen.findByRole('status', { name: 'Alert rules of Google Ads' });
      expect((await line()).textContent).toBe('Making alert rules…');
      // Making the rules does not hold the page: Continue is on at once.
      expect(((await screen.findByRole('button', { name: 'Continue' })) as HTMLButtonElement).disabled).toBe(false);
      rulesNow = [
        { platform: 'google', customerId: '123', state: 'failed', nextTryAt: '2026-12-16T10:05:00.000Z', problem: 'Zernio is busy.' },
      ];
      await look();
      expect((await line()).textContent).toMatch(
        /^Alert rules not made yet\. Zernio is busy\. Madison tries again (?:tomorrow |on [^.]+ )?at \d\d:\d\d\.$/,
      );
      rulesNow = [{ platform: 'google', customerId: '123', state: 'ready', nextTryAt: null, problem: null }];
      await look();
      expect((await line()).textContent).toBe('Alert rules ready.');
      // The browser only reads: the server makes the rules.
      const writes = fetchMock.mock.calls.filter(
        ([url, init]) => String(url).includes('/api/setup/rules') && init?.method && init.method !== 'GET',
      );
      expect(writes).toHaveLength(0);
    });
    it('keeps Continue off during the save, and says in a toast that the agent does not know the ad account', async () => {
      const end = await slowSave();
      state = setup();
      await look();
      expect(((await screen.findByRole('button', { name: 'Continue' })) as HTMLButtonElement).disabled).toBe(true);
      await end(NOT_TOLD());
      await look();
      expect(h.toast.warning.mock.calls[0]![0]).toMatch(/could not change the table of ad accounts/);
      expect(leftFor()).toEqual([]);
      expect(((await screen.findByRole('button', { name: 'Continue' })) as HTMLButtonElement).disabled).toBe(false);
    });
    it.each([
      ['complete', () => setup()],
      [
        'without an answer of Zernio',
        () => setup({ zernio: 'unknown', ads: [ads('google', { state: 'unknown' }), ads('meta', { state: 'unknown' })] }),
      ],
    ])('a state that is %s during the save does not hide its result', async (_name, seen) => {
      const end = await slowSave();
      state = seen();
      await look();
      expect(client.getQueryData<SetupAnswer>(['madison-setup'])?.complete).toBe(true);
      expect(leftFor()).toEqual([]);
      state = todo();
      await end(REFUSED());
      expect((await row('Meta Ads').findByRole('alert')).textContent).toContain('The company folder did not take the change');
      // Nothing is saved, so the steps go on, and the reason stays.
      await settle();
      expect(row('Meta Ads').getByRole('alert')).toBeTruthy();
      expect(screen.getByText('Set up Madison')).toBeTruthy();
      expect(row('Meta Ads').getByRole('button', { name: 'Choose ad account' })).toBeTruthy();
    });
    it('waits for the new state when the person closes a refusal before it comes', async () => {
      const end = await slowSave();
      state = setup();
      await look();
      let answer: () => void = () => {};
      const others = fetchMock.getMockImplementation()!;
      fetchMock.mockImplementation((input, init) =>
        String(input).endsWith('/api/setup')
          ? new Promise((resolve) => {
              answer = () => resolve(Response.json(todo()));
            })
          : others(input, init),
      );
      await end(REFUSED());
      await settle();
      expect(leftFor()).toEqual([]);
      await act(async () => answer());
      await settle();
      expect(screen.getByText('Set up Madison')).toBeTruthy();
    });
    it.each([
      [
        'an empty list',
        () => Response.json({ adAccounts: [] }),
        async () => {
          expect(await screen.findByText(/login has no ad account/)).toBeTruthy();
          // The picker is a dialog: it closes before the other row can be used.
          fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
          await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        },
      ],
      [
        'a problem',
        () => Response.json({ error: 'Zernio did not answer' }, { status: 502 }),
        async () => {
          expect((await screen.findByRole('alert')).textContent).toContain('Zernio did not answer');
          fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
          await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        },
      ],
    ])('%s in the other row does not stop the person from finishing', async (_name, answered, seen) => {
      google = answered;
      await press('Google Ads', 'Choose ad account');
      await seen();
      save = () => {
        state = setup();
        return Response.json({ ok: true, agentKnows: true });
      };
      await press('Meta Ads', 'Choose ad account');
      await pick(/^Acme/);
      await settle();
      expect(leftFor()).toEqual([]);
      expect(((await screen.findByRole('button', { name: 'Continue' })) as HTMLButtonElement).disabled).toBe(false);
    });
  });
  it('"Open Monitoring" on a set-up that cannot be read opens the app for this browser session: a cookie that its server page reads', async () => {
    fetchMock.mockImplementation(async () => Response.json({ error: 'down' }, { status: 500 }));
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Open Monitoring' }, { timeout: 5000 }));
    // A full load: else the frame of the set-up stays, without the menu.
    expect(h.load).toHaveBeenCalledExactlyOnceWith('/');
    expect(h.router.push).not.toHaveBeenCalled();
    expect(skipCookie()).toBe(true);
    // A session cookie: no expiry, so it ends when the browser closes.
    expect(document.cookie).not.toMatch(/expires|max-age/i);
  });
  it('shows a banner, never the steps, over Monitoring when a connection breaks after the set-up was done once', async () => {
    answer(
      setup({
        complete: false,
        attention: true,
        claude: { state: 'needed', setup: 'computer', kind: null, setting: null },
        ads: [ads('google', { state: 'reconnect' })],
      }),
    );
    open(overApp());
    expect(screen.getByText('Monitoring')).toBeTruthy();
    expect(await screen.findByRole('link', { name: 'Open Settings' })).toBeTruthy();
    expect(screen.queryByText('Set up Madison')).toBeNull();
  });
  it('waits for a slow answer, and offers no way around the set-up', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(() => new Promise(() => {}));
    open();
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(screen.getByText('Loading your set-up…')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open Monitoring' })).toBeNull();
    expect(leftFor()).toEqual([]);
    expect(skipCookie()).toBe(false);
  });
  it('offers to try again when the state cannot be read, and Monitoring on a first run only; it never leaves by itself', async () => {
    answer({ message: 'broken' }, 500);
    open();
    expect(await screen.findByText('Madison could not load your set-up.')).toBeTruthy();
    expect(leftFor()).toEqual([]);
    expect(skipCookie()).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Open Monitoring' }));
    expect(h.load).toHaveBeenCalledWith('/');
    cleanup();
    open(page({ firstRun: false }));
    expect(await screen.findByText('Madison could not load your set-up.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open Monitoring' })).toBeNull();
  });
  it('stays on a first run reached through the tab after a failed look: the next look gets its chance', async () => {
    const client = new QueryClient();
    answer({ message: 'broken' }, 500);
    const { unmount } = open(undefined, client);
    await screen.findByText('Madison could not load your set-up.');
    unmount();
    answer(setup({ complete: false, attention: true, zernio: 'no_key' }));
    open(undefined, client);
    expect(await screen.findByText('Set up Madison')).toBeTruthy();
    expect(leftFor()).toEqual([]);
  });
});

describe('SettingsView', () => {
  it('shows the kind of login with its plan and the Zernio key, and no ad accounts', async () => {
    answer(setup());
    open(<SettingsView />);
    expect(await screen.findByText('Logged in')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Zernio' })).toBeTruthy();
    // The ad accounts have their own page, and no second list here.
    expect(screen.queryByRole('group', { name: 'Google Ads' })).toBeNull();
    expect(screen.queryByText('Choose your ad accounts')).toBeNull();
  });
  it('says of an API key only that it is saved, not its setting', async () => {
    answer(setup({ claude: { state: 'ok', setup: 'docker', kind: 'api_key', setting: 'ANTHROPIC_API_KEY' } }));
    open(<SettingsView />);
    expect(await screen.findByText('Key saved')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/set in \.env/);
  });
  it('shows no checks or rules section, and no Claude token panel: the connections only', async () => {
    answer(setup());
    open(<SettingsView />);
    await screen.findByText('Logged in');
    expect(screen.queryByText(/Madison.s (checks|rules)/)).toBeNull();
    expect(screen.queryByLabelText('Claude token')).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/checks'))).toBe(false);
  });
});

describe('a set-up that another window can finish', () => {
  it('asks the server for its frame when the person comes back, only until it is finished', async () => {
    answer(setup());
    const { unmount } = open(page({ firstRun: true }));
    await screen.findByRole('heading', { name: 'Set up Madison' });
    h.router.refresh.mockClear();
    fireEvent.focus(window);
    expect(h.router.refresh).toHaveBeenCalledTimes(1);
    unmount();
    open(page({ firstRun: false }));
    fireEvent.focus(window);
    expect(h.router.refresh).toHaveBeenCalledTimes(1);
  });
});

describe('The marks of Settings (account menu) and Ad accounts (nav)', () => {
  const shell = (settingsBadge?: ReactNode) => (
    <AppShell
      user={{ name: 'Owner', email: 'owner@example.com' }}
      settingsBadge={settingsBadge}
      accountsTab={Boolean(settingsBadge)}
      accountsBadge={settingsBadge ? <AccountsBadge /> : null}
    >
      <p>Page</p>
    </AppShell>
  );
  // The set-up has no app around it: the marks are on every other page.
  beforeEach(() => {
    h.pathname = '/';
    window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  });
  it('has a badge while a connection needs a person', async () => {
    answer(setup({ zernio: 'wrong_key', attention: true }));
    open(shell(<SetupBadge />));
    expect(await screen.findByRole('button', { name: /^Account of .*Needs attention/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Ad accounts.*Needs attention/ })).toBeNull();
  });
  it('has a badge when a working ad account has issues in Zernio, as its row says "Needs attention"', async () => {
    const live = setup({ ads: [ads('google', { issues: ['The billing of this ad account failed.'] }), ads('meta')] });
    // The core rule makes the answer's attention: the badge and the row read one fact.
    answer({ ...live, complete: isSetupComplete(live), attention: needsAttention(live) });
    expect(needsAttention(live)).toBe(true);
    expect(isSetupComplete(live)).toBe(true);
    open(shell(<SetupBadge />));
    expect(await screen.findByRole('link', { name: /Ad accounts.*Needs attention/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Needs attention/ })).toBeNull();
    expect(adsText(live.ads[0]!).label).toBe('Needs attention');
  });
  it('has no badge for working ad accounts with no issues', async () => {
    const live = setup();
    expect(needsAttention(live)).toBe(false);
    answer({ ...live, attention: needsAttention(live) });
    open(shell(<SetupBadge />));
    await act(() => vi.waitFor(() => expect(fetchMock).toHaveBeenCalled()));
    // The answer is drawn.
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.queryByLabelText('Needs attention')).toBeNull();
  });
  it('loses the badge within a minute after the agent service is back', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      answer(setup({ agentDown: true, claude: null, attention: true }));
      open(shell(<SetupBadge />));
      await screen.findByRole('button', { name: /^Account of .*Needs attention/ });
      answer(setup());
      await act(() => vi.advanceTimersByTimeAsync(61_000));
      expect(screen.queryByLabelText('Needs attention')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
  it('are not there on the hosted Madison', () => {
    open(shell());
    expect(screen.queryByLabelText('Needs attention')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
