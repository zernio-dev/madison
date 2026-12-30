// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SetupAnswer } from '@madison/core/madison';
import { NO_SCOPE, type RuleAccount, type RuleDraft, type RuleFromWords as Answer } from '@madison/core/madison/user-rules/contract';
import { RuleDialog } from './RuleDialog';
import { type ModelNeed, modelNeedOf } from './RuleWords';

// The form is long, and a test that fills it in takes seconds on a busy machine.
vi.setConfig({ testTimeout: 15_000 });

const LEVEL = {
  level: 'campaign',
  metrics: ['spend'],
  windows: ['yesterday', 'last_3d'],
  changes: ['ads.pause' as const],
  filterFields: ['name' as const],
  compareTo: ['usual' as const],
  operators: ['>' as const, '<' as const],
  customWindows: false,
  compareWindows: false,
};
const OPTIONS = { every: ['1h', '6h'], filterOps: ['contains' as const], levels: [LEVEL] };
const ACCOUNTS: RuleAccount[] = [
  { customerId: 'g1', platform: 'google', options: OPTIONS },
  { customerId: 'act_1', platform: 'meta', options: OPTIONS },
];
const CHANGE = { step: { type: 'ads.pause' as const }, approval: 'ask' as const, cooldown: '2d', maxChangesPerDay: 2 };
const draft = (over: Partial<RuleDraft> = {}): RuleDraft => ({
  customerId: 'g1',
  name: 'Spend twice the usual',
  level: 'campaign',
  every: '6h',
  times: [],
  scope: NO_SCOPE,
  quietHours: null,
  filters: [],
  match: 'all',
  conditions: [{ metric: 'spend', window: 'yesterday', op: '>', value: 2, compareTo: 'usual' }],
  confirmChecks: 1,
  change: null,
  ...over,
});
// Radix's select reads these, which jsdom does not have.
Object.assign(Element.prototype, { hasPointerCapture: () => false, scrollIntoView: () => undefined });
const WHY = 'Your campaigns spend about 40 USD a day.';
const WORDS = 'tell me when a campaign spends twice its usual in a day';

let holdDraft: Promise<void> | null;
let holdSave: Promise<void> | null;
let answer: Answer | { status: number; error: string };
let agrees: boolean;
const question = vi.fn(() => agrees);
const asked: Array<Record<string, unknown>> = [];
const saved: Array<Record<string, unknown>> = [];
beforeEach(() => {
  answer = { draft: draft(), why: WHY, problem: null };
  asked.length = 0;
  saved.length = 0;
  holdDraft = null;
  holdSave = null;
  agrees = true;
  question.mockClear();
  vi.stubGlobal('confirm', question);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/rules/draft') {
        asked.push(JSON.parse(String(init?.body)));
        await holdDraft;
        return 'status' in answer ? Response.json({ error: answer.error }, { status: answer.status }) : Response.json(answer);
      }
      if (url === '/api/rules' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { draft: RuleDraft; active: boolean };
        saved.push(body);
        await holdSave;
        return Response.json({ rule: { id: 'r1', name: body.draft.name, active: body.active, draft: body.draft } }, { status: 201 });
      }
      // The panel of the model reads the set-up: here only its title counts.
      if (url.startsWith('/api/setup')) return Response.json({ error: 'down' }, { status: 503 });
      return Response.json({ objects: [], cut: false });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const closed = vi.fn();
let loseLogin: (missing: ModelNeed | null) => void;
const show = ({
  needs = null,
  canChangeAds = true,
  accounts = ACCOUNTS,
}: { needs?: ModelNeed | null; canChangeAds?: boolean; accounts?: RuleAccount[] } = {}) => {
  closed.mockClear();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const dialog = (missing: ModelNeed | null) => (
    <QueryClientProvider client={client}>
      <RuleDialog
        rule={null}
        describe={{ needs: missing }}
        builder
        canChangeAds={canChangeAds}
        accounts={accounts}
        refresh={async () => undefined}
        onClose={closed}
      />
    </QueryClientProvider>
  );
  const { rerender } = render(dialog(needs));
  /** The set-up is read again while the panel is open, and the login of the model is gone. */
  loseLogin = (missing) => rerender(dialog(missing));
  return within(screen.getByRole('dialog', { name: 'New rule' }));
};
const wordsOf = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: /^The rule, in your words/ });
const nameOf = () => screen.getByRole<HTMLInputElement>('textbox', { name: /^Name/ });
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const choose = (name: 'Describe it' | 'Set it up manually') => userEvent.click(screen.getByRole('radio', { name }));
const write = async (words = WORDS) => {
  await userEvent.type(wordsOf(), words);
  await userEvent.click(button('Write the rule'));
};

describe('a new rule, described or set up manually', () => {
  it('opens at the words, with the focus in them, and has no save there', () => {
    const panel = show();
    expect(panel.getAllByRole('radio').map(({ textContent }) => textContent)).toEqual(['Describe it', 'Set it up manually']);
    expect(panel.getByRole('radio', { name: 'Describe it' }).getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(wordsOf());
    expect(button('Write the rule').disabled).toBe(true);
    expect(wordsOf().maxLength).toBe(500);
    expect(panel.queryByRole('button', { name: 'Create rule' })).toBeNull();
    // In the foot, next to Cancel, as "Create rule" of the other way.
    expect(button('Write the rule').previousElementSibling).toBe(button('Cancel'));
    expect(panel.queryByRole('textbox', { name: /^Name/ })).toBeNull();
  });

  it('counts the characters only near the limit', () => {
    show();
    fireEvent.change(wordsOf(), { target: { value: 'a'.repeat(449) } });
    expect(screen.queryByText(/\/500$/)).toBeNull();
    fireEvent.change(wordsOf(), { target: { value: 'a'.repeat(450) } });
    expect(screen.getByText('450/500')).toBeTruthy();
  });

  it('fills in the form with the rule that Madison wrote, and saves it only on Create rule, turned on', async () => {
    show();
    await write(`  ${WORDS} `);
    expect(await screen.findByText(WHY)).toBeTruthy();
    expect(asked).toEqual([{ customerId: 'g1', text: WORDS }]);
    expect(screen.getByRole('radio', { name: 'Set it up manually' }).getAttribute('aria-checked')).toBe('true');
    expect(nameOf().value).toBe('Spend twice the usual');
    expect(document.activeElement).toBe(nameOf());
    expect(screen.getByRole('combobox', { name: 'Check' }).textContent).toBe('Every 6 hours');
    expect(saved).toEqual([]);
    await userEvent.click(button('Create rule'));
    await waitFor(() => expect(saved).toEqual([{ requestId: expect.any(String), active: true, draft: draft() }]));
    await waitFor(() => expect(closed).toHaveBeenCalled());
  });

  it('writes on the ad account that the person picks, and the form keeps it', async () => {
    answer = { draft: draft({ customerId: 'act_1' }), why: WHY, problem: null };
    show();
    await userEvent.click(screen.getByRole('combobox', { name: 'Ad account' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Meta Ads' }));
    await write();
    await screen.findByText(WHY);
    expect(asked).toEqual([{ customerId: 'act_1', text: WORDS }]);
    expect(screen.getByRole('combobox', { name: 'Ad account' }).textContent).toBe('Meta Ads');
  });

  it('has no ad account to pick with only one', () => {
    show({ accounts: [ACCOUNTS[0]!] });
    expect(screen.queryByRole('combobox', { name: 'Ad account' })).toBeNull();
  });

  it('loses nothing that was typed when the choice changes', async () => {
    show();
    await userEvent.type(wordsOf(), WORDS);
    await choose('Set it up manually');
    // The choice keeps the focus: the arrow keys go on from it.
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'Set it up manually' }));
    // The empty form shows no error before a save.
    expect(screen.queryByText(/required/i)).toBeNull();
    await userEvent.type(nameOf(), 'My rule');
    await choose('Describe it');
    expect(wordsOf().value).toBe(WORDS);
    await choose('Set it up manually');
    expect(nameOf().value).toBe('My rule');
  });

  it('asks before it writes over a form that the person changed, and not over its own rule', async () => {
    show();
    await write();
    await screen.findByText(WHY);
    await choose('Describe it');
    expect(wordsOf().value).toBe(WORDS);
    await userEvent.click(button('Write the rule'));
    await waitFor(() => expect(asked).toHaveLength(2));
    await waitFor(() => expect(nameOf().value).toBe('Spend twice the usual'));
    expect(question).not.toHaveBeenCalled();

    await userEvent.type(nameOf(), ' and more');
    await choose('Describe it');
    agrees = false;
    await userEvent.click(button('Write the rule'));
    expect(question).toHaveBeenCalledTimes(1);
    expect(asked).toHaveLength(2);
    agrees = true;
    await userEvent.click(button('Write the rule'));
    await waitFor(() => expect(nameOf().value).toBe('Spend twice the usual'));
    expect(asked).toHaveLength(3);
  });

  it('goes on writing when the person looks at the form and comes back, and asks before the rule replaces what they changed there', async () => {
    let release = () => {};
    holdDraft = new Promise((resolve) => (release = resolve));
    show();
    await write();
    // A click on the way that is open changes nothing.
    await choose('Describe it');
    await choose('Set it up manually');
    await userEvent.type(nameOf(), 'By hand');
    await choose('Describe it');
    expect(button('Writing the rule…')).toBeTruthy();
    expect(question).not.toHaveBeenCalled();
    agrees = false;
    release();
    await waitFor(() => expect(question).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(button('Write the rule').disabled).toBe(false));
    await choose('Set it up manually');
    expect(nameOf().value).toBe('By hand');
    expect(asked).toHaveLength(1);
  });

  it('fills in the form without a question when the person only looked at it', async () => {
    let release = () => {};
    holdDraft = new Promise((resolve) => (release = resolve));
    show();
    await write();
    await choose('Set it up manually');
    await choose('Describe it');
    release();
    expect(await screen.findByText(WHY)).toBeTruthy();
    expect(nameOf().value).toBe('Spend twice the usual');
    expect(question).not.toHaveBeenCalled();
  });

  it('asks once when the person agreed to replace the form before the run', async () => {
    show();
    await choose('Set it up manually');
    await userEvent.type(nameOf(), 'By hand');
    await choose('Describe it');
    await write();
    expect(await screen.findByText(WHY)).toBeTruthy();
    expect(question).toHaveBeenCalledTimes(1);
  });

  it('holds the words and the ad account while Madison writes, and drops the answer when the person goes on by hand', async () => {
    let release = () => {};
    holdDraft = new Promise((resolve) => (release = resolve));
    show();
    await write();
    expect(wordsOf().disabled).toBe(true);
    expect(screen.getByRole('combobox', { name: 'Ad account' }).hasAttribute('disabled')).toBe(true);
    await choose('Set it up manually');
    await userEvent.type(nameOf(), 'By hand');
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(nameOf().value).toBe('By hand');
    expect(screen.queryByText(WHY)).toBeNull();
    await choose('Describe it');
    expect(wordsOf().value).toBe(WORDS);
    expect(wordsOf().disabled).toBe(false);
    // The run ended, so the next one starts.
    await userEvent.click(button('Write the rule'));
    expect(await screen.findByText(WHY)).toBeTruthy();
    expect(asked).toHaveLength(2);
  });

  it('keeps the words and says in one line why they make no rule', async () => {
    for (const [next, line] of [
      [{ draft: null, why: null, problem: 'Madison cannot watch reach on Google Ads.' }, 'Madison cannot watch reach on Google Ads.'],
      [
        { status: 504, error: 'Madison took too long to write this rule. Try again.' },
        'Madison took too long to write this rule. Try again.',
      ],
    ] as const) {
      answer = next;
      show();
      await write();
      expect((await screen.findByRole('alert')).textContent).toBe(line);
      expect(wordsOf().value).toBe(WORDS);
      // The next try starts without the line.
      answer = { draft: draft(), why: WHY, problem: null };
      await userEvent.click(button('Write the rule'));
      expect(await screen.findByText(WHY)).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
      cleanup();
    }
  });

  it('a rule that changes ads asks before each change, has no "turn on", and is saved paused', async () => {
    answer = { draft: draft({ change: CHANGE }), why: WHY, problem: null };
    show();
    await write('pause a campaign that spends twice its usual');
    await screen.findByText(WHY);
    expect(screen.getByRole('combobox', { name: 'Before each change' }).textContent).toBe('Ask me before each change');
    expect(screen.queryByRole('switch', { name: /Turn on after saving/ })).toBeNull();
    await userEvent.click(button('Create rule'));
    await waitFor(() => expect(saved).toEqual([{ requestId: expect.any(String), active: false, draft: draft({ change: CHANGE }) }]));
  });

  it('a member gets no rule that changes ads from words: they read who can make it, and keep the words', async () => {
    answer = { draft: draft({ change: CHANGE }), why: WHY, problem: null };
    show({ canChangeAds: false });
    await write('pause a campaign that spends twice its usual');
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Only the owner of the workspace can make a rule that changes ads. Ask for a rule that only sends an alert.',
    );
    expect(wordsOf().value).toBe('pause a campaign that spends twice its usual');
    await choose('Set it up manually');
    expect(nameOf().value).toBe('');
  });

  it('asks before typed words are lost, with Escape too', async () => {
    show();
    await userEvent.type(wordsOf(), WORDS);
    agrees = false;
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(question).toHaveBeenCalledTimes(1));
    expect(closed).not.toHaveBeenCalled();
    agrees = true;
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(closed).toHaveBeenCalled());
    cleanup();

    show();
    question.mockClear();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(closed).toHaveBeenCalled());
    expect(question).not.toHaveBeenCalled();
  });

  it('with no model login it says what is missing, and takes it in the same panel; the form works', async () => {
    show({ needs: { text: 'Madison needs your Anthropic API key to write a rule.', action: { label: 'Add the key' } } });
    expect(screen.getByText('Madison needs your Anthropic API key to write a rule.')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Write the rule' })).toBeNull();
    expect(button('Add the key').previousElementSibling).toBe(button('Cancel'));
    await choose('Set it up manually');
    await userEvent.type(nameOf(), 'By hand');
    await choose('Describe it');
    await userEvent.click(button('Add the key'));
    expect(await screen.findByText('Choose your model')).toBeTruthy();
    // Back in the rule, with what was typed: nothing was asked, and nothing is lost.
    await userEvent.keyboard('{Escape}');
    await choose('Set it up manually');
    expect(nameOf().value).toBe('By hand');
    expect(question).not.toHaveBeenCalled();
    expect(closed).not.toHaveBeenCalled();
  });
});

describe('what the person typed', () => {
  it('is still there after the login of the model ended and they gave a new one', async () => {
    show();
    await userEvent.type(wordsOf(), WORDS);
    loseLogin({ text: 'Log in to Claude to describe a rule.', action: { label: 'Log in to Claude' } });
    await userEvent.click(button('Log in to Claude'));
    expect(await screen.findByText('Choose your model')).toBeTruthy();
    loseLogin(null);
    expect(wordsOf().value).toBe(WORDS);
    expect(question).not.toHaveBeenCalled();
  });

  it('stays on screen while a save runs', async () => {
    let release = () => {};
    holdSave = new Promise((resolve) => (release = resolve));
    show();
    await write();
    await screen.findByText(WHY);
    await userEvent.click(button('Create rule'));
    await waitFor(() => expect(saved).toHaveLength(1));
    await choose('Describe it');
    expect(nameOf()).toBeTruthy();
    release();
    await waitFor(() => expect(closed).toHaveBeenCalled());
  });
});

describe('what Madison misses to write a rule', () => {
  const setup = (over: Partial<SetupAnswer>) => ({ claude: { state: 'needed' }, ...over }) as SetupAnswer;

  it('is nothing with a login, and nothing when the login is not known', () => {
    expect(modelNeedOf({ setup: undefined, owner: true })).toBeNull();
    expect(modelNeedOf({ setup: setup({ claude: null, agentDown: true }), owner: true })).toBeNull();
    expect(modelNeedOf({ setup: setup({ claude: { state: 'ok' } as SetupAnswer['claude'] }), owner: true })).toBeNull();
  });

  it('is the login of the runtime on an own install', () => {
    const model = (runtime: 'codex' | 'gemini') => ({ runtime, needed: true, signedIn: false }) as SetupAnswer['model'];
    const label = (over: Partial<SetupAnswer>) => modelNeedOf({ setup: setup(over), owner: true })?.action;
    expect(label({})).toEqual({ label: 'Log in to Claude' });
    expect(label({ model: model('codex') })).toEqual({ label: 'Log in to OpenAI' });
    expect(label({ model: model('gemini') })).toEqual({ label: 'Add a Gemini key' });
  });

  it('is a key in the cloud: the owner gets its field, a member reads who has it', () => {
    expect(modelNeedOf({ setup: setup({ cloud: true }), owner: true })).toEqual({
      text: 'Madison needs your Anthropic API key to write a rule.',
      action: { label: 'Add the key' },
    });
    expect(modelNeedOf({ setup: setup({ cloud: true }), owner: false })).toEqual({
      text: 'Madison needs the Anthropic API key of the owner of the workspace to write a rule.',
      action: null,
    });
  });
});
