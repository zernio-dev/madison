// The places for agents (MAX_LIVE_SESSIONS): a chat whose card nobody answers does not keep its place while something else waits for one.
import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { SessionManager } from '../src/agent.ts'
import type { Config } from '../src/config.ts'
import { CARD_KEEPS_PLACE_MS } from '../src/requests.ts'
import { Store } from '../src/store.ts'
import { SubagentTracker } from '../src/subagents.ts'

const MINUTE = 60_000
const id = (letter: string) => letter.repeat(24)
const [A, B, C, NEW] = ['a', 'b', 'c', 'd'].map(id) as [string, string, string, string]
const QUESTION = { question: 'Which budget?', header: 'Budget', multiSelect: false, options: [{ label: '50', description: '' }] }
/** Lets the answers of settled cards reach their callers. */
const settle = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve()
}

function fixture(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-23T08:00:00Z') })
  const store = new Store(':memory:')
  const cfg = {
    agentCwd: '/nonexistent',
    worktreesDir: '/nonexistent',
    mcp: { servers: {} },
    sessionIdleMs: 60 * MINUTE,
    maxLiveSessions: 3,
  }
  const manager = new SessionManager(store, cfg as unknown as Config, () => {})
  const inner = manager as any
  const live = (sessionId: string) => {
    store.createSession({ id: sessionId, userEmail: 'a@example.com', permissionMode: 'default', model: null })
    const one = {
      sessionId,
      proc: { close() {}, send() {}, interrupt: async () => {}, mcpServerStatus: async () => [] },
      ready: Promise.resolve(),
      cwd: cfg.agentCwd,
      turnActive: true,
      turnStartedAt: Date.now(),
      interrupted: false,
      closed: false,
      idleTimer: null,
      subagents: new SubagentTracker(),
      declined: new Set<string>(),
    }
    inner.live.set(sessionId, one)
    store.updateSession(sessionId, { status: 'running' })
    return one
  }
  const lives = { [A]: live(A), [B]: live(B), [C]: live(C) } as Record<string, ReturnType<typeof live>>
  const ask = (
    sessionId: string,
    toolUseId = `ask-${sessionId[0]}`,
  ): Promise<{ behavior: string; message?: string; interrupt?: boolean }> =>
    inner.canUseTool(sessionId, 'AskUserQuestion', { questions: [QUESTION] }, toolUseId, new AbortController().signal)
  const status = (sessionId: string) => store.getSession(sessionId)!.status
  const started: string[] = []
  const job = (name: string) => manager.withSlot(async () => void started.push(name))
  return { store, manager, inner, lives, ask, status, started, job, tick: (ms: number) => t.mock.timers.tick(ms) }
}

test('nobody waits for a place: a card of hours stays open', async (t) => {
  const f = fixture(t)
  void f.ask(A)
  f.tick(5 * 60 * MINUTE)
  assert.equal(f.status(A), 'waiting')
})

test('three cards hold all places: the oldest ends after 30 minutes, its turn ends in the normal way, and the job starts', async (t) => {
  const f = fixture(t)
  const first = f.ask(B)
  f.tick(5 * MINUTE)
  void f.ask(A)
  void f.ask(C)
  f.job('hourly')
  f.tick(CARD_KEEPS_PLACE_MS - 6 * MINUTE)
  assert.deepEqual([A, B, C].map(f.status), ['waiting', 'waiting', 'waiting'], 'none is older than 30 minutes')
  f.tick(3 * MINUTE)
  await settle()
  assert.equal(f.status(B), 'running', 'its card ended')
  const answer = await first
  assert.equal(answer.behavior, 'deny')
  assert.match(answer.message!, /Nobody answered/)
  assert.equal(answer.interrupt, undefined, 'the turn is not stopped')
  assert.deepEqual([A, B, C].map(f.status), ['waiting', 'running', 'waiting'])
  const resolved = f.store.eventsAfter(B, 0).filter((event) => event.type === 'request.resolved')
  assert.deepEqual(
    resolved.map((event) => (event.payload as any).resolution),
    [{ cancelled: true, reason: 'expired' }],
  )
  // The others are older than 30 minutes too by now, and one place is enough for one job.
  f.tick(20 * MINUTE)
  assert.deepEqual([A, C].map(f.status), ['waiting', 'waiting'])
  assert.deepEqual(f.started, [])
  f.inner.finishTurn(f.lives[B], 'success')
  assert.deepEqual(f.started, ['hourly'])
  assert.equal(f.status(B), 'idle', 'the person can write again')
  await settle()
  f.tick(60 * MINUTE)
  assert.deepEqual([A, C].map(f.status), ['waiting', 'waiting'], 'nothing waits any more')
})

test('two things wait: two cards end, and a third stays', async (t) => {
  const f = fixture(t)
  for (const one of [A, B, C]) {
    void f.ask(one)
    f.tick(MINUTE)
  }
  f.job('one')
  f.job('two')
  f.tick(CARD_KEEPS_PLACE_MS + MINUTE)
  await settle()
  assert.deepEqual([A, B, C].map(f.status), ['running', 'running', 'waiting'])
})

test('a turn that works is never ended, and a chat with one new card keeps its old one', async (t) => {
  const f = fixture(t)
  void f.ask(A, 'old')
  f.job('hourly')
  f.tick(CARD_KEEPS_PLACE_MS - 5 * MINUTE)
  void f.ask(A, 'new')
  f.tick(20 * MINUTE)
  await settle()
  assert.deepEqual([A, B, C].map(f.status), ['waiting', 'running', 'running'])
  assert.equal(f.inner.registry.openCount(A), 2)
  assert.equal(f.lives[B]!.turnActive && f.lives[C]!.turnActive, true)
  f.tick(15 * MINUTE)
  await settle()
  assert.equal(f.inner.registry.openCount(A), 0)
})

test('a chat with work in the background keeps its card, and the next oldest ends', async (t) => {
  const f = fixture(t)
  f.lives[A]!.subagents.backgroundRunning = () => 1
  void f.ask(A)
  f.tick(MINUTE)
  void f.ask(B)
  f.job('hourly')
  f.tick(CARD_KEEPS_PLACE_MS + 2 * MINUTE)
  await settle()
  assert.deepEqual([A, B].map(f.status), ['waiting', 'running'])
})

test('a chat that asks again after its card ended can be the next one', async (t) => {
  const f = fixture(t)
  void f.ask(A)
  f.job('hourly')
  f.tick(CARD_KEEPS_PLACE_MS + MINUTE)
  await settle()
  assert.equal(f.status(A), 'running')
  void f.ask(A, 'again')
  assert.equal(f.status(A), 'waiting')
  f.tick(CARD_KEEPS_PLACE_MS - 5 * MINUTE)
  assert.equal(f.status(A), 'waiting')
  f.tick(6 * MINUTE)
  await settle()
  assert.equal(f.status(A), 'running')
})

test('a new chat that waits gets the place too, and a stop takes it out of the line', async (t) => {
  const f = fixture(t)
  f.store.createSession({ id: NEW, userEmail: 'a@example.com', permissionMode: 'default', model: null })
  void f.ask(A)
  f.manager.submit(NEW, { text: 'hi', images: [] })
  assert.equal(f.status(NEW), 'queued')
  await f.manager.interrupt(NEW)
  f.tick(CARD_KEEPS_PLACE_MS * 2)
  await settle()
  assert.equal(f.status(A), 'waiting', 'nothing waits, so the card stays')
  f.manager.submit(NEW, { text: 'hi', images: [] })
  await settle()
  assert.equal(f.status(A), 'running', 'the card is old already: its place is asked for at once')
})
