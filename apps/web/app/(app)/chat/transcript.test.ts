import { modelErrorText } from '@madison/errors';
import { fakeProviderError, fakeSecretsIn } from '@madison/errors/leaks';
import { describe, expect, it } from 'vitest';
import { MemoryCounterStore } from '@madison/core/limits/counters';
import { WorkspaceLimits } from '@madison/core/limits/enforce';
import { type Caps, readCaps } from '@madison/core/limits/policy';
import { pausedRun, pausedText } from '@madison/errors/paused';
import { localMoment } from '@madison/core/limits/retry-time';
import type { ChatEvent } from '@madison/core/madison';
import { clockText } from './chat-state';
import {
  applyEvent,
  describeStep,
  emptyTranscript,
  isBusy,
  failedMessage,
  openFix,
  loginFailure,
  openChatState,
  permissionStates,
  waitingOnBackground,
} from './transcript';

const SESSION_ID = '65f0000000000000000000ab';
const stored = (seq: number, type: string, payload: Record<string, unknown>): ChatEvent => ({
  seq,
  sessionId: SESSION_ID,
  ts: '2026-10-14T10:00:00.000Z',
  type,
  payload,
});
const delta = (messageId: string, text: string): ChatEvent => ({
  seq: null,
  sessionId: SESSION_ID,
  ts: '2026-10-14T10:00:00.000Z',
  type: 'assistant.delta',
  payload: { messageId, text },
});
const play = (events: ChatEvent[]) => events.reduce(applyEvent, emptyTranscript({ status: 'idle', permissionMode: 'default' }));
const permission = { requestId: 'r1', kind: 'permission', toolUseId: 't1', toolName: 'Bash', input: { command: 'ls' } };

describe('chat transcript', () => {
  it("does not show an older failed answer, which is the provider's raw error, as Madison's words", () => {
    const raw = { type: 'text', text: `API Error: 400 ${fakeProviderError()}` };
    const old = play([
      stored(1, 'assistant.message', { messageId: 'm1', content: [raw] }),
      stored(2, 'error', { code: 'internal', message: raw.text }),
      stored(3, 'turn.completed', { status: 'error', result: raw.text }),
      stored(4, 'assistant.message', { messageId: 'm2', content: [{ type: 'text', text: 'The answer.' }] }),
    ]);
    expect(old.items.map((item) => item.kind)).toEqual(['error', 'turn', 'assistant']);
    expect(fakeSecretsIn(JSON.stringify(old))).toEqual([]);
  });

  it("says a limit of the day that ended a turn in Madison's words, with the time in the person's own zone", () => {
    const at = new Date('2026-12-22T00:00:00Z');
    const limit = (moment: string) =>
      `Stopped: Madison is paused for this workspace because of unusually high use. Our team was told. It starts again ${moment}. Write to zernio.com/support.`;
    const told = play([stored(1, 'error', { code: 'cloud_notice', message: limit('at 2026-12-22 00:00 UTC') })]);
    expect(told.items).toEqual([{ kind: 'error', seq: 1, message: limit(localMoment(at)), opensAt: at.getTime() }]);
  });

  it('builds a turn from its stored events and follows the session status and mode', () => {
    const transcript = play([
      stored(1, 'user.message', {
        messageId: 'u1',
        text: 'What changed?',
        images: [{ mediaType: 'image/png', bytes: 1200 }],
        userEmail: 'mia@example.com',
      }),
      stored(2, 'session.status', { status: 'running' }),
      stored(3, 'session.init', { sdkSessionId: 'sdk', model: 'claude', permissionMode: 'plan', tools: [], mcpServers: [] }),
      stored(4, 'assistant.message', {
        messageId: 'a1',
        content: [
          { type: 'text', text: 'Looking.' },
          { type: 'tool_use', id: 't1', name: 'Read', input: {} },
        ],
      }),
      stored(5, 'tool.result', { toolUseId: 't1', content: 'rows', isError: false }),
    ]);
    expect(transcript.items).toEqual([
      {
        kind: 'user',
        seq: 1,
        messageId: 'u1',
        text: 'What changed?',
        images: [{ mediaType: 'image/png', bytes: 1200 }],
        userEmail: 'mia@example.com',
        planMode: false,
      },
      {
        kind: 'assistant',
        seq: 4,
        messageId: 'a1',
        blocks: [
          { type: 'text', text: 'Looking.' },
          { type: 'tool_use', id: 't1', name: 'Read', input: {} },
        ],
      },
    ]);
    expect(transcript.toolResults).toEqual({ t1: { content: 'rows', isError: false } });
    expect(transcript).toMatchObject({ lastSeq: 5, status: 'running', permissionMode: 'plan' });
    expect(isBusy(transcript)).toBe(true);
  });
  it('knows the message that failed for a missing Claude login until something comes after it', () => {
    const login = { state: 'needed', setup: 'docker', kind: null, setting: null };
    const failed = [
      stored(1, 'user.message', { messageId: 'u1', text: 'Hi', images: [], userEmail: 'mia@example.com' }),
      stored(2, 'error', { code: 'login_needed', message: 'Claude needs a login.', login }),
      stored(3, 'turn.completed', { status: 'error', result: null, durationMs: 1, costUsd: 0 }),
    ];
    expect(loginFailure(play(failed))).toMatchObject({ seq: 2, login, message: { messageId: 'u1' } });
    expect(
      loginFailure(
        play([...failed, stored(4, 'user.message', { messageId: 'u2', text: 'Again', images: [], userEmail: 'mia@example.com' })]),
      ),
    ).toBeNull();
    expect(loginFailure(play([failed[0], stored(2, 'error', { code: 'other', message: 'Broken' })]))).toBeNull();
  });
  it('knows the message whose turn failed before Madison did anything', () => {
    const asked = stored(1, 'user.message', { messageId: 'u1', text: 'Hi', images: [], userEmail: 'mia@example.com' });
    const reason = stored(3, 'error', { code: 'notice', message: 'Google is busy now.' });
    const over = (status = 'error') => stored(9, 'turn.completed', { status, result: null, durationMs: 1, costUsd: 0 });
    const said = (...content: unknown[]) => stored(2, 'assistant.message', { messageId: 'a1', content });
    const text = { type: 'text', text: 'I look.' };
    expect(failedMessage(play([asked, said(text), reason, over()]))).toMatchObject({ seq: 3, message: { messageId: 'u1' } });
    // With no reason of its own, the end of the turn says it.
    expect(failedMessage(play([asked, over()]))).toMatchObject({ seq: 9 });
    // A hosted chat shows a call only once its result came: the end of the turn must say that nothing was done.
    const nothing = stored(9, 'turn.completed', { status: 'error', result: null, didNothing: true });
    expect(failedMessage(play([asked, reason, over()]), { hosted: true })).toBeNull();
    expect(failedMessage(play([asked, reason, nothing]), { hosted: true })).toMatchObject({ seq: 3 });
    const tool = { type: 'tool_use', id: 't1', name: 'Read', input: {} };
    for (const events of [
      [asked, reason],
      [asked, reason, over('interrupted')],
      [asked, said(text), over('success')],
      [asked, said(text, tool), reason, over()],
      [asked, stored(3, 'error', { code: 'login_needed', message: 'Claude needs a login.', login: {} }), over()],
      [asked, stored(3, 'error', { code: 'notice', message: 'This chat is too long. Start a new chat.' }), over()],
      // The fault is in Madison's request: the same one is refused again.
      [asked, stored(3, 'error', { code: 'notice', message: modelErrorText({ provider: 'codex', kind: 'request', run: 'chat' }) }), over()],
      [asked, reason, over(), { ...asked, seq: 10 }],
    ])
      expect(failedMessage(play(events))).toBeNull();
  });
  it('offers no new try at a limit before the moment that it starts again', () => {
    const opens = Date.parse('2026-12-22T00:00:00Z');
    const stopped = (message: string) =>
      play([
        stored(1, 'user.message', { messageId: 'u1', text: 'Hi', images: [], userEmail: 'mia@example.com' }),
        stored(2, 'error', { code: 'cloud_notice', message }),
        stored(3, 'turn.completed', { status: 'error', result: null, didNothing: true }),
      ]);
    for (const message of [
      `Your message did not run. ${pausedText(new Date(opens))}`,
      pausedRun(new Date(opens)),
      // The words of an older Madison, in the chats that are stored.
      'This workspace reached the most AI use that Madison allows in a day. It starts again at 2026-12-22 00:00 UTC. Your key is fine.',
      'This workspace reached its limit of 300 messages a day. It starts again at 2026-12-22 00:00 UTC.',
      'Stopped: this workspace reached its limit of 2 hours of agent time a day. It starts again at 2026-12-22 00:00 UTC.',
      'Madison read as many files of the brain as she can in a day. It starts again at 2026-12-22 00:00 UTC.',
      "You reached Madison's daily limit (2,000,000 model tokens). It starts again at 2026-12-22 00:00 UTC. Your key is fine.",
      "You reached Madison's limit (300 chat turns per day). It starts again at 2026-12-22 00:00 UTC.",
      'Madison read as many files of the brain today as one day allows. Go on at 2026-12-22 00:00 UTC.',
    ]) {
      expect(failedMessage(stopped(message), { hosted: true, now: opens - 1 })).toBeNull();
      expect(failedMessage(stopped(message), { hosted: true, now: opens })).toMatchObject({ seq: 2 });
    }
    // With no moment in the message, a new try can work at once.
    expect(failedMessage(stopped('Google is busy now.'), { hosted: true, now: 0 })).toMatchObject({ seq: 2 });
  });
  it('offers no new try at a limit of 0, which no moment ends', async () => {
    const caps: (keyof Caps)[] = [
      'turnsPerHour',
      'turnsPerDay',
      'sandboxHoursPerDay',
      'infraUsdPerMonth',
      'sandboxes',
      'modelTokensPerDay',
    ];
    for (const cap of caps) {
      const store = new MemoryCounterStore();
      const limits = new WorkspaceLimits({ workspaceId: 'acme', caps: { ...readCaps({}), [cap]: 0 }, status: 'active', store });
      const refusals = [await limits.canStartTurn(), await limits.canWakeSandbox(0), await limits.canCallModel()];
      const messages = refusals.flatMap((answer) => (answer.ok ? [] : [answer.message]));
      expect(messages, cap).not.toEqual([]);
      for (const message of messages) {
        const chat = play([
          stored(1, 'user.message', { messageId: 'u1', text: 'Hi', images: [], userEmail: 'mia@example.com' }),
          stored(2, 'error', { code: 'cloud_notice', message }),
          stored(3, 'turn.completed', { status: 'error', result: null, didNothing: true }),
        ]);
        expect(failedMessage(chat, { hosted: true, now: Date.parse('2100-01-01T00:00:00Z') }), message).toBeNull();
      }
    }
  });
  it('knows what an owner can change after the last failure', () => {
    const end = stored(9, 'turn.completed', { status: 'error', result: null });
    const fixOf = (payload: object, ...after: ReturnType<typeof stored>[]) =>
      openFix(play([stored(3, 'error', { code: 'cloud_notice', message: 'No.', ...payload }), end, ...after]))?.fix;
    expect(fixOf({ kind: 'key', provider: 'codex' })).toEqual({ what: 'key', provider: 'codex' });
    expect(fixOf({ kind: 'no-key', provider: 'gemini' })).toEqual({ what: 'add-key', provider: 'gemini' });
    expect(fixOf({ kind: 'no-quota', provider: 'gemini' })).toEqual({ what: 'model', provider: 'gemini' });
    for (const kind of ['busy', 'other', undefined, 'toString']) expect(fixOf({ kind })).toBeUndefined();
    const asked = stored(10, 'user.message', { messageId: 'u2', text: 'Again', images: [], userEmail: null });
    expect(fixOf({ kind: 'key', provider: 'codex' }, asked)).toBeUndefined();
  });
  it('drops the edited message and everything after it when the chat goes back', () => {
    const asked = (seq: number, messageId: string) =>
      stored(seq, 'user.message', { messageId, text: messageId, images: [], userEmail: 'mia@example.com' });
    const answered = (seq: number, messageId: string) =>
      stored(seq, 'assistant.message', { messageId, content: [{ type: 'text', text: 'ok' }] });
    const ended = (seq: number) => stored(seq, 'turn.completed', { status: 'success', result: 'ok', durationMs: 1, costUsd: 0 });
    const transcript = play([
      asked(1, 'u1'),
      answered(2, 'a1'),
      ended(3),
      asked(4, 'u2'),
      answered(5, 'a2'),
      ended(6),
      stored(7, 'session.rewound', { messageId: 'u2', seq: 4 }),
      asked(8, 'u3'),
    ]);
    expect(transcript.items.map((item) => item.seq)).toEqual([1, 2, 3, 8]);
    expect(transcript.lastSeq).toBe(8);
    expect(play([asked(1, 'u1'), stored(2, 'session.rewound', { messageId: 'u1' })]).items).toHaveLength(1);
  });
  it('keeps the MCP servers the session reported, then follows their later status', () => {
    const started = play([
      stored(1, 'session.init', {
        sdkSessionId: 'sdk',
        model: 'claude',
        permissionMode: 'default',
        tools: [],
        mcpServers: [{ name: 'zernio', status: 'connected' }, { name: 'crm', status: 'needs-auth' }, { status: 'failed' }],
      }),
    ]);
    expect(started.mcpServers).toEqual([
      { name: 'zernio', status: 'connected' },
      { name: 'crm', status: 'needs-auth' },
    ]);
    const later = applyEvent(
      started,
      stored(2, 'session.mcp', {
        mcpServers: [
          { name: 'zernio', status: 'connected' },
          { name: 'crm', status: 'connected' },
        ],
      }),
    );
    expect(later.mcpServers).toEqual([
      { name: 'zernio', status: 'connected' },
      { name: 'crm', status: 'connected' },
    ]);
  });
  it("keeps Madison's own tools from the session's tools, through later MCP status", () => {
    const started = play([
      stored(1, 'session.init', {
        sdkSessionId: 'sdk',
        model: 'claude',
        permissionMode: 'default',
        tools: ['Read', 'mcp__zernio__call_tool', 'mcp__madison__render_chart', 'mcp__madison__sync_codebase'],
        mcpServers: [],
      }),
    ]);
    expect(started.customTools).toEqual(['render_chart', 'sync_codebase']);
    expect(applyEvent(started, stored(2, 'session.mcp', { mcpServers: [{ name: 'zernio', status: 'connected' }] })).customTools).toEqual([
      'render_chart',
      'sync_codebase',
    ]);
    expect(
      play([stored(1, 'session.init', { sdkSessionId: 'sdk', model: 'claude', permissionMode: 'default', mcpServers: [] })]).customTools,
    ).toEqual([]);
  });
  it('lists the knowledge files the service staged and clears them once staff decide', () => {
    const staged = play([
      stored(1, 'session.staged', {
        files: [
          { path: 'knowledge/data-sources/INDEX.md', status: 'modified', additions: 2, deletions: 0, diff: '+line' },
          { path: 'knowledge/new.md', status: 'odd' },
          { additions: 1 },
        ],
      }),
    ]);
    expect(staged.staged).toEqual([
      { path: 'knowledge/data-sources/INDEX.md', status: 'modified', additions: 2, deletions: 0, diff: '+line' },
      { path: 'knowledge/new.md', status: 'modified', additions: 0, deletions: 0, diff: '' },
    ]);
    expect(staged.lastDecision).toBeNull();
    expect(staged.stagedVersion).toBeNull();
    expect(play([stored(1, 'session.staged', { files: [], version: 'm1' })]).stagedVersion).toBe('m1');
    const committed = applyEvent(
      staged,
      stored(2, 'session.committed', {
        sha: 'abc1234def',
        files: ['knowledge/data-sources/INDEX.md'],
        pushed: true,
        approvedBy: 'mia@example.com',
      }),
    );
    expect(committed.staged).toEqual([]);
    expect(committed.lastDecision).toEqual({
      kind: 'committed',
      sha: 'abc1234def',
      files: ['knowledge/data-sources/INDEX.md'],
      pushed: true,
      error: null,
      by: 'mia@example.com',
    });
    const published = [
      { seq: 2, files: ['knowledge/data-sources/INDEX.md'], by: 'mia@example.com', at: expect.any(String), sha: 'abc1234def' },
    ];
    expect(committed.published).toEqual(published);
    const discarded = applyEvent(committed, stored(3, 'session.discarded', { files: ['knowledge/new.md'], discardedBy: null }));
    expect(discarded.lastDecision).toEqual({ kind: 'discarded', files: ['knowledge/new.md'], by: null });
    expect(
      applyEvent(
        discarded,
        stored(4, 'session.committed', { sha: null, files: [], pushed: false, error: 'fatal: https://u:p@git.example/x' }),
      ),
    ).toMatchObject({
      lastDecision: { kind: 'committed', sha: null, pushed: false, error: 'Madison could not publish the change.' },
      // Only a publish that worked is in the list.
      published,
    });
  });
  it('appends live deltas per message and drops them once the stored message lands', () => {
    const writing = play([delta('a1', 'Spend '), delta('a1', 'rose'), delta('a2', 'x')]);
    expect(writing.streaming).toEqual({ a1: 'Spend rose', a2: 'x' });
    expect(writing.lastSeq).toBe(0);
    const landed = applyEvent(
      writing,
      stored(1, 'assistant.message', { messageId: 'a1', content: [{ type: 'text', text: 'Spend rose 12%.' }] }),
    );
    expect(landed.streaming).toEqual({ a2: 'x' });
    expect(
      applyEvent(landed, stored(2, 'turn.completed', { status: 'success', result: 'Spend rose 12%.', durationMs: 4200, costUsd: 0.031 }))
        .streaming,
    ).toEqual({});
  });
  it('gathers the blocks of one message, stored one event each, and keeps the live text until its text block lands', () => {
    const transcript = play([
      delta('a1', 'Spend rose'),
      stored(1, 'assistant.message', { messageId: 'a1', content: [{ type: 'thinking', thinking: 'Compare weeks' }] }),
    ]);
    expect(transcript.streaming).toEqual({ a1: 'Spend rose' });
    const whole = [
      stored(2, 'assistant.message', { messageId: 'a1', content: [{ type: 'text', text: 'Spend rose 12%.' }] }),
      stored(3, 'tool.result', { toolUseId: 't0', content: '', isError: false }),
      stored(4, 'assistant.message', { messageId: 'a1', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: {} }] }),
      stored(5, 'assistant.message', { messageId: 'a2', content: [{ type: 'text', text: 'Next.' }] }),
    ].reduce(applyEvent, transcript);
    expect(whole.streaming).toEqual({});
    expect(whole.items).toEqual([
      {
        kind: 'assistant',
        seq: 1,
        messageId: 'a1',
        blocks: [
          { type: 'thinking', thinking: 'Compare weeks' },
          { type: 'text', text: 'Spend rose 12%.' },
          { type: 'tool_use', id: 't1', name: 'Read', input: {} },
        ],
      },
      { kind: 'assistant', seq: 5, messageId: 'a2', blocks: [{ type: 'text', text: 'Next.' }] },
    ]);
  });
  it('tags each message with the mode it was sent in, replaying the mode changes in order', () => {
    const transcript = play([
      stored(1, 'user.message', { messageId: 'u1', text: 'one', images: [] }),
      stored(2, 'mode.changed', { permissionMode: 'plan' }),
      stored(3, 'user.message', { messageId: 'u2', text: 'two', images: [] }),
      stored(4, 'mode.changed', { permissionMode: 'default' }),
    ]);
    expect(transcript.items.map((item) => item.kind === 'user' && item.planMode)).toEqual([false, true]);
    expect(transcript.permissionMode).toBe('default');
  });
  it('applies a stored event once, so the replay after a reconnect repeats nothing', () => {
    const events = [
      stored(1, 'user.message', { text: 'hi', images: [] }),
      stored(2, 'assistant.message', { messageId: 'a1', content: [{ type: 'text', text: 'Hello' }] }),
    ];
    const transcript = play([...events, ...events, events[0]]);
    expect(transcript.items).toHaveLength(2);
    expect(transcript.lastSeq).toBe(2);
  });
  it('opens a request and settles it with who resolved it, nobody when it was cancelled', () => {
    const open = play([stored(1, 'request.opened', permission), stored(2, 'session.status', { status: 'waiting' })]);
    expect(open.items[0]).toEqual({ kind: 'request', seq: 1, request: permission, outcome: null });
    expect(isBusy(open)).toBe(true);
    const allowed = applyEvent(
      open,
      stored(3, 'request.resolved', {
        requestId: 'r1',
        kind: 'permission',
        resolution: { decision: 'allow' },
        resolvedBy: 'mia@example.com',
      }),
    );
    expect(allowed.items[0]).toMatchObject({ outcome: { resolution: { decision: 'allow' }, resolvedBy: 'mia@example.com' } });
    const cancelled = applyEvent(
      open,
      stored(3, 'request.resolved', {
        requestId: 'r1',
        kind: 'permission',
        resolution: { cancelled: true, reason: 'interrupted' },
        resolvedBy: null,
      }),
    );
    expect(cancelled.items[0]).toMatchObject({ outcome: { resolution: { cancelled: true, reason: 'interrupted' }, resolvedBy: null } });
  });
  it('closes a turn with how it ended and shows a service error, ignoring types and values it does not know', () => {
    const transcript = play([
      stored(1, 'turn.completed', { status: 'interrupted', result: null, numTurns: 1, durationMs: 900, costUsd: 0 }),
      stored(2, 'error', { code: 'internal', message: 'usage limit reached' }),
      stored(3, 'session.status', { status: 'exploded' }),
      stored(4, 'future.event', { anything: true }),
    ]);
    expect(transcript.items).toEqual([
      { kind: 'turn', seq: 1, status: 'interrupted', result: null, durationMs: 900, costUsd: 0 },
      { kind: 'error', seq: 2, message: 'Something went wrong in this answer. Send your message again.' },
    ]);
    expect(transcript).toMatchObject({ status: 'idle', lastSeq: 4 });
  });
  it("shows Madison's own words of an error, and never the raw text that an older Madison stored", () => {
    const raw = `API Error: 401 ${fakeProviderError()}`;
    const own = 'Anthropic did not answer. Wait a minute, then send your message again. (Error ID: 7K2QF9MA)';
    const transcript = play([
      stored(1, 'tool.result', { toolUseId: 't1', isError: true, content: raw }),
      stored(2, 'tool.result', { toolUseId: 't2', isError: true, content: 'Stopped.' }),
      stored(3, 'error', { code: 'internal', message: raw }),
      stored(4, 'turn.completed', { status: 'error', result: raw }),
      stored(5, 'error', { code: 'internal', message: own }),
      stored(6, 'error', { code: 'cloud_notice', message: 'Madison has no OpenAI API key yet. The owner can add it in Settings.' }),
      stored(7, 'error', { code: 'notice', message: 'Madison restarted.' }),
      stored(8, 'error', {}),
      stored(9, 'error', { code: 'a_code_nobody_knows', message: raw }),
    ]);
    expect(fakeSecretsIn(JSON.stringify(transcript))).toEqual([]);
    expect(transcript.toolResults).toEqual({
      t1: { content: 'This step did not work.', isError: true },
      t2: { content: 'Stopped.', isError: true },
    });
    const wrong = 'Something went wrong in this answer. Send your message again.';
    expect(transcript.items.flatMap((item) => (item.kind === 'error' ? [item.message] : []))).toEqual([
      wrong,
      own,
      'Madison has no OpenAI API key yet. The owner can add it in Settings.',
      'Madison restarted.',
      wrong,
      wrong,
    ]);
  });

  it('tracks which tool calls wait on a permission and which were denied', () => {
    const opened = play([
      stored(1, 'request.opened', permission),
      stored(2, 'request.opened', { ...permission, requestId: 'r2', toolUseId: 't2' }),
    ]);
    expect(permissionStates(opened.items)).toEqual({ t1: 'waiting', t2: 'waiting' });
    const settled = [
      stored(3, 'request.resolved', { requestId: 'r1', resolution: { decision: 'deny' }, resolvedBy: 'mia@example.com' }),
      stored(4, 'request.resolved', { requestId: 'r2', resolution: { decision: 'allow' }, resolvedBy: 'mia@example.com' }),
    ].reduce(applyEvent, opened);
    expect(permissionStates(settled.items)).toEqual({ t1: 'denied' });
  });
  const asked = stored(1, 'user.message', { messageId: 'u1', text: 'Why?', images: [], userEmail: null });
  const running = stored(2, 'session.status', { status: 'running' });
  const state = (events: ChatEvent[], { sending = false, liveSince = 0 } = {}) =>
    openChatState({ transcript: play(events), sending, liveSince });
  const ended = (seq: number, status: string) => [
    stored(seq, 'turn.completed', { status, result: null, durationMs: 1, costUsd: 0 }),
    stored(seq + 1, 'session.status', { status: 'idle' }),
  ];
  const question = { requestId: 'q1', kind: 'question', toolUseId: 't1', questions: [] };
  const background = (seq: number, status: string) =>
    stored(seq, 'session.subagents', { tasks: [{ taskId: 'a', description: 'Write a', status, background: true }], replyDone: true });

  it('works from the send to the end of the turn, also while only background subagents run', () => {
    expect(state([])).toBeNull();
    expect(state([], { sending: true })).toBe('working');
    // It arrived live: `running` comes a moment later. The history held it: only the status counts.
    expect(state([asked])).toBe('working');
    expect(state([asked], { liveSince: 1 })).toBeNull();
    expect(state([asked, stored(2, 'session.status', { status: 'queued', position: 2 })])).toBe('working');
    expect(state([asked, running])).toBe('working');
    expect(state([asked, running, background(3, 'running')])).toBe('working');
    expect(state([asked, running, background(3, 'running'), ...ended(4, 'success')])).toBeNull();
  });
  it('waits for the person while a card is open, whatever else goes on, and works again from the answer', () => {
    const waiting = [
      asked,
      running,
      background(3, 'running'),
      stored(4, 'request.opened', question),
      stored(5, 'session.status', { status: 'waiting' }),
    ];
    expect(state(waiting)).toBe('waiting');
    // The status comes after the card.
    expect(state(waiting.slice(0, 4))).toBe('waiting');
    expect(state([...waiting, background(6, 'completed')])).toBe('waiting');
    const answered = stored(6, 'request.resolved', { requestId: 'q1', resolution: { answers: {} }, resolvedBy: 'mia@example.com' });
    // The status can still say `waiting` for a moment (older chats: until there was a place): nothing waits for the person.
    expect(state([...waiting, answered])).toBe('working');
    // A second card is still open.
    const second = stored(6, 'request.opened', { ...question, requestId: 'q2' });
    expect(state([...waiting, second, { ...answered, seq: 7 }])).toBe('waiting');
    // A card that an older turn left open asks nothing of the new one.
    const next = stored(7, 'user.message', { messageId: 'u2', text: 'Go on', images: [], userEmail: null });
    expect(state([...waiting.slice(0, 4), ...ended(5, 'error'), next, stored(8, 'session.status', { status: 'running' })])).toBe('working');
  });
  it('says how the last turn ended until the next message or an edit', () => {
    expect(state([asked, running, ...ended(3, 'error')])).toBe('failed');
    expect(state([asked, running, ...ended(3, 'interrupted')])).toBe('stopped');
    expect(state([asked, running, ...ended(3, 'success')])).toBeNull();
    const staged = stored(5, 'session.staged', { files: [] });
    expect(state([asked, running, ...ended(3, 'error'), staged])).toBe('failed');
    expect(state([asked, running, ...ended(3, 'error'), stored(5, 'session.rewound', { seq: 1 })])).toBeNull();
    const next = stored(5, 'user.message', { messageId: 'u2', text: 'Again', images: [], userEmail: null });
    expect(state([asked, running, ...ended(3, 'error'), next], { liveSince: 5 })).toBeNull();
    expect(state([asked, running, ...ended(3, 'error'), stored(5, 'session.status', { status: 'closed' })])).toBeNull();
  });
  it('counts the time from the start of the turn, without the time that it waited for a person', () => {
    const at = (event: ChatEvent, seconds: number) => ({ ...event, ts: new Date(Date.UTC(2026, 9, 14, 10, 0, seconds)).toISOString() });
    const start = Date.UTC(2026, 9, 14, 10);
    const turn = [
      at(asked, 0),
      at(stored(2, 'session.status', { status: 'queued', position: 1 }), 1),
      at(stored(3, 'session.status', { status: 'running' }), 20),
      at(stored(4, 'request.opened', question), 30),
      at(stored(5, 'session.status', { status: 'waiting' }), 30),
      at(stored(6, 'request.opened', { ...question, requestId: 'q2' }), 40),
      at(stored(7, 'request.resolved', { requestId: 'q1', resolution: {}, resolvedBy: null }), 50),
    ];
    expect(play(turn.slice(0, 3)).time).toEqual({ since: start, paused: 0, asked: null });
    expect(play(turn).time).toEqual({ since: start, paused: 0, asked: start + 30_000 });
    const answered = [...turn, at(stored(8, 'request.resolved', { requestId: 'q2', resolution: {}, resolvedBy: null }), 90)];
    expect(play(answered).time).toEqual({ since: start, paused: 60_000, asked: null });
    // The end, and the next turn from its own start.
    const over = [...answered, ...ended(9, 'success').map((event) => at(event, 100))];
    expect(play(over).time).toBeNull();
    const next = at(stored(11, 'user.message', { messageId: 'u2', text: 'And?', images: [], userEmail: null }), 200);
    expect(play([...over, next]).time?.since).toBe(start + 200_000);
    // A turn that began with no message of a person (it goes on by itself) counts from its status.
    expect(play([at(running, 5)]).time?.since).toBe(start + 5000);
    expect([0, 7_900, 760_000, 3_725_000, -5].map(clockText)).toEqual(['0:00', '0:07', '12:40', '1:02:05', '0:00']);
  });
  it('names the step in plain words, and never a command, a path or the name of a tool', () => {
    const step = (events: ChatEvent[]) => describeStep(play(events));
    const using = (name: string, input: Record<string, unknown> = {}) => [
      asked,
      running,
      stored(3, 'assistant.message', { messageId: 'a1', content: [{ type: 'tool_use', id: 't1', name, input }] }),
    ];
    expect(step([asked, running])).toBeNull();
    expect(step([asked, stored(2, 'session.status', { status: 'queued' })])).toBe('Waiting for a free place');
    expect(step([asked, stored(2, 'session.status', { status: 'queued', position: 3 })])).toBe('Number 3 in line');
    expect(step([asked, stored(2, 'session.status', { status: 'queued', position: 1 })])).toBe('Next in line');
    expect(step([asked, running, delta('a1', 'Spend')])).toBe('Writing the answer');
    expect(step([asked, running, background(3, 'running')])).toBe('Finishing work in the background');
    expect(step(using('mcp__zernio__call_operation', { operation_id: 'listAdCampaigns' }))).toBe('Reading your campaigns');
    expect(step(using('Bash', { command: 'cat /srv/notes.txt', description: 'Read /srv/notes.txt' }))).toBeNull();
    expect(step(using('Read', { file_path: '/srv/notes.txt' }))).toBe('Reading a file');
    // Its answer is there: the step is over. Of two calls at the same time, the one that still runs is named.
    expect(step([...using('Read'), stored(4, 'tool.result', { toolUseId: 't1', content: 'x' })])).toBeNull();
    const both = [
      { type: 'tool_use', id: 't1', name: 'WebSearch', input: {} },
      { type: 'tool_use', id: 't2', name: 'Read', input: {} },
    ];
    const two = [asked, running, stored(3, 'assistant.message', { messageId: 'a1', content: both })];
    expect(step(two)).toBe('Reading a file');
    expect(step([...two, stored(4, 'tool.result', { toolUseId: 't2', content: 'x' })])).toBe('Searching the web');
  });
  it('keeps the subagents of the running turn as the service last listed them, and forgets them when the turn ends', () => {
    const task = (taskId: string, status: string, background = true) => ({
      taskId,
      toolUseId: `tu-${taskId}`,
      description: `Write ${taskId}`,
      subagentType: 'general-purpose',
      background,
      status,
    });
    const listed = (seq: number, tasks: unknown[], replyDone = false) => stored(seq, 'session.subagents', { tasks, replyDone });

    expect(play([asked, running]).subagents).toBeNull();
    const started = play([asked, running, listed(3, [task('a', 'running'), task('b', 'running', false)])]);
    expect(started.subagents).toEqual({
      replyDone: false,
      tasks: [
        { taskId: 'a', description: 'Write a', status: 'running', background: true },
        { taskId: 'b', description: 'Write b', status: 'running', background: false },
      ],
    });
    expect(waitingOnBackground(started)).toBe(false);

    const held = play([asked, running, listed(3, [task('a', 'running'), task('b', 'failed', false)], true)]);
    expect(held.subagents?.tasks.map((t) => t.status)).toEqual(['running', 'failed']);
    expect(waitingOnBackground(held)).toBe(true);
    expect(isBusy(held)).toBe(true);

    const odd = play([asked, running, listed(3, [{ taskId: 'x', status: 'exploded' }, { description: 'no id' }])]);
    expect(odd.subagents?.tasks).toEqual([{ taskId: 'x', description: 'Subagent', status: 'running', background: false }]);
    expect(play([asked, running, listed(3, [])]).subagents).toBeNull();

    const ended = play([
      asked,
      running,
      listed(3, [task('a', 'completed')], true),
      stored(4, 'turn.completed', { status: 'success', result: 'Done', durationMs: 1, costUsd: 0 }),
    ]);
    expect(ended.subagents).toBeNull();
  });
  it('keeps each report Madison published at its highest revision, in the order they first appeared', () => {
    const first = { reportId: 'a'.repeat(24), revision: 1, title: 'Weekly report', blocks: [{ type: 'markdown', text: 'v1' }] };
    const other = {
      reportId: 'b'.repeat(24),
      revision: 1,
      title: 'Audit',
      summary: 'Three fixes',
      blocks: [{ type: 'markdown', text: 'audit' }],
    };
    const transcript = play([
      stored(1, 'session.report', first),
      stored(2, 'session.report', other),
      stored(3, 'session.report', { ...first, revision: 3, title: 'Weekly report, revised' }),
      stored(4, 'session.report', { ...first, revision: 2, title: 'Stale' }),
      stored(5, 'session.report', { reportId: 'c'.repeat(24), revision: 1, title: '', blocks: [] }),
    ]);
    expect(Object.values(transcript.reports).map(({ reportId, revision, title }) => ({ reportId, revision, title }))).toEqual([
      { reportId: first.reportId, revision: 3, title: 'Weekly report, revised' },
      { reportId: other.reportId, revision: 1, title: 'Audit' },
    ]);
  });
});
