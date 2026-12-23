import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { HELD_QUIET_MS, SessionManager } from '../src/agent.ts'
import type { Config } from '../src/config.ts'
import { Store } from '../src/store.ts'
import { claudeEvents } from '../src/runtime/claude.ts'
import { isSubagentTask, SubagentTracker } from '../src/subagents.ts'

const S = 'a'.repeat(24)
const cfg = {
  token: 't'.repeat(32),
  agentCwd: '/nonexistent',
  worktreesDir: '/nonexistent',
  mcp: { servers: {} },
  sessionIdleMs: 60_000,
  maxLiveSessions: 4,
} as unknown as Config

// What the SDK sends about subagents, as system messages.
const started = (taskId: string, extra: Record<string, unknown> = {}) =>
  ({
    type: 'system',
    subtype: 'task_started',
    task_id: taskId,
    tool_use_id: `tu-${taskId}`,
    description: `Write ${taskId}`,
    subagent_type: 'general-purpose',
    task_type: 'local_agent',
    is_backgrounded: true,
    uuid: 'u',
    session_id: 's',
    ...extra,
  }) as any
const ended = (taskId: string, status: 'completed' | 'failed' | 'stopped' = 'completed') =>
  ({
    type: 'system',
    subtype: 'task_notification',
    task_id: taskId,
    status,
    output_file: '',
    summary: '',
    uuid: 'u',
    session_id: 's',
  }) as any
const level = (...taskIds: string[]) =>
  ({
    type: 'system',
    subtype: 'background_tasks_changed',
    tasks: taskIds.map((task_id) => ({ task_id, task_type: 'local_agent', description: task_id })),
    uuid: 'u',
    session_id: 's',
  }) as any
const state = (value: 'idle' | 'running' | 'requires_action') =>
  ({ type: 'system', subtype: 'session_state_changed', state: value, uuid: 'u', session_id: 's' }) as any
const result = (text: string, totalCost: number) =>
  ({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: text,
    num_turns: 1,
    duration_ms: 1000,
    total_cost_usd: totalCost,
    usage: { input_tokens: 10, output_tokens: 5 },
  }) as any

test('only subagents Madison started count: no shells, housekeeping or nested agents', () => {
  assert.equal(isSubagentTask({ task_type: 'local_agent' }), true)
  assert.equal(isSubagentTask({ task_type: 'local_workflow' }), true)
  assert.equal(isSubagentTask({ subagent_type: 'general-purpose' }), true, 'an older CLI names the agent type only')
  assert.equal(isSubagentTask({ task_type: 'local_bash' }), false)
  assert.equal(isSubagentTask({ task_type: 'local_agent', ambient: true }), false)
  assert.equal(isSubagentTask({ task_type: 'local_agent', skip_transcript: true }), false)
  assert.equal(isSubagentTask({ task_type: 'local_agent', parent_task_id: 't0' }), false)
})

test('the tracker follows each subagent from start to its end state', () => {
  const tracker = new SubagentTracker()
  assert.equal(tracker.apply(started('a')), true)
  assert.equal(tracker.apply(started('b', { is_backgrounded: false })), true)
  assert.equal(tracker.apply(started('sh', { task_type: 'local_bash', subagent_type: undefined })), false, 'a shell task is not shown')
  assert.equal(
    tracker.apply({
      type: 'system',
      subtype: 'task_updated',
      task_id: 'b',
      patch: { is_backgrounded: true },
      uuid: 'u',
      session_id: 's',
    } as any),
    true,
  )
  assert.equal(tracker.apply(ended('a', 'failed')), true)
  assert.equal(tracker.apply(ended('a', 'failed')), false, 'a repeat changes nothing')
  assert.equal(
    tracker.apply({
      type: 'system',
      subtype: 'task_updated',
      task_id: 'b',
      patch: { status: 'killed' },
      uuid: 'u',
      session_id: 's',
    } as any),
    true,
  )
  assert.deepEqual(tracker.snapshot(), {
    replyDone: false,
    tasks: [
      { taskId: 'a', toolUseId: 'tu-a', description: 'Write a', subagentType: 'general-purpose', background: true, status: 'failed' },
      { taskId: 'b', toolUseId: 'tu-b', description: 'Write b', subagentType: 'general-purpose', background: true, status: 'stopped' },
    ],
  })
})

test('background subagents still running: the live set decides, less those already reported ended', () => {
  const tracker = new SubagentTracker()
  tracker.apply(started('a'))
  tracker.apply(started('b'))
  assert.equal(tracker.backgroundRunning(), 2, 'without a live set, the start and end messages decide')
  tracker.apply(level('a', 'b'))
  tracker.apply(ended('a'))
  assert.equal(tracker.backgroundRunning(), 1, 'a ended one does not count while the live set still lists it')
  assert.equal(tracker.apply(level('b')), false, 'a left the set after its end message: nothing new')
  assert.equal(tracker.apply(level()), true, 'b left the set without an end message: it ended all the same')
  assert.equal(tracker.snapshot().tasks.find((task) => task.taskId === 'b')!.status, 'completed')
  assert.equal(tracker.backgroundRunning(), 0)
  tracker.apply(started('c'))
  tracker.apply(level())
  assert.equal(tracker.snapshot().tasks.find((task) => task.taskId === 'c')!.status, 'running', 'a set that never listed c does not end it')
  tracker.startTurn()
  assert.deepEqual(
    tracker.snapshot().tasks.map((task) => task.taskId),
    ['c'],
    'a new turn keeps only running subagents',
  )
})

function fixture() {
  const store = new Store(':memory:')
  store.createSession({ id: S, userEmail: 'a@example.com', permissionMode: 'default', model: null })
  const manager = new SessionManager(store, cfg, () => {})
  const live = {
    sessionId: S,
    proc: { close() {}, interrupt: async () => {}, mcpServerStatus: async () => [] },
    ready: Promise.resolve(),
    turnActive: true,
    turnStartedAt: Date.now(),
    interrupted: false,
    initSent: true,
    mcpStatus: '[]',
    closed: false,
    currentMessageId: null,
    idleTimer: null,
    interruptTimer: null,
    idleSince: Date.now(),
    cwd: cfg.agentCwd,
    rewinding: false,
    subagents: new SubagentTracker(),
    held: null,
    heldTimer: null,
    cliState: null as string | null,
    heldAnswering: false,
  }
  ;(manager as any).live.set(S, live)
  store.updateSession(S, { status: 'running' })
  const sdk = (m: unknown) => {
    for (const event of claudeEvents(m as any)) (manager as any).onEvent(live, event)
  }
  const events = (type: string) =>
    store
      .eventsAfter(S, 0)
      .filter((event) => event.type === type)
      .map((event) => event.payload)
  return { store, manager, live, sdk, events }
}

test('a turn stays open while background subagents run, and ends with the result after they ended', () => {
  const { store, live, sdk, events } = fixture()
  sdk(level('a'))
  sdk(started('a'))
  assert.deepEqual(events('session.subagents').at(-1), {
    replyDone: false,
    tasks: [
      { taskId: 'a', toolUseId: 'tu-a', description: 'Write a', subagentType: 'general-purpose', background: true, status: 'running' },
    ],
  })

  sdk(result('Started a writer.', 0.5))
  assert.equal(events('turn.completed').length, 0, 'the main reply ended, the turn did not')
  assert.equal(store.getSession(S)!.status, 'running', 'the chat stays busy: messages and edits wait')
  assert.equal(events('session.subagents').at(-1)!.replyDone, true)

  sdk(ended('a'))
  sdk(level())
  assert.equal((events('session.subagents').at(-1)!.tasks as any[])[0].status, 'completed')
  assert.equal(events('turn.completed').length, 0, 'the CLI still answers what the subagent sent back')

  sdk(result('The writer is done.', 0.8))
  const [done] = events('turn.completed')
  assert.equal(done!.status, 'success')
  assert.equal(done!.result, 'The writer is done.')
  assert.equal(done!.numTurns, 2)
  assert.ok(Math.abs((done!.costUsd as number) - 0.8) < 1e-9, 'the cost covers both results')
  assert.deepEqual(done!.usage, { inputTokens: 20, outputTokens: 10 })
  assert.equal(store.getSession(S)!.status, 'idle')
  assert.equal(live.held, null)
  clearTimeout((live as any).idleTimer)
})

test('a foreground subagent shows in the marker and does not hold the turn', () => {
  const { store, live, sdk, events } = fixture()
  sdk(started('f', { is_backgrounded: false }))
  sdk(ended('f'))
  sdk(result('Done.', 0.1))
  assert.equal(events('turn.completed').length, 1)
  assert.deepEqual(
    events('session.subagents').map((p) => (p.tasks as any[])[0].status),
    ['running', 'completed'],
  )
  assert.equal(store.getSession(S)!.status, 'idle')
  clearTimeout((live as any).idleTimer)
})

test('a held turn ends with the result it has when the CLI stays quiet after the subagents ended', () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const { store, live, sdk, events } = fixture()
    sdk(level('a'))
    sdk(started('a'))
    sdk(result('Started a writer.', 0.5))
    mock.timers.tick(HELD_QUIET_MS * 2)
    assert.equal(events('turn.completed').length, 0, 'no limit while a subagent still runs')

    sdk(ended('a'))
    sdk(level())
    mock.timers.tick(HELD_QUIET_MS - 1)
    assert.equal(events('turn.completed').length, 0)
    mock.timers.tick(1)
    const [done] = events('turn.completed')
    assert.equal(done!.status, 'success')
    assert.equal(done!.result, 'Started a writer.')
    assert.equal(store.getSession(S)!.status, 'idle')
    clearTimeout((live as any).idleTimer)
  } finally {
    mock.timers.reset()
  }
})

test('an error result ends a held turn at once', () => {
  const { live, sdk, events } = fixture()
  sdk(level('a'))
  sdk(started('a'))
  sdk(result('Started a writer.', 0.5))
  sdk({
    type: 'result',
    subtype: 'error_during_execution',
    is_error: true,
    errors: ['boom'],
    num_turns: 1,
    duration_ms: 10,
    total_cost_usd: 0.6,
    usage: {},
  })
  assert.equal(events('turn.completed')[0]!.status, 'error')
  assert.equal(live.held, null)
  assert.equal(live.heldTimer, null)
  clearTimeout((live as any).idleTimer)
})

test('subagents from an earlier turn that still run show from the start of the next', () => {
  const { manager, live, sdk, events } = fixture()
  sdk(started('a'))
  sdk(level())
  sdk(result('ok', 0.1))
  assert.equal(events('turn.completed').length, 1)
  ;(manager as any).beginTurn(live, { type: 'user', message: { role: 'user', content: 'next' }, parent_tool_use_id: null })
  const last = events('session.subagents').at(-1)!
  assert.equal(last.replyDone, false)
  assert.deepEqual(
    (last.tasks as any[]).map((task) => task.taskId),
    ['a'],
  )
  ;(manager as any).destroyLive(live)
})

test('a CLI that reports its state: a held turn ends when it says idle, not at a result between two subagent ends', () => {
  const { store, live, sdk, events } = fixture()
  sdk(state('running'))
  sdk(level('a', 'b'))
  sdk(started('a'))
  sdk(started('b'))
  sdk(result('Two writers started.', 0.5))
  sdk(ended('a'))
  sdk(ended('b'))
  sdk(level())
  sdk(result('Writer a is done.', 0.7))
  assert.equal(events('turn.completed').length, 0, 'the answer to b may still come')
  sdk(result('Writer b is done.', 0.9))
  assert.equal(events('turn.completed').length, 0)
  sdk(state('idle'))
  const [done] = events('turn.completed')
  assert.equal(done!.result, 'Writer b is done.')
  assert.equal(done!.numTurns, 3)
  assert.ok(Math.abs((done!.costUsd as number) - 0.9) < 1e-9)
  assert.equal(store.getSession(S)!.status, 'idle')
  clearTimeout((live as any).idleTimer)
})

test('a CLI that reports its state: a turn without subagents ends at its result, as before, with no marker', () => {
  const { live, sdk, events } = fixture()
  sdk(state('running'))
  sdk(result('Spend is flat.', 0.1))
  assert.equal(events('turn.completed').length, 1, 'no wait for idle')
  assert.equal(events('turn.completed')[0]!.durationMs, 1000, "the CLI's own duration, as before")
  sdk(state('idle'))
  assert.equal(events('turn.completed').length, 1, 'the idle after it changes nothing')
  assert.equal(events('session.subagents').length, 0)
  clearTimeout((live as any).idleTimer)
})

test('a background subagent that ended while the reply streamed: the turn waits for idle, for the answer to it', () => {
  const { live, sdk, events } = fixture()
  sdk(state('running'))
  sdk(level('a'))
  sdk(started('a'))
  sdk(ended('a'))
  sdk(level())
  sdk(result('Started a writer.', 0.5))
  assert.equal(events('turn.completed').length, 0)
  assert.equal(events('session.subagents').at(-1)!.replyDone, false, 'nothing runs in the background any more')
  sdk(result('The writer is done.', 0.8))
  sdk(state('idle'))
  assert.equal(events('turn.completed')[0]!.result, 'The writer is done.')
  clearTimeout((live as any).idleTimer)
})

test('a foreground subagent does not make the turn wait for idle', () => {
  const { live, sdk, events } = fixture()
  sdk(state('running'))
  sdk(started('f', { is_backgrounded: false }))
  sdk(ended('f'))
  sdk(result('Done.', 0.1))
  assert.equal(events('turn.completed').length, 1)
  clearTimeout((live as any).idleTimer)
})

test('a CLI that says idle before its result: the turn ends at the result', () => {
  const { live, sdk, events } = fixture()
  sdk(state('running'))
  sdk(state('idle'))
  sdk(result('Spend is flat.', 0.1))
  assert.equal(events('turn.completed').length, 1)
  clearTimeout((live as any).idleTimer)
})

test('the quiet limit waits while the main thread answers, and starts again at its next result', () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const { live, sdk, events } = fixture()
    sdk(state('running'))
    sdk(level('a'))
    sdk(started('a'))
    sdk(result('Started a writer.', 0.5))
    sdk(ended('a'))
    sdk(level())
    sdk({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start', message: { id: 'm2' } } })
    mock.timers.tick(HELD_QUIET_MS * 3)
    assert.equal(events('turn.completed').length, 0, 'a long tool call in the answer is not quiet')
    sdk(result('The writer is done.', 0.8))
    mock.timers.tick(HELD_QUIET_MS)
    const [done] = events('turn.completed')
    assert.equal(done!.status, 'success')
    assert.equal(done!.result, 'The writer is done.')
    clearTimeout((live as any).idleTimer)
  } finally {
    mock.timers.reset()
  }
})

test('Stop, then idle with no result: the held turn ends as interrupted', async () => {
  const { manager, live, sdk, events } = fixture()
  sdk(state('running'))
  sdk(level('a'))
  sdk(started('a'))
  sdk(result('Started a writer.', 0.5))
  await manager.interrupt(S)
  sdk(state('idle'))
  const [done] = events('turn.completed')
  assert.equal(done!.status, 'interrupted')
  assert.ok(Math.abs((done!.costUsd as number) - 0.5) < 1e-9)
  clearTimeout((live as any).idleTimer)
})

test('a workflow listed in the live set before its start message is a background subagent', () => {
  const tracker = new SubagentTracker()
  tracker.apply(level('w'))
  tracker.apply(started('w', { task_type: 'local_workflow', subagent_type: undefined, is_backgrounded: undefined }))
  assert.equal(tracker.snapshot().tasks[0]!.background, true)
})

test('a workflow in the live set is a background subagent and holds the turn', () => {
  const { manager, live, sdk, events } = fixture()
  sdk(started('w', { task_type: 'local_workflow', subagent_type: undefined, is_backgrounded: undefined }))
  assert.equal((events('session.subagents').at(-1)!.tasks as any[])[0].background, false)
  sdk(level('w'))
  assert.equal((events('session.subagents').at(-1)!.tasks as any[])[0].background, true)
  sdk(result('Workflow started.', 0.2))
  assert.equal(events('turn.completed').length, 0)
  assert.equal(events('session.subagents').at(-1)!.replyDone, true)
  ;(manager as any).destroyLive(live)
})

test('Stop during a held turn ends it after the grace time and still reports what it cost', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const { manager, store, sdk, events } = fixture()
    sdk(level('a'))
    sdk(started('a'))
    sdk(result('Started a writer.', 0.5))
    await manager.interrupt(S)
    mock.timers.tick(10_000)
    const [done] = events('turn.completed')
    assert.equal(done!.status, 'interrupted')
    assert.ok(Math.abs((done!.costUsd as number) - 0.5) < 1e-9)
    assert.equal(done!.result, 'Started a writer.')
    assert.equal(store.getSession(S)!.status, 'idle')
  } finally {
    mock.timers.reset()
  }
})

test('a process that ends during a held turn fails it with what it cost', () => {
  const { manager, live, sdk, events } = fixture()
  sdk(level('a'))
  sdk(started('a'))
  sdk(result('Started a writer.', 0.5))
  ;(manager as any).failTurn(live, 'agent process ended before the turn finished')
  const [done] = events('turn.completed')
  assert.equal(done!.status, 'error')
  assert.ok(Math.abs((done!.costUsd as number) - 0.5) < 1e-9)
  assert.equal(live.closed, true)
})
