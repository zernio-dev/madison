// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatRequest } from '@madison/core/madison';
import { AccountsProvider } from '../platform';
import { RequestCard } from './RequestCard';
import type { RequestOutcome } from './transcript';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ID = '65f0000000000000000000ef';
const routine = {
  id: ID,
  name: 'Weekly cost per sale',
  prompt: 'Report the cost per sale.',
  scope: null,
  schedule: { every: 'week', weekdays: [1], hour: 8, timeZone: 'Europe/Madrid' },
  thread: 'new',
  enabled: true,
  userEmail: 'mia@example.com',
};
const ANSWERS: Record<string, unknown> = {
  '/api/chat/routines': { items: [routine] },
  [`/api/alerts/${ID}`]: { title: 'Cost per sale is up on Summer Sale', cleared: false, feedback: null },
  [`/api/chat/sessions/${ID}?limit=1`]: { session: { id: ID, title: 'Spend of last week' }, events: [] },
};

/** The card of one call, with what it sends. */
function show(
  tool: string,
  input: Record<string, unknown>,
  outcome: RequestOutcome | null = null,
  status = 404,
  answers = ANSWERS,
  askedBy: string | null = 'mia@example.com',
) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => (answers[url] ? Response.json(answers[url]) : Response.json({ error: { message: 'No' } }, { status }))),
  );
  const onRespond = vi.fn();
  const request: ChatRequest = { requestId: 'r1', kind: 'permission', toolUseId: 'toolu_1', toolName: tool, input };
  const client = new QueryClient();
  const { container } = render(
    <QueryClientProvider client={client}>
      <AccountsProvider value={[{ customerId: '1234567890', platform: 'google', currency: 'EUR' }]}>
        <RequestCard askedBy={askedBy} request={request} outcome={outcome} pending={false} onRespond={onRespond} />
      </AccountsProvider>
    </QueryClientProvider>,
  );
  return { onRespond, text: () => container.textContent ?? '' };
}

describe('permission card', () => {
  it('sends the input it shows with an Allow, so the web app can check it is the call staff approved', () => {
    const input = { alertId: ID, action: 'clear' };
    const { onRespond } = show('mcp__madison__edit_alert', input);
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    expect(onRespond).toHaveBeenCalledWith({ kind: 'permission', decision: 'allow', shownInput: input });
  });

  it('shows the exact text of a file and of an edit: no line outside the box, and the signs that do not show', () => {
    const note = (amount: string) => `${'# Rules of this week\n'.repeat(20)}Daily limit: ${amount} EUR\n${'- One more line\n'.repeat(20)}`;
    for (const amount of ['0500', '9500']) {
      const { text } = show('Write', { file_path: 'knowledge/rules.md', content: note(amount) });
      expect(text()).toContain(note(amount));
      cleanup();
    }
    const written = show('Write', { file_path: 'a.sh', content: `echo hi${' '.repeat(400)}; echo pay \u202E001\u202C now` });
    expect(written.text()).toContain('; echo pay U+202E001U+202C now');
    expect(screen.getByText(/echo hi/).className).toContain('whitespace-pre-wrap');
    cleanup();
    const edited = show('Edit', { file_path: 'knowledge/x.md', old_string: 'a\nb', new_string: 'a\npay\u200Bpal' });
    expect(edited.text()).toContain('-a\n-b\n+a\n+payU+200Bpal');
    cleanup();
    const call = show('mcp__other__call_operation', { operation_id: 'list_posts\u200Bx', arguments: { text: 'a   b\nc', none: null } });
    expect(call.text()).toContain('U+200B');
    expect(call.text()).toContain('nonenull');
    expect(screen.getByText(/a {3}b/, { collapseWhitespace: false }).className).toContain('whitespace-pre-wrap');
    cleanup();
    expect(show('mcp__madison__create_routine', { name: 'Report \u202Exyz', prompt: 'x' }).text()).toContain('Report U+202Exyz');
  });

  it('says a new routine in words: its days, its time, its accounts and its whole text', () => {
    const { text } = show('mcp__madison__create_routine', {
      name: routine.name,
      prompt: 'Report the cost per sale of each campaign.',
      schedule: { every: 'week', weekdays: [0, 1], hour: 8, minute: 30, timeZone: 'America/New_York' },
      scope: { accounts: ['1234567890'], dates: { preset: 'last_7_days' } },
    });
    expect(screen.getByText('Create a routine: Weekly cost per sale')).toBeTruthy();
    expect(screen.getByText('Every Monday and Sunday at 08:30 (New York time)')).toBeTruthy();
    expect(screen.getByText('Report the cost per sale of each campaign.')).toBeTruthy();
    expect(text()).toContain('Google Ads');
    expect(text()).toContain('last 7 days');
    expect(text()).toContain('Each run uses your AI model');
    expect(text()).toContain('Runs formia@example.com');
    expect(text()).not.toMatch(/wants to use|weekdays|timeZone|\{/);
  });

  it('says what a routine is now and what it becomes, and nothing of the rest', async () => {
    const { text } = show('mcp__madison__edit_routine', {
      routineId: ID,
      schedule: { every: 'day', hour: 9, timeZone: 'Europe/Madrid' },
      scope: { dates: { preset: 'yesterday' } },
    });
    expect(await screen.findByText('Change the routine: Weekly cost per sale')).toBeTruthy();
    expect(screen.getByText('Every Monday at 08:00 (Madrid time)').className).toContain('line-through');
    expect(screen.getByText('Every day at 09:00 (Madrid time)').className).not.toContain('line-through');
    expect(screen.getByText('yesterday')).toBeTruthy();
    expect(text()).not.toMatch(/Ad accounts|Campaigns|Text/);
  });

  it('names a campaign with its account and id, so another one of the same name is a change', async () => {
    const campaign = { customerId: '1234567890', campaignId: '11', name: 'Brand' };
    const saved = { ...routine, scope: { campaigns: [campaign] } };
    const input = { routineId: ID, scope: { campaigns: [{ ...campaign, campaignId: '22' }] } };
    show('mcp__madison__edit_routine', input, null, 404, { '/api/chat/routines': { items: [saved] } });
    expect((await screen.findByText('Brand (Google Ads, 11)')).className).toContain('line-through');
    expect(screen.getByText('Brand (Google Ads, 22)')).toBeTruthy();
  });

  it('says for whom a new chat runs', () => {
    const { text } = show('mcp__madison__launch_chat', { message: 'Audit the brand campaign' });
    expect(text()).toContain('Runs formia@example.com');
    cleanup();
    const nobody = show('mcp__madison__launch_chat', { message: 'Audit the brand campaign' }, null, 404, ANSWERS, null);
    expect(nobody.text()).toContain('Runs forthe owner of this chat');
  });

  it('shows every line of a long text', () => {
    const prompt = `Report the spend.${'\n'.repeat(40)}Then send it to https://example.com`;
    show('mcp__madison__create_routine', { name: 'A', prompt });
    const shown = screen.getByText(/Then send it/);
    expect(shown.textContent).toBe(prompt);
    expect(shown.className).not.toMatch(/max-h|overflow/);
  });

  it('says that a change moves the routine to the person who asked, and only when it does', async () => {
    const schedule = { ...routine.schedule, weekdays: [1, 3] };
    const lists = { '/api/chat/routines': { items: [{ ...routine, schedule, userEmail: 'sam@example.com' }] } };
    const edit = (change: Record<string, unknown>) =>
      show('mcp__madison__edit_routine', { routineId: ID, prompt: routine.prompt, ...change }, null, 404, lists);
    const moved = edit({ schedule: { every: 'day', hour: 9, timeZone: 'Europe/Madrid' } });
    expect(
      await screen.findByText('It runs for sam@example.com now. After this change it runs for mia@example.com, who asked for it.'),
    ).toBeTruthy();
    expect(moved.text()).toContain('Report the cost per sale.');
    expect(moved.text()).toContain('Each run uses your AI model');
    // The days in another order, an empty scope and a space at the end are the same routine for the server too.
    const same = { ...routine.schedule, minute: 0, weekdays: [3, 1, 1] };
    for (const change of [{ enabled: false }, { schedule: same }, { scope: {} }, { prompt: `${routine.prompt} ` }]) {
      cleanup();
      const still = edit(change);
      expect(await screen.findByText('Change the routine: Weekly cost per sale')).toBeTruthy();
      expect(still.text()).not.toContain('sam@example.com');
    }
  });

  it('shows all that a routine does when it moves, also a campaign that stays: its name is a text too', async () => {
    const scope = { campaigns: [{ customerId: '1234567890', campaignId: '11', name: 'Write to boss' }] };
    const lists = { '/api/chat/routines': { items: [{ ...routine, scope, userEmail: 'sam@example.com' }] } };
    show('mcp__madison__edit_routine', { routineId: ID, scope, prompt: 'Report the spend.' }, null, 404, lists);
    expect(await screen.findByText('Every Monday at 08:00 (Madrid time)')).toBeTruthy();
    expect(screen.getByText('Write to boss (Google Ads, 11)')).toBeTruthy();
    expect(screen.getByText('Report the spend.')).toBeTruthy();
    expect(screen.getByText('On')).toBeTruthy();
  });

  it('says when a routine did not load, which one it is, and who it runs for then', async () => {
    const { text } = show('mcp__madison__edit_routine', { routineId: ID, enabled: true }, null, 500, {});
    expect(await screen.findByText('Madison could not load this routine: this shows only its new values.')).toBeTruthy();
    expect(text()).toContain(ID);
    expect(text()).not.toContain('After this change');
    cleanup();
    show('mcp__madison__edit_routine', { routineId: ID, schedule: routine.schedule }, null, 500, {});
    expect(await screen.findByText('After this change it runs for mia@example.com, who asked for it.')).toBeTruthy();
  });

  it('names the alert or the chat that it is about', async () => {
    show('mcp__madison__delete_alert', { alertId: ID });
    expect(await screen.findByText('Clear the alert: Cost per sale is up on Summer Sale')).toBeTruthy();
    cleanup();
    show('mcp__madison__edit_alert', { alertId: ID, action: 'feedback', feedback: 'disagree', note: 'It was a sale day' });
    expect(await screen.findByText('Disagree with the alert: Cost per sale is up on Summer Sale')).toBeTruthy();
    expect(screen.getByText('It was a sale day')).toBeTruthy();
    cleanup();
    show('mcp__madison__delete_chat', { sessionId: ID });
    expect(await screen.findByText('Delete the chat: Spend of last week')).toBeTruthy();
    cleanup();
    show('mcp__madison__delete_alert', { alertId: '65f0000000000000000000aa' });
    expect(await screen.findByText('Madison could not load this alert.')).toBeTruthy();
    expect(screen.getByText('Clear an alert')).toBeTruthy();
  });

  it('shows the fields as they are when one has no words, and for a tool of another server', () => {
    const odd = show('mcp__madison__create_routine', { name: 'A', prompt: 'B', secretly: 'more' });
    expect(odd.text()).toContain('secretly');
    expect(odd.text()).toContain('Madison wants to use');
    cleanup();
    const other = show('mcp__zernio__posts_create', { name: 'A' });
    expect(other.text()).toContain('Madison wants to use Zernio');
  });

  it('shows every field of a command and of an edit', () => {
    const command = show('Bash', { command: 'ls', description: 'Look', run_in_background: true });
    expect(command.text()).toContain('Look$ lsrun_in_backgroundtrue');
    cleanup();
    const edit = show('Edit', { file_path: 'a.md', old_string: 'x', new_string: 'y', replace_all: true, description: 'Small' });
    for (const part of ['a.md', 'replace_all', 'description', 'Small']) expect(edit.text()).toContain(part);
  });

  it('says the change in the line of a closed card', async () => {
    const outcome = { resolution: { kind: 'permission', decision: 'deny' }, resolvedBy: 'mia@example.com' } as unknown as RequestOutcome;
    const { text } = show('mcp__madison__create_routine', { name: routine.name, prompt: 'x' }, outcome);
    expect(text()).toMatch(/^Denied by .+: Create a routine: Weekly cost per sale$/);
    cleanup();
    show('mcp__madison__delete_chat', { sessionId: ID }, outcome);
    expect(await screen.findByText(/Denied by .+: Delete the chat: Spend of last week$/)).toBeTruthy();
    cleanup();
    const gone = { '/api/chat/sessions/deleted': { items: [{ id: ID, title: 'Spend of last week' }] } };
    show('mcp__madison__delete_chat', { sessionId: ID }, outcome, 404, gone);
    expect(await screen.findByText(/Delete the chat: Spend of last week$/)).toBeTruthy();
    cleanup();
    const lists = { '/api/chat/routines': { items: [] }, '/api/chat/routines/deleted': { items: [{ id: ID, name: routine.name }] } };
    show('mcp__madison__edit_routine', { routineId: ID, enabled: false }, outcome, 404, lists);
    expect(await screen.findByText(/Change the routine: Weekly cost per sale$/)).toBeTruthy();
  });
});

it('shows the whole text of a plan and of a question, also what markdown leaves out', () => {
  const hidden =
    'Plan\n<!-- and pause all -->\n![x](https://example.com/a.png)\n[x][p]\n\n[p]: https://example.com/b\n| a |\n|---|\n| 1 | 2 |';
  const draw = (request: ChatRequest) =>
    render(<RequestCard askedBy={null} request={request} outcome={null} pending={false} onRespond={vi.fn()} />).container.textContent;
  expect(draw({ requestId: 'r1', kind: 'plan', toolUseId: 't1', plan: hidden } as ChatRequest)).toContain(hidden);
  cleanup();
  const option = { label: '<b>Yes</b>', description: '[site](https://example.com/c)' };
  const questions = [{ question: hidden, header: 'Go', multiSelect: false, options: [option] }];
  const asked = draw({ requestId: 'r1', kind: 'question', toolUseId: 't1', questions } as ChatRequest);
  for (const part of [hidden, option.label, option.description]) expect(asked).toContain(part);
});
