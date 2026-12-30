// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type CloudKeys, type CloudZernioLogin, ZERNIO_CONNECT_RESULTS } from '@madison/core/madison/setup/cloud-keys-contract';

const nav = vi.hoisted(() => ({ search: '', replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: nav.replace }),
  usePathname: () => '/settings',
  useSearchParams: () => new URLSearchParams(nav.search),
}));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));

import { StopAutomatic } from '../rules/StopAutomatic';
import { CloudKeyField } from './CloudKeyField';
import { CloudKeysNotice } from './CloudKeysNotice';
import { ZernioConnectNotice, ZernioLoginField, ZernioWorkspaceRow } from './ZernioLoginField';
import { useSetup } from '../setup/use-setup';
import { cloudZernioText } from './connection-states';
import { ZernioRow } from './ZernioRow';

/** A red or an orange that shows: not the class of a field that is marked wrong, which is off here. */
const RED_OR_ORANGE = /(?<!aria-invalid:)\b(text|bg|border)-(danger|warning)/;
const LOGIN_API = '/api/settings/zernio-login';
const NONE = { state: 'none', last4: null } as const;
const login = (over: Partial<CloudZernioLogin> = {}): CloudZernioLogin => ({
  state: 'none',
  workspaceName: null,
  mayWrite: false,
  readOnlyChosen: false,
  barClosed: false,
  connectedBy: null,
  ...over,
});
const CONNECTED = login({ state: 'connected', workspaceName: 'Acme', mayWrite: true, connectedBy: 'u-olga' });
const keysWith = (zernioLogin: CloudZernioLogin, { key = false, canChange = true } = {}) =>
  ({
    keys: {
      zernio: key ? { state: 'set', last4: 'ZRN1' } : NONE,
      anthropic: { state: 'set', last4: 'ANT1' },
      openai: NONE,
      gemini: NONE,
    },
    model: { provider: 'claude', model: null },
    canStore: true,
    canChange,
    zernioLogin,
  }) as unknown as CloudKeys;

const calls: { method: string; url: string; body?: unknown }[] = [];
const answers: {
  start: () => Response;
  disconnect: () => Response;
  rulesOn: () => Response;
  stop: () => Response;
  keys: CloudKeys;
  setup: object;
} = {} as never;
const assign = vi.fn();
const people: { members?: { userId: string; role: string }[] } = {};

const show = (node: React.ReactNode) => render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>);
function card(zernioLogin: CloudZernioLogin, options: { key?: boolean; canChange?: boolean; onUseKey?: () => void } = {}) {
  const onChange = vi.fn();
  function Row() {
    const { data } = useSetup();
    return (
      <ZernioRow
        keys={keysWith(zernioLogin, options)}
        state={cloudZernioText(keysWith(zernioLogin, options), data)}
        login={zernioLogin}
        onUseKey={options.onUseKey ?? null}
        onChange={onChange}
      />
    );
  }
  show(<Row />);
  return onChange;
}
/** The row of a set-up answer that says `zernio`, once the page has it. */
async function rowWhen(zernio: string, ...from: Parameters<typeof card>) {
  answers.setup = { ...answers.setup, zernio };
  card(...from);
  await waitFor(() => expect(calls.some(({ url }) => url === '/api/setup')).toBe(true));
  return screen.getByRole('group', { name: 'Zernio connection' });
}
const names = () => screen.queryAllByRole('button').map((button) => button.textContent);
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
  calls.length = 0;
  nav.search = '';
  delete people.members;
  nav.replace.mockReset();
  assign.mockReset();
  answers.start = () => Response.json({ url: 'https://zernio.test/oauth/authorize?state=s' });
  answers.disconnect = () => Response.json({ ...keysWith(login()), ended: true });
  answers.keys = keysWith(login());
  answers.setup = { zernio: 'connected', zernioKey: null, agentHasKey: null, ads: [] };
  answers.rulesOn = () => Response.json({ on: 0, automatic: 0, complete: true });
  answers.stop = () => Response.json({ stopped: [], failed: [] });
  vi.stubGlobal('location', { ...window.location, assign });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url === LOGIN_API) return method === 'DELETE' ? answers.disconnect() : method === 'GET' ? answers.rulesOn() : answers.start();
      if (url === '/api/rules/stop-automatic') return answers.stop();
      if (url === '/api/setup') return Response.json(answers.setup);
      if (url === '/api/workspace/members') return Response.json(people);
      return Response.json(answers.keys);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the Zernio connection of a workspace', () => {
  it('takes the owner to Zernio, and stays busy until the browser leaves or comes back', async () => {
    card(login());
    await press('Connect Zernio');
    await waitFor(() => expect(assign).toHaveBeenCalledExactlyOnceWith('https://zernio.test/oauth/authorize?state=s'));
    expect(calls.filter(({ url }) => url !== '/api/workspace/members' && url !== '/api/setup')).toEqual([
      { method: 'POST', url: LOGIN_API, body: { from: 'settings', wish: 'connect' } },
    ]);
    // The row says what goes on.
    expect(screen.getByText('Connecting')).toBeTruthy();
    const button = screen.getByRole('button', { name: /Connect Zernio/ }) as HTMLButtonElement;
    expect(button.disabled || button.getAttribute('aria-busy') === 'true').toBe(true);
    // The Back button of the browser on Zernio's page: the same page again, ready to press.
    window.dispatchEvent(new Event('pageshow'));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Connect Zernio' }) as HTMLButtonElement).disabled).toBe(false));
  });

  it('says so when Zernio’s page cannot be opened, and offers it again', async () => {
    answers.start = () => new Response('{}', { status: 500 });
    card(login());
    await press('Connect Zernio');
    expect(await screen.findByText(/Madison could not open Zernio|Try again/)).toBeTruthy();
    expect(assign).not.toHaveBeenCalled();
    expect(names()).toContain('Connect');
  });

  it.each([
    [
      'no login',
      login(),
      {},
      'Not connected',
      ['Connect'],
      /^For alerts, “Ads” and “Accounts and profiles” need “Read and write” in Zernio\. Madison changes/,
    ],
    [
      'an ended login',
      login({ state: 'reconnect' }),
      {},
      'Connection ended',
      ['Connect again', 'Disconnect'],
      /cannot read your ads.*For alerts, “Ads” and “Accounts and profiles” need “Read and write” in Zernio/,
    ],
    [
      'a login that may only read',
      { ...CONNECTED, mayWrite: false },
      {},
      'Connected',
      ['Connect again', 'Disconnect', 'Allow changes'],
      /^Madison can’t create alerts or change anything\. To allow changes, choose “Read and write” for “Ads” and “Accounts and profiles” in Zernio\. Madison changes your ads only when you approve it, or by a rule that you set to automatic\.$/,
    ],
    [
      'a login that does not work now',
      login({ state: 'unavailable' }),
      {},
      'No answer',
      ['Connect again', 'Disconnect'],
      /for an hour, connect again/,
    ],
  ])('with %s: its state, one next step first, and what the owner must know', async (_name, state, options, label, buttons, text) => {
    await rowWhen(state.state === 'connected' ? 'connected' : 'no_key', state, options);
    expect(await screen.findByText(label)).toBeTruthy();
    expect(names()).toEqual(buttons);
    const step = buttons.includes('Allow changes') ? 'Allow changes' : buttons[0] === 'Connect' ? 'Connect Zernio' : buttons[0]!;
    expect(screen.getByRole('button', { name: step }).className).toMatch(/border-input|bg-primary/);
    // The button of the missing right is the only main one.
    if (step === 'Allow changes') expect(screen.getByRole('button', { name: 'Connect again' }).className).not.toContain('border-input');
    expect(screen.getByText(text)).toBeTruthy();
  });

  it('works with the API key when there is no login: it says so, and the login is a way and not a step', async () => {
    const row = await rowWhen('connected', login(), { key: true });
    expect(await within(row).findByText('Connected')).toBeTruthy();
    expect(within(row).getByText('API key')).toBeTruthy();
    expect(names()).toEqual(['Connect Zernio']);
    expect(screen.getByRole('button', { name: 'Connect Zernio' }).className).not.toContain('border-input');
  });

  it('offers the API key only where the page asks for it', async () => {
    const onUseKey = vi.fn();
    card(login(), { onUseKey });
    await press('Use an API key instead');
    expect(onUseKey).toHaveBeenCalledTimes(1);
  });

  it('of a login that may only read and has another problem: the button does what the text says, and the right waits', async () => {
    const readOnly = { ...CONNECTED, mayWrite: false };
    const waits = within(await rowWhen('unknown', readOnly));
    expect(await waits.findByText(/for an hour, connect again/)).toBeTruthy();
    expect(names()).toEqual(['Connect again', 'Disconnect']);
    cleanup();
    const refused = within(await rowWhen('wrong_key', readOnly));
    // It is refused: that comes before the right to change.
    expect(await refused.findByText(/does not accept this connection now, so Madison cannot read your ads/)).toBeTruthy();
    expect(refused.queryByRole('group', { name: 'What Madison can do with your ads' })).toBeNull();
    expect(names()).toEqual(['Connect again', 'Disconnect']);
  });

  it('names the Zernio workspace it works with, and has nothing that must be done', async () => {
    const row = within(await rowWhen('connected', CONNECTED));
    expect(row.getByText('Acme')).toBeTruthy();
    expect(await row.findByText('Connected')).toBeTruthy();
    expect(names()).toEqual(['Connect again', 'Disconnect', 'Change to view only']);
    for (const name of ['Connect again', 'Disconnect'])
      expect(screen.getByRole('button', { name }).className).not.toContain('border-input');
    for (const button of screen.getAllByRole('button')) expect(button.className).not.toContain('bg-primary');
    expect(screen.queryByText('Use an API key instead')).toBeNull();
  });

  it('does not say Connected for a login that Zernio does not take now', async () => {
    const row = await rowWhen('wrong_key', CONNECTED);
    expect(await within(row).findByText('Not working')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Connect again' }).className).toContain('border-input');
    cleanup();
    expect(await within(await rowWhen('unknown', CONNECTED)).findByText('No answer')).toBeTruthy();
    cleanup();
    // The login is there, and Zernio gave no token for it now: it did not end, so there is nothing to do.
    const waits = await rowWhen('no_key', CONNECTED);
    expect(await within(waits).findByText('No answer')).toBeTruthy();
    expect(within(waits).queryByText('Not connected')).toBeNull();
  });

  it('says no broken sentence while a login with no answer connects again', async () => {
    answers.start = () => new Promise(() => {}) as never;
    card({ ...CONNECTED, state: 'unavailable' });
    expect(screen.getByText(/If this stays for an hour, connect again\.$/)).toBeTruthy();
    await press('Connect again');
    expect(await screen.findByText('Connecting')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/null|If this stays/);
  });

  it('does not say Connected before Zernio did', () => {
    const keys = keysWith(CONNECTED);
    expect(cloudZernioText(keys, undefined, true).label).toBe('Checking');
    expect(cloudZernioText(keys, undefined)).toMatchObject({ label: 'Not known', variant: 'neutral' });
  });

  it('moves the focus to the question, and back to its button', async () => {
    card(CONNECTED);
    await press('Disconnect');
    expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Disconnect Zernio?' }));
    await press('Cancel');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Disconnect' }));
  });

  it('has no red and no orange, also in a question and after a failure', async () => {
    answers.disconnect = () => new Response('{}', { status: 500 });
    for (const state of [login(), login({ state: 'reconnect' }), { ...CONNECTED, mayWrite: false }]) {
      card(state);
      expect(document.body.innerHTML).not.toMatch(RED_OR_ORANGE);
      cleanup();
    }
    answers.rulesOn = () => new Response('{}', { status: 502 });
    card(login({ state: 'reconnect' }));
    await press('Disconnect');
    await screen.findByText(/cannot read which rules are on/);
    await press('Disconnect');
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(document.body.innerHTML).not.toMatch(RED_OR_ORANGE);
  });

  it('asks before it disconnects, and says when Zernio did not confirm', async () => {
    answers.disconnect = () => Response.json({ ...keysWith(login()), ended: false });
    const onChange = card(CONNECTED);
    await press('Disconnect');
    expect(screen.getByText('Disconnect Zernio? Chats and checks then stop.')).toBeTruthy();
    expect(calls.filter(({ method }) => method !== 'GET')).toEqual([]);
    await press('Cancel');
    await press('Disconnect');
    await press('Disconnect');
    expect(await screen.findByText(/did not confirm that Madison’s access ended/)).toBeTruthy();
    expect(calls.filter(({ method }) => method !== 'GET')).toEqual([{ method: 'DELETE', url: LOGIN_API, body: undefined }]);
    expect(onChange).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ zernioLogin: login() }));
  });

  it('says how many rules stay on, stops the automatic ones first when the owner asks, and still disconnects', async () => {
    let on = { on: 3, automatic: 2, complete: true };
    answers.rulesOn = () => Response.json(on);
    answers.stop = () => {
      on = { on: 2, automatic: 1, complete: true };
      return Response.json({ stopped: ['Raise winners'], failed: ['Pause losers'], unsure: null });
    };
    card(CONNECTED);
    await press('Disconnect');
    expect(await screen.findByText('3 alerts and rules stay on in Zernio. 2 of them change your ads by themselves.')).toBeTruthy();
    await press('Stop all automatic rules');
    expect(await screen.findByText(/^2 alerts and rules stay on in Zernio\. 1 of them changes your ads by itself\.$/)).toBeTruthy();
    expect(screen.getByText(/^Paused 1 automatic rule\. These rules can still change your ads\./)).toBeTruthy();
    expect(screen.getByText('Pause losers')).toBeTruthy();
    await press('Disconnect');
    await waitFor(() => expect(calls.some(({ method }) => method === 'DELETE')).toBe(true));
  });

  it('offers another try when Madison is not sure that the automatic rules are off', async () => {
    let read = () => Response.json({ on: 1, automatic: 1, complete: true });
    answers.rulesOn = () => read();
    answers.stop = () => {
      read = () => Response.json({ error: { message: 'no' } }, { status: 409 });
      return Response.json({ stopped: [], failed: [], unsure: 'Madison is not sure that all automatic rules are off.' });
    };
    card(CONNECTED);
    await press('Disconnect');
    await screen.findByText(/^1 alert or rule stays on in Zernio/);
    await press('Stop all automatic rules');
    expect(await screen.findByText(/^Madison is not sure that all automatic rules are off\./)).toBeTruthy();
    answers.stop = () => {
      read = () => Response.json({ on: 0, automatic: 0, complete: true });
      return Response.json({ stopped: ['a'], failed: [], unsure: null });
    };
    await press('Try again');
    await waitFor(() => expect(screen.queryByText(/not sure/)).toBeNull());
    expect(names()).toContain('Disconnect');
  });

  it('stops the rules that it can also when Madison cannot read them all, and disconnects only after the answer', async () => {
    answers.rulesOn = () => Response.json({ on: 0, automatic: 0, complete: false });
    let answer = (_: Response) => {};
    answers.stop = () => new Promise<Response>((resolve) => (answer = resolve)) as unknown as Response;
    card(CONNECTED);
    await press('Disconnect');
    expect(await screen.findByText(/^Madison cannot read all rules\. Alerts and rules that are on stay on in Zernio/)).toBeTruthy();
    await press('Stop all automatic rules');
    const button = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Disconnect' });
    await waitFor(() => expect(button().disabled).toBe(true));
    answer(Response.json({ stopped: [], failed: ['Pause losers'], unsure: null }));
    expect(await screen.findByText('Pause losers')).toBeTruthy();
    expect(button().disabled).toBe(false);
  });

  it('waits for a stop that the Rules page started', async () => {
    answers.rulesOn = () => Response.json({ on: 1, automatic: 1, complete: true });
    let answer = (_: Response) => {};
    answers.stop = () => new Promise<Response>((resolve) => (answer = resolve)) as unknown as Response;
    show(
      <>
        <StopAutomatic needed refresh={async () => {}} />
        <ZernioRow
          keys={keysWith(CONNECTED)}
          state={cloudZernioText(keysWith(CONNECTED), undefined)}
          login={CONNECTED}
          onUseKey={null}
          onChange={vi.fn()}
        />
      </>,
    );
    await press('Disconnect');
    await screen.findByText(/^1 alert or rule stays on in Zernio/);
    const button = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Disconnect', hidden: true });
    expect(button().disabled).toBe(false);
    fireEvent.click(screen.getAllByRole('button', { name: 'Stop all automatic rules' })[0]!);
    fireEvent.click(await screen.findByRole('button', { name: 'Stop them all' }));
    await waitFor(() => expect(button().disabled).toBe(true));
    answer(Response.json({ stopped: ['a'], failed: [], unsure: null }));
    await waitFor(() => expect(button().disabled).toBe(false));
  });

  it('says that automations that boost posts stay on', async () => {
    card(CONNECTED);
    await press('Disconnect');
    expect(await screen.findByText('Automatic post boosts in Zernio stay on.')).toBeTruthy();
    cleanup();
    // Beside a login the Zernio key is not in use, and the rules stay in the hands of Madison.
    for (const [connection, says] of [
      [login(), true],
      [CONNECTED, false],
    ] as const) {
      show(<CloudKeyField name="zernio" keys={keysWith(connection, { key: true })} refused={false} onChange={vi.fn()} />);
      await press('Remove');
      expect(screen.queryAllByText('Automatic post boosts in Zernio stay on.')).toHaveLength(says ? 1 : 0);
      cleanup();
    }
  });

  it('does not say any more that the key works, once the key is gone or Zernio refuses it', async () => {
    const stored = keysWith(login(), { key: true });
    answers.keys = { ...stored, checked: true } as CloudKeys;
    const client = new QueryClient();
    const at = (keys: CloudKeys, refused = false) => (
      <QueryClientProvider client={client}>
        <CloudKeyField name="zernio" keys={keys} refused={refused} onChange={vi.fn()} />
      </QueryClientProvider>
    );
    const { rerender } = render(at(keysWith(login())));
    await userEvent.type(document.querySelector('input')!, 'made-up-key');
    await press('Save key');
    await waitFor(() => expect(calls.some(({ method }) => method === 'PUT')).toBe(true));
    rerender(at(stored));
    expect(await screen.findByText('Saved. The key works.')).toBeTruthy();
    rerender(at(stored, true));
    expect(screen.queryByText('Saved. The key works.')).toBeNull();
    rerender(at(keysWith(login())));
    expect(screen.queryByText('Saved. The key works.')).toBeNull();
  });

  it('keeps what is left on the screen when a second try gets no answer', async () => {
    answers.rulesOn = () => Response.json({ on: 1, automatic: 1, complete: true });
    answers.stop = () => Response.json({ stopped: [], failed: ['Night budget'], unsure: null });
    card(CONNECTED);
    await press('Disconnect');
    await press('Stop all automatic rules');
    expect(await screen.findByText('Night budget')).toBeTruthy();
    answers.stop = () => Response.json({ error: 'Zernio did not answer.' }, { status: 502 });
    await press('Try again');
    expect(await screen.findByText(/Zernio did not answer\. These rules can still change your ads:/)).toBeTruthy();
    expect(screen.getByText('Night budget')).toBeTruthy();
  });

  it('says so when the rules cannot be read, and still disconnects', async () => {
    answers.rulesOn = () => Response.json({ error: { message: 'no' } }, { status: 502 });
    card(login({ state: 'reconnect' }));
    await press('Disconnect');
    expect(await screen.findByText(/cannot read which rules are on\. Alerts and rules that are on stay on in Zernio/)).toBeTruthy();
    expect(names()).not.toContain('Stop all automatic rules');
    await press('Disconnect');
    await waitFor(() => expect(calls.some(({ method }) => method === 'DELETE')).toBe(true));
  });

  it('stops the rules also when the count fails, and shows the answer before the new count', async () => {
    answers.rulesOn = () => Response.json({ error: { message: 'no' } }, { status: 503 });
    card(CONNECTED);
    await press('Disconnect');
    await screen.findByText(/cannot read which rules are on\. Alerts and rules that are on stay on in Zernio/);
    let count = (_: Response) => {};
    answers.rulesOn = () => new Promise<Response>((resolve) => (count = resolve)) as unknown as Response;
    answers.stop = () => Response.json({ stopped: ['a'], failed: ['Pause losers'], unsure: null });
    await press('Stop all automatic rules');
    expect(await screen.findByText('Pause losers')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Disconnect' }).disabled).toBe(false);
    count(Response.json({ on: 1, automatic: 1, complete: true }));
    expect(await screen.findByText(/^1 alert or rule stays on in Zernio/)).toBeTruthy();
  });

  it('keeps the button while a second stop runs, also when no rule is on any more', async () => {
    answers.rulesOn = () => Response.json({ on: 1, automatic: 1, complete: true });
    answers.stop = () => Response.json({ stopped: [], failed: [], unsure: 'Madison is not sure.' });
    card(CONNECTED);
    await press('Disconnect');
    await screen.findByText(/^1 alert or rule stays on in Zernio/);
    answers.rulesOn = () => Response.json({ on: 0, automatic: 0, complete: true });
    await press('Stop all automatic rules');
    await screen.findByText(/Madison is not sure/);
    await waitFor(() => expect(screen.queryByText(/^1 alert or rule stays on in Zernio/)).toBeNull());
    answers.stop = () => new Promise<Response>(() => {}) as unknown as Response;
    await press('Try again');
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Disconnect' }).disabled).toBe(true));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /Try again/ }).disabled).toBe(true);
    expect(screen.getByText(/Madison is not sure/)).toBeTruthy();
  });

  it('says that rules go on also while it counts them', async () => {
    answers.rulesOn = () => new Promise<Response>(() => {}) as unknown as Response;
    card(CONNECTED);
    await press('Disconnect');
    expect(await screen.findByText(/^Checking which rules are on… Alerts and rules that are on stay on in Zernio\./)).toBeTruthy();
  });

  it('says it when the API key went with the login', async () => {
    card(CONNECTED, { key: true });
    await press('Disconnect');
    expect(screen.getByText(/works with your API key, if it is of the same Zernio workspace/)).toBeTruthy();
    await press('Disconnect');
    expect(await screen.findByText(/Your API key is removed too/)).toBeTruthy();
  });

  it.each([
    ['is not there any more', [{ userId: 'u-max', role: 'owner' }], true],
    ['is only a member now', [{ userId: 'u-olga', role: 'member' }], true],
    ['is the owner', [{ userId: 'u-olga', role: 'owner' }], false],
  ])('says it when the person who connected it %s: %#', async (_name, members, warns) => {
    people.members = members;
    card(CONNECTED);
    if (warns) expect(await screen.findByText(/checks stop when that person removes Madison at Zernio\. For alerts, “Ads”/)).toBeTruthy();
    else {
      await waitFor(() => expect(calls.some(({ url }) => url === '/api/workspace/members')).toBe(true));
      await new Promise((done) => setTimeout(done, 30));
      expect(screen.queryByText(/removes Madison at Zernio/)).toBeNull();
    }
  });

  it.each([
    ['no connection', login(), {}, 'Not connected'],
    ['an API key', login(), { key: true }, 'API key'],
    ['an ended login', login({ state: 'reconnect' }), {}, 'Chats and checks cannot read your ads.'],
    ['a login that does not work now', login({ state: 'unavailable' }), { key: true }, /tell the owner/],
    ['a login that may only read', { ...CONNECTED, mayWrite: false }, {}, 'View only'],
    ['a login that works', CONNECTED, {}, 'Acme'],
  ])('with %s: a member reads the state, and nothing that only an owner can do', async (_name, state, options, text) => {
    await rowWhen(state.state === 'connected' ? 'connected' : 'no_key', state, { ...options, canChange: false });
    expect(await screen.findByText(text)).toBeTruthy();
    expect(names()).toEqual([]);
    expect(document.body.textContent).not.toMatch(/Zernio’s page|press|Use an API key/);
  });

  it('does not call a key that Madison cannot open a connection', () => {
    const keys = keysWith(login(), { canChange: false });
    keys.keys.zernio = { state: 'unreadable', last4: 'ZRN1' };
    show(<ZernioRow keys={keys} state={cloudZernioText(keys, undefined)} login={login()} onUseKey={null} onChange={vi.fn()} />);
    expect(screen.getByText('Key not readable')).toBeTruthy();
    expect(screen.queryByText('Connected')).toBeNull();
  });
});

describe('what Madison may do to the ads', () => {
  const right = () => within(screen.getByRole('group', { name: 'What Madison can do with your ads' }));
  const sent = () => calls.filter(({ method, url }) => method === 'POST' && url === LOGIN_API).map(({ body }) => body);

  it('goes up with one press, with no question', async () => {
    card({ ...CONNECTED, mayWrite: false });
    expect(right().getByText('View only')).toBeTruthy();
    await press('Allow changes');
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(sent()).toEqual([{ from: 'settings', wish: 'allow' }]);
  });

  it('goes down after a question, which offers to stop the automatic rules before the button that leaves', async () => {
    answers.rulesOn = () => Response.json({ on: 3, automatic: 2, complete: true });
    let answer = (_: Response) => {};
    answers.stop = () => new Promise<Response>((resolve) => (answer = resolve)) as unknown as Response;
    card(CONNECTED);
    expect(right().getByText('View and change')).toBeTruthy();
    await press('Change to view only');
    expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Change to view only?' }));
    expect(right().getByText(/Madison can then only view your ads, and can’t create, change or stop alerts and rules\.$/)).toBeTruthy();
    expect(await right().findByText('3 alerts and rules stay on in Zernio. 2 of them change your ads by themselves.')).toBeTruthy();
    // Madison can stop no rule once it may only read, so the offer comes first.
    expect(
      right()
        .getAllByRole('button')
        .map(({ textContent }) => textContent),
    ).toEqual(['Stop all automatic rules', 'Change to view only', 'Cancel']);
    expect(sent()).toEqual([]);
    const leave = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Change to view only' });
    await press('Stop all automatic rules');
    await waitFor(() => expect(leave().disabled).toBe(true));
    answer(Response.json({ stopped: ['a', 'b'], failed: [], unsure: null }));
    await waitFor(() => expect(leave().disabled).toBe(false));
    await press('Change to view only');
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(sent()).toEqual([{ from: 'settings', wish: 'read-only' }]);
  });

  it('changes nothing on Cancel, and the focus goes back', async () => {
    card(CONNECTED);
    await press('Change to view only');
    await press('Cancel');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Change to view only' }));
    expect(sent()).toEqual([]);
  });

  it('asks an owner who chose “View only” for nothing, and the way up stays', () => {
    card({ ...CONNECTED, mayWrite: false, readOnlyChosen: true });
    expect(right().getByText('View only')).toBeTruthy();
    expect(screen.queryByText(/can’t create alerts/)).toBeNull();
    expect(names()).toContain('Allow changes');
  });

  it('names the right on an ended login only while nobody chose “View only”', async () => {
    await rowWhen('no_key', login({ state: 'reconnect' }));
    expect(await screen.findByText(/need “Read and write” in Zernio/)).toBeTruthy();
    cleanup();
    await rowWhen('no_key', login({ state: 'reconnect', readOnlyChosen: true }));
    expect(await screen.findByText(/cannot read your ads/)).toBeTruthy();
    expect(screen.queryByText(/Read and write/)).toBeNull();
    await press('Connect again');
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(sent()).toEqual([{ from: 'settings', wish: 'connect' }]);
  });

  it('shows a member the right, with no button and no request', () => {
    for (const mayWrite of [true, false]) {
      card({ ...CONNECTED, mayWrite }, { canChange: false });
      expect(right().getByText(mayWrite ? 'View and change' : 'View only')).toBeTruthy();
      expect(names()).toEqual([]);
      expect(screen.queryByText(/“Read and write”/)).toBeNull();
      cleanup();
    }
  });
});

describe('the set-up of a workspace that is not connected', () => {
  const inSetup = () => show(<ZernioLoginField keys={keysWith(login())} login={login()} refused={false} onChange={vi.fn()} />);
  const why =
    'For alerts, “Ads” and “Accounts and profiles” need “Read and write” in Zernio. Madison changes your ads only when you approve it, or by a rule that you set to automatic.';

  it('says what to choose at Zernio and has one button, also after a login that did not connect it', () => {
    inSetup();
    expect(screen.getByText(why)).toBeTruthy();
    // "Save key" is behind "Use an API key instead", which is closed.
    expect(names()).toEqual(['Connect Zernio', 'Save key']);
    expect(document.querySelector('details')!.open).toBe(false);
    cleanup();
    nav.search = 'zernio=denied';
    inSetup();
    expect(screen.getByText(why)).toBeTruthy();
    expect(names()).toEqual(['Connect Zernio', 'Save key']);
  });
});

it('the button beside the Zernio workspace opens Zernio’s page to pick another one, and comes back to the set-up', async () => {
  show(<ZernioWorkspaceRow login={CONNECTED} mayPick isEmpty={false} busy />);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Change the Zernio workspace' }).disabled).toBe(true);
  cleanup();
  show(<ZernioWorkspaceRow login={CONNECTED} mayPick isEmpty={false} busy={false} />);
  expect(screen.getByText('Acme')).toBeTruthy();
  await press('Change the Zernio workspace');
  await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
  expect(calls).toContainEqual(expect.objectContaining({ method: 'POST', url: LOGIN_API, body: { from: 'setup', wish: 'connect' } }));
  // Back at Zernio: ready to press again.
  window.dispatchEvent(new Event('pageshow'));
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Change the Zernio workspace' }).disabled).toBe(false));
});

it('a login that may only read has the way to allow changes, also once an ad account is chosen', async () => {
  const names = () => screen.queryAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent);
  const row = (mayWrite: boolean, mayPick: boolean) => {
    cleanup();
    show(<ZernioWorkspaceRow login={{ ...CONNECTED, mayWrite }} mayPick={mayPick} isEmpty={false} busy={false} />);
    return names();
  };
  const right =
    'Madison can see your ads, but can’t create alerts or change anything. To allow changes, choose “Read and write” for “Ads” and “Accounts and profiles” in Zernio. Madison changes your ads only when you approve it, or by a rule that you set to automatic.';
  const isMain = (name: string) => screen.getByRole('button', { name }).className.includes('bg-primary');
  expect(row(true, true)).toEqual(['Change the Zernio workspace']);
  expect(screen.queryByText(right)).toBeNull();
  expect(row(true, false)).toEqual([]);
  expect(row(false, true)).toEqual(['Change the Zernio workspace', 'Allow changes']);
  expect(screen.getByText(right).className).not.toContain('muted');
  // Nothing is chosen: this is the main button. Then the step has one of its own.
  expect([isMain('Allow changes'), isMain('Change the Zernio workspace')]).toEqual([true, false]);
  expect(row(false, false)).toEqual(['Allow changes']);
  expect(isMain('Allow changes')).toBe(false);
  await press('Allow changes');
  await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
  expect(calls).toContainEqual(expect.objectContaining({ method: 'POST', url: LOGIN_API, body: { from: 'setup', wish: 'allow' } }));
});

it('a Zernio workspace with no ad account says so, with both ways on', () => {
  show(<ZernioWorkspaceRow login={CONNECTED} mayPick isEmpty busy={false} />);
  expect(screen.getByText('Acme has no ad account in Zernio yet. Connect one below, or change the workspace.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Change the Zernio workspace' })).toBeTruthy();
});

it('in the set-up, a refused login that may only read does not say that Madison can see the ads', () => {
  const readOnly = { ...CONNECTED, mayWrite: false };
  show(<ZernioLoginField keys={keysWith(readOnly)} login={readOnly} refused onChange={vi.fn()} />);
  expect(document.body.textContent).toContain('Zernio does not accept this connection now, so Madison cannot read your ads.');
  expect(document.body.textContent).not.toContain('Madison can see your ads');
  expect(screen.getByRole('button', { name: 'Connect again' })).toBeTruthy();
});

describe('what came of a connect', () => {
  it.each(ZERNIO_CONNECT_RESULTS)('%s has a sentence, which closes for good', async (result) => {
    nav.search = `zernio=${result}&tab=x`;
    show(<ZernioConnectNotice />);
    expect(document.body.textContent!.length).toBeGreaterThan(20);
    await press('Close');
    expect(nav.replace).toHaveBeenCalledExactlyOnceWith('/settings?tab=x', { scroll: false });
  });

  it('offers both ways on when Madison did not take a login that may change ads', async () => {
    nav.search = 'zernio=kept-read-only';
    show(<ZernioConnectNotice from="rules" />);
    expect(document.body.textContent).toContain('Madison can still only view your ads, because the owner chose “View only” in Settings.');
    // The login of before works: there is nothing to connect.
    expect(names()).toEqual(['Allow changes', 'Close']);
    cleanup();
    show(<ZernioConnectNotice from="rules" ended />);
    expect(document.body.textContent).toContain('Connect again to keep “View only”, or allow changes.');
    expect(names()).toEqual(['Connect again', 'Allow changes', 'Close']);
    await press('Connect again');
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(calls.find(({ method }) => method === 'POST')?.body).toEqual({ from: 'rules', wish: 'connect' });
  });

  it('has no sentence in the set-up for a connect that worked: the workspace stands there', () => {
    nav.search = 'zernio=stored';
    show(<ZernioConnectNotice inSetup />);
    expect(document.body.textContent).toBe('');
    cleanup();
    nav.search = 'zernio=denied';
    show(<ZernioConnectNotice inSetup />);
    expect(document.body.textContent).toContain('You did not finish at Zernio.');
  });

  it('says nothing for a word of a stranger', () => {
    nav.search = 'zernio=__proto__';
    show(<ZernioConnectNotice />);
    expect(document.body.textContent).toBe('');
  });

  it.each([
    ['stored', /^$/],
    ['renewed', /^$/],
    // The row of the Zernio workspace or the text of the step says it, all the time.
    ['still-read-only', /^$/],
    ['now-may-write', /^$/],
    ['now-read-only', /^$/],
    ['not-saved', /This is on our side/],
    ['failed', /^Zernio did not answer/],
    // Settings, where Disconnect is, is closed until the set-up is finished.
    ['kept-may-write', /^Nothing changed: Madison can still view and change your ads\.Close$/],
  ])('in the set-up only what did not work has a sentence: %s', (result, text) => {
    nav.search = `zernio=${result}`;
    show(<ZernioConnectNotice inSetup />);
    expect(document.body.textContent).toMatch(text);
  });
});

describe('the notice over the app', () => {
  it('sends the owner to the connection', async () => {
    answers.keys = keysWith(login());
    show(<CloudKeysNotice />);
    expect(await screen.findByText('Madison needs Zernio to read your ads.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Connect Zernio' }).getAttribute('href')).toBe('/settings#zernio-login');
  });

  it.each([
    ['a login', keysWith(CONNECTED)],
    ['a stored key', keysWith(login(), { key: true })],
    ['an ended login, which has the bar over every page', keysWith(login({ state: 'reconnect' }))],
  ])('is not there with %s', async (_name, keys) => {
    answers.keys = keys;
    show(<CloudKeysNotice />);
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    await new Promise((done) => setTimeout(done, 20));
    expect(document.body.textContent).toBe('');
  });

  it('tells a member who connects it', async () => {
    answers.keys = keysWith(login(), { canChange: false });
    show(<CloudKeysNotice />);
    expect(await screen.findByText(/Ask the owner of the workspace to connect it\./)).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });
});

describe('the check mark of the set-up', () => {
  const marks = () => screen.queryAllByRole('img', { name: 'Saved' }).length;

  it('is not beside a key or a login that Zernio refuses', () => {
    const works = CONNECTED;
    show(<ZernioLoginField keys={keysWith(works)} login={works} refused={false} onChange={vi.fn()} />);
    expect(marks()).toBe(1);
    cleanup();
    show(<ZernioLoginField keys={keysWith(works)} login={works} refused onChange={vi.fn()} />);
    expect(marks()).toBe(0);
    cleanup();
    show(<CloudKeyField name="zernio" keys={keysWith(login(), { key: true })} refused={false} onChange={vi.fn()} />);
    expect(marks()).toBe(1);
    cleanup();
    show(<CloudKeyField name="zernio" keys={keysWith(login(), { key: true })} refused onChange={vi.fn()} />);
    expect(marks()).toBe(0);
  });
});
