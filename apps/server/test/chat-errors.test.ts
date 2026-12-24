// What a chat keeps, and so what the browser gets, when a turn fails: Madison's own words with an error id. The raw error (a provider's
// answer, a program's text, git's words) is in the service's log under the same id, with its keys and emails masked.
import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FAKE_SECRETS, fakeProviderError, fakeSecretsIn, leaksIn } from '@madison/errors/leaks'
import { SessionManager } from '../src/agent.ts'
import { createApp, type Deps } from '../src/app.ts'
import type { Config } from '../src/config.ts'
import { claudeEvents } from '../src/runtime/claude.ts'
import { Store } from '../src/store.ts'
import { SubagentTracker } from '../src/subagents.ts'

const S = 'a'.repeat(24)
const cfg = {
  token: 't'.repeat(32),
  agentCwd: '/nonexistent',
  worktreesDir: '/nonexistent',
  mcp: { servers: {} },
  sessionIdleMs: 60_000,
  maxLiveSessions: 4,
} as unknown as Config
const ERROR_ID = /\(Error ID: ([2-9A-Z]{8})\)$/
const ALL = Object.values(FAKE_SECRETS).join(' | ')

function chat(runtime: 'claude' | 'codex' | 'gemini' = 'claude') {
  const store = new Store(':memory:')
  store.createSession({ id: S, userEmail: 'a@example.com', permissionMode: 'default', model: null })
  const logs: string[] = []
  const manager = new SessionManager(store, cfg, (line) => logs.push(line))
  const live = {
    sessionId: S,
    runtime,
    cwd: cfg.agentCwd,
    turnActive: true,
    interrupted: false,
    subagents: new SubagentTracker(),
    proc: { close() {}, mcpServerStatus: async () => [], interrupt: async () => {} },
  }
  ;(manager as any).live.set(S, live)
  const events = () => store.eventsAfter(S, 0)
  return {
    store,
    live,
    logs,
    manager: manager as any,
    events,
    /** What the agent's program says, as its runtime reads it. */
    says: (event: unknown) => (manager as any).onEvent(live, event),
    /** The last error line, after a look at every event for a private value. */
    lastError(): { code: string; message: string } {
      const stored = JSON.stringify(events())
      assert.deepEqual(fakeSecretsIn(stored), [], stored)
      const last = events().findLast((e) => e.type === 'error')!.payload as { code: string; message: string }
      assert.deepEqual(leaksIn(last.message), [], last.message)
      const id = ERROR_ID.exec(last.message)?.[1]
      assert.ok(id, last.message)
      const line = logs.find((l) => l.includes(`error ${id} `))
      assert.ok(line, 'the log has the same id')
      for (const name of ['providerKey', 'zernioKey', 'bearer', 'email', 'database'] as const)
        assert.ok(!line.includes(FAKE_SECRETS[name]), name)
      return last
    },
  }
}

const failed = (error: string, text: string | null = null) => ({
  type: 'result',
  result: { ok: false, text, error, numTurns: 1, durationMs: 5, totalCostUsd: 0, usage: { inputTokens: 0, outputTokens: 0 } },
})

test('Claude Code: a refusal full of private values is one plain line; its synthetic answer is not a message of Madison', () => {
  const c = chat()
  const text = `API Error: 400 ${fakeProviderError('invalid_request_error')}`
  const sdk = [
    {
      type: 'assistant',
      parent_tool_use_id: null,
      session_id: 's',
      uuid: 'u1',
      error: 'invalid_request',
      message: { id: 'm1', model: '<synthetic>', content: [{ type: 'text', text }] },
    },
    { type: 'result', subtype: 'success', is_error: true, result: text, num_turns: 1, duration_ms: 5, total_cost_usd: 0 },
  ]
  for (const message of sdk) for (const event of claudeEvents(message as any)) c.says(event)
  assert.match(c.lastError().message, /^This answer is not finished, and Madison does not know why\. Try again\./)
  assert.equal(c.events().filter((e) => e.type === 'assistant.message').length, 0)
  const end = c.events().find((e) => e.type === 'turn.completed')!.payload as { status: string; result: string | null }
  assert.deepEqual([end.status, end.result], ['error', null], 'the raw text is not the result of the turn')
})

test("Claude Code: the program's own word for the error picks the text", () => {
  const c = chat()
  const event = { type: 'assistant', parent_tool_use_id: null, session_id: 's', uuid: 'u1', error: 'billing_error' }
  for (const one of claudeEvents({ ...event, message: { id: 'm1', model: '<synthetic>', content: [{ type: 'text', text: 'x' }] } } as any))
    c.says(one)
  c.says(failed('x'))
  assert.match(c.lastError().message, /^Anthropic refused this request\. The owner can check the key, its quota and its billing/)
})

test('Codex and Gemini: the same, by the kind of the error and the name of the company', () => {
  const codex = chat('codex')
  codex.says(failed(`exceeded retry limit, last status: 429 Too Many Requests, url: http://127.0.0.1:8787/x ${ALL}`))
  assert.match(codex.lastError().message, /^OpenAI got too many calls from your key/)
  const gemini = chat('gemini')
  gemini.says(failed(`Internal error: The service is currently unavailable. {"code":503,"status":"UNAVAILABLE"} ${ALL}`))
  assert.match(gemini.lastError().message, /^Google did not answer\./)
})

test('a turn that a person stops while the provider refuses it keeps no raw text either', () => {
  const c = chat()
  c.live.interrupted = true
  c.says(failed('x', `API Error: 429 ${fakeProviderError('rate_limit_error')}`))
  const end = c.events().find((e) => e.type === 'turn.completed')!.payload as { status: string; result: string | null }
  assert.deepEqual([end.status, end.result], ['interrupted', null])
})

test("Madison's own words for a failure stay: they say what to do", () => {
  const c = chat('codex')
  const event = failed('This chat ran on Codex, and Codex does not run in this Madison now. Start a new chat.')
  c.says({ ...event, result: { ...event.result, ownWords: true } })
  assert.match(c.lastError().message, /^This chat ran on Codex, .* Start a new chat\. \(Error ID: /)
})

test('an agent program that ends or fails, and a rewind that fails: plain words, the cause in the log', () => {
  const ended = chat()
  ended.manager.failTurn(ended.live, 'the agent process failed', new Error(`spawn /usr/local/bin/claude ENOENT ${ALL}`))
  assert.match(ended.lastError().message, /^This answer is not finished/)
  assert.equal(ended.logs.filter((l) => l.includes('ENOENT')).length, 1, 'the cause is logged once, masked')
  const rewound = chat()
  rewound.manager.abandonRewind({ sessionId: S, rewinding: true }, `boom ${ALL}`)
  assert.match(rewound.lastError().message, /^Madison could not go back to the edited message\. The next message continues/)
})

test('a step that failed: the chat keeps a plain line, and a step that worked keeps its result', () => {
  const c = chat()
  const results = [
    { toolUseId: 't1', content: `ENOENT: no such file ${ALL}`, isError: true },
    { toolUseId: 't2', content: 'fine', isError: false },
  ]
  c.says({ type: 'tool.results', results, chainPoint: null })
  const [bad, good] = c
    .events()
    .filter((e) => e.type === 'tool.result')
    .map((e) => e.payload as { content: string; isError: boolean })
  assert.match(bad!.content, /^This step did not work\. .* \(Error ID: [2-9A-Z]{8}\)$/)
  assert.deepEqual([bad!.isError, fakeSecretsIn(JSON.stringify(c.events()))], [true, []])
  assert.equal(good!.content, 'fine')
  c.live.interrupted = true
  c.says({
    type: 'tool.results',
    results: [{ toolUseId: 't3', content: '[Request interrupted by user]', isError: true }],
    chainPoint: null,
  })
  assert.equal((c.events().at(-1)!.payload as { content: string }).content, 'Stopped.')
})

test('a step or a plan that the person refused is no failure, and their words are not in the log', async () => {
  const c = chat()
  ;(c.live as any).declined = new Set()
  for (const [tool, reply] of [
    ['mcp__zernio__call_operation', { kind: 'permission', decision: 'deny', message: 'no, their words' }],
    ['ExitPlanMode', { kind: 'plan', decision: 'reject', feedback: 'no, their words' }],
  ] as const) {
    const answer = c.manager.canUseTool(S, tool, { plan: 'x' }, `toolu_${tool}`, new AbortController().signal)
    const card = c.events().findLast((e) => e.type === 'request.opened')!.payload as { requestId: string }
    assert.ok(c.manager.reply(card.requestId, reply))
    const { behavior, message } = await answer
    assert.equal(behavior, 'deny')
    c.says({ type: 'tool.results', results: [{ toolUseId: `toolu_${tool}`, content: message, isError: true }], chainPoint: null })
    const stored = c.events().findLast((e) => e.type === 'tool.result')!.payload as { content: string }
    assert.equal(stored.content, 'Not allowed.', tool)
  }
  assert.ok(!c.logs.join('\n').includes('their words'))
})

test('Stop while the process starts: the message does not go out, and the turn ends as stopped', async () => {
  for (const stops of [true, false]) {
    const c = chat()
    const sent: unknown[] = []
    let start = () => {}
    const ready = new Promise<void>((resolve) => (start = resolve))
    Object.assign(c.live, { turnActive: false, ready, proc: { ...c.live.proc, send: (m: unknown) => sent.push(m) } })
    c.manager.beginTurn(c.live, { text: 'hello', images: [] })
    if (stops) await c.manager.interrupt(S)
    start()
    await new Promise((resolve) => setImmediate(resolve))
    const end = c.events().findLast((e) => e.type === 'turn.completed')?.payload as { status: string } | undefined
    assert.equal(sent.length, stops ? 0 : 1)
    assert.equal(end?.status, stops ? 'interrupted' : undefined)
    assert.equal(c.store.getSession(S)!.status, stops ? 'idle' : 'running')
    c.manager.shutdown?.()
  }
})

test('an event stream whose reader is slow ends, and the next one goes on from its last event', async () => {
  const c = chat()
  const app = createApp({ cfg, version: 't', log: () => {}, store: c.store, manager: c.manager } as unknown as Deps)
  const open = async (after: number) => {
    const res = await app.request(`/sessions/${S}/events?after=${after}`, { headers: { authorization: `Bearer ${cfg.token}` } })
    return res.body!.pipeThrough(new TextDecoderStream()).getReader()
  }
  c.store.append(S, 'session.status', { status: 'running' })
  const slow = await open(0)
  const first = (await slow.read()).value!
  await new Promise((resolve) => setImmediate(resolve))
  for (let i = 0; i < 10_050; i++) c.store.append(S, 'session.status', { status: 'idle' })
  let text = first
  for (;;) {
    const { done, value } = await slow.read()
    if (done) break
    text += value
  }
  const seqs = [...text.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]))
  assert.ok(seqs.length < 100)
  const next = await open(seqs.at(-1)!)
  assert.match((await next.read()).value!, new RegExp(`^id: ${seqs.at(-1)! + 1}$`, 'm'))
  await next.cancel()
})

test('a second Stop starts no timer of its own, and each Stop drops the open Allows', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const c = chat()
  const dropped: string[] = []
  c.manager.cfg = { ...cfg, mcpProxy: { dropApprovals: (id: string) => dropped.push(id) } }
  Object.assign(c.live, { interruptTimer: null })
  await c.manager.interrupt(S)
  const timer = () => (c.live as unknown as { interruptTimer: unknown }).interruptTimer
  const first = timer()
  assert.ok(first)
  await c.manager.interrupt(S)
  assert.equal(timer(), first)
  assert.deepEqual(dropped, [S, S])
})
