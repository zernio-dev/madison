// An organization of Anthropic can refuse a field that Claude Code sends by itself. The work that got the refusal goes once more, to a
// Claude Code that leaves the field out, and nobody else's Claude Code changes.
import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { SessionManager } from '../src/agent.ts'
import { useAnthropicKey } from '../src/anthropic-key.ts'
import type { Config } from '../src/config.ts'
import { childEnv } from '../src/guard.ts'
import { JobRunner } from '../src/jobs.ts'
import { LoginWatch, proveLogin } from '../src/login.ts'
import { featureStart, forgetRefusedFeature, noteRefusedFeature, resultError, shortTurn } from '../src/refused-feature.ts'
import { ruleDraftWriter } from '../src/rule-draft.ts'
import { claudeEvents } from '../src/runtime/claude.ts'
import { Store } from '../src/store.ts'
import { titleWriter } from '../src/titles.ts'

const VARIABLE = 'CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS'
const variableNow = () => childEnv({})[VARIABLE]
const refusal = (names: string) => `API Error: 400 The requested features are not available for HIPAA-configured organizations: ${names}.`
const REFUSED = refusal('context_management')
const cfg = {
  token: 't'.repeat(32),
  agentCwd: '/nonexistent',
  worktreesDir: '/nonexistent',
  claudeExecutable: 'claude',
  titleModel: 'small',
  agentUser: null,
  mcp: { servers: {} },
  callbackUrl: 'https://app.example/callback',
  callbackToken: 'callback-token',
  callbackApps: {},
  sessionIdleMs: 60_000,
  maxLiveSessions: 4,
  jobTimeoutMs: 60_000,
} as unknown as Config

afterEach(() => {
  forgetRefusedFeature()
  useAnthropicKey(null)
})

/** A stand-in for the SDK's `query`: an organization that refuses the field while Claude Code sends it. `tries`: the variable of each start. */
function organization(works: object, refused = REFUSED) {
  const tries: (string | undefined)[] = []
  const run = ((call: { options: { env?: Record<string, string | undefined> } }) => {
    const variable = call.options.env?.[VARIABLE]
    tries.push(variable)
    const messages = (async function* () {
      if (variable === '1') {
        yield { type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.5, ...works }
        return
      }
      yield { type: 'assistant', error: 'invalid_request', message: { content: [] } }
      yield { type: 'result', subtype: 'success', is_error: true, total_cost_usd: 0.25, result: refused }
      // The SDK ends a failed turn with an error too.
      throw new Error('Claude Code returned an error result')
    })()
    return Object.assign(messages, { mcpServerStatus: async () => [], close: () => {} })
  }) as never
  return { run, tries }
}

test('only that refusal changes how Claude Code starts, and another key starts as before', () => {
  const lines: string[] = []
  const first = featureStart()
  const note = (text: string, start = first) => noteRefusedFeature(text, start, (line) => lines.push(line))
  for (const text of ['API Error: 400 messages: bad', refusal('code_execution'), refusal('context_management, code_execution')])
    assert.equal(note(text), false, text)
  assert.equal(variableNow(), undefined)
  assert.deepEqual([note(REFUSED), note(REFUSED)], [true, true])
  assert.equal(variableNow(), '1')
  assert.equal(note(REFUSED, featureStart()), false, 'a Claude Code that left the field out already')
  assert.deepEqual(lines, ['claude: context_management was refused, left out from now on'])
  useAnthropicKey(null)
  assert.equal(variableNow(), '1', 'the same key')
  useAnthropicKey('another')
  assert.equal(variableNow(), undefined)
  // The last call of the key before is refused now: its work goes once more, and the new key works as before.
  assert.equal(note(REFUSED), true)
  assert.equal(variableNow(), undefined)
})

test('a title comes at the second try, and the next one needs no second try', async () => {
  const { run, tries } = organization({ result: 'Meta CPA jump' })
  const write = titleWriter(cfg, () => {}, run)
  assert.equal(await write('Why did the CPA jump?'), 'Meta CPA jump')
  assert.deepEqual(tries, [undefined, '1'])
  assert.equal(await write('Why did the CPA jump?'), 'Meta CPA jump')
  assert.deepEqual(tries, [undefined, '1', '1'])
})

test('the second try works with the options of that moment, so with the key that Madison has by then', async () => {
  const { run } = organization({ result: 'Done' })
  const asked: string[] = []
  const options = () => {
    asked.push(`try ${asked.length + 1}`)
    return { env: childEnv({}) }
  }
  for await (const m of shortTurn(run, { prompt: 'Hi', options }, () => {})) if (m.type === 'result') asked.push(resultError(m) || 'works')
  assert.deepEqual(asked, ['try 1', 'try 2', 'works'])
})

test('a title that is refused for another reason is not tried again', async () => {
  const { run, tries } = organization({}, refusal('code_execution'))
  await assert.rejects(titleWriter(cfg, () => {}, run)('Why did the CPA jump?'), /the title call failed/)
  assert.deepEqual(tries, [undefined])
})

test('the test call of a login: the organization refuses a feature only to a login that it accepted, so there is no second call', async () => {
  const { run, tries } = organization({})
  assert.equal(await proveLogin(cfg, () => {}, run), 'works')
  assert.deepEqual(tries, [undefined])
  assert.equal(variableNow(), '1')
  // Known now, and refused all the same: the login is still a good one.
  assert.equal(await proveLogin(cfg, () => {}, run), 'works')
})

test('the test call of a login that does not work here yet changes nothing for the one that does', async () => {
  assert.equal(await proveLogin(cfg, () => {}, organization({}).run, 'subscription'), 'works')
  assert.equal(variableNow(), undefined)
})

test('after a new sign-in Claude Code starts as before', async () => {
  noteRefusedFeature(REFUSED, featureStart(), () => {})
  const watch = new LoginWatch({ status: async () => ({ state: 'in', method: 'oauth_token' }), prove: async () => 'works', log: () => {} })
  await watch.prove()
  assert.equal(variableNow(), undefined)
})

test('a draft of a rule comes at the second try', async () => {
  const { run, tries } = organization({ structured_output: { rule: null, problem: 'Say which number.' } })
  const answer = await ruleDraftWriter(
    cfg,
    () => {},
    null,
    run,
  )({ text: 'Tell me about spend', userEmail: 'a@example.com', customerId: 'act_1', context: {} })
  assert.deepEqual(answer, { rule: null, problem: 'Say which number.' })
  assert.deepEqual(tries, [undefined, '1'])
})

/** Runs one job to its end. */
async function job(run: never) {
  const store = new Store(':memory:')
  const id = 'f'.repeat(24)
  store.insertJob({ id, kind: 'keyword-audit', params: {} })
  let slot: Promise<void> | undefined
  const manager = { withSlot: (work: () => Promise<void>) => void (slot = work()) }
  const input = { audit: { id: 'a'.repeat(24) }, campaigns: [], items: [] }
  const fetches = (async () => Response.json(input)) as never
  new JobRunner(store, manager as never, { notifyJob: async () => {} } as never, cfg, () => {}, fetches, null, run).enqueue(id)
  await slot
  return store.getJob(id)!
}

test('a job goes once more and gives its result, and one that is refused for more features says what to do', async () => {
  const structured_output = { summary: 'Nothing worth an ad.', lostAmount: null, items: [], proposals: [], notes: [] }
  const good = organization({ structured_output })
  const done = await job(good.run)
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error))
  assert.deepEqual(done.result, structured_output)
  assert.deepEqual(good.tries, [undefined, '1'])
  assert.equal(done.costUsd, 0.75, 'what both cost')

  forgetRefusedFeature()
  const bad = organization({ structured_output }, refusal('context_management, code_execution'))
  const failed = await job(bad.run)
  assert.equal(failed.status, 'failed')
  assert.match(
    failed.error!.message,
    /^Your Anthropic organization does not allow a feature that Madison needs\. The owner can use a key of/,
  )
  assert.equal(bad.tries.length, 1)
})

const S = 'a'.repeat(24)
/** The process is ready a moment after its start, and gets the message then. */
const sent = () => new Promise((resolve) => setTimeout(resolve, 5))
const MESSAGE = { text: 'How are my ads?', images: [] }
/** A chat whose process starts are kept; what the running process says comes from the test. `earlier`: where the conversation stands. */
function chat(earlier: { sdkSessionId: string; uuid: string } | null = null) {
  const store = new Store(':memory:')
  store.createSession({ id: S, userEmail: 'a@example.com', permissionMode: 'default', model: null })
  if (earlier) {
    store.updateSession(S, { sdkSessionId: earlier.sdkSessionId })
    store.setChainPoint(S, earlier)
  }
  const manager = new SessionManager(store, cfg, () => {}) as any
  /** `from`: the conversation that the process goes on from, and the entry in it. */
  const starts: { live: any; sent: unknown[]; closed: boolean; from: unknown[] }[] = []
  manager.createLive = (session: { sdkSessionId: string | null }) => {
    const start = { live: null as any, sent: [] as unknown[], closed: false, from: [session.sdkSessionId, store.getResumeAt(S)] }
    const proc = {
      send: (message: unknown) => start.sent.push(message),
      close: () => void (start.closed = true),
      mcpServerStatus: async () => [],
      interrupt: async () => {},
      // It says nothing by itself, and does not end.
      [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }),
    }
    start.live = manager.startLive(session, proc, cfg.agentCwd, () => {}, [], start.from[1] !== null, 'claude', '')
    starts.push(start)
    return start.live
  }
  const says = (message: object) => {
    const base = { parent_tool_use_id: null, session_id: 's', uuid: 'u1' }
    for (const event of claudeEvents({ ...base, ...message } as any)) manager.onEvent(starts.at(-1)!.live, event)
  }
  const result = (more: object) => says({ type: 'result', subtype: 'success', num_turns: 1, duration_ms: 5, total_cost_usd: 0, ...more })
  return {
    store,
    manager,
    starts,
    /** As the app's route does it: the message is stored with the place that it goes on from. */
    submit: async () => {
      store.recordMessage(
        S,
        `message-${starts.length}`,
        store.append(S, 'user.message', { text: MESSAGE.text }).seq,
        store.getChainPoint(S),
      )
      store.forgetChainPoint(S)
      manager.submit(S, MESSAGE)
      await sent()
    },
    begins: (session_id: string) =>
      says({ type: 'system', subtype: 'init', session_id, model: 'claude', permissionMode: 'default', tools: [], mcp_servers: [] }),
    refuses: (text: string) => {
      says({ type: 'assistant', error: 'invalid_request', message: { id: 'm1', model: '<synthetic>', content: [{ type: 'text', text }] } })
      result({ is_error: true, result: text })
    },
    answers: (text: string) => says({ type: 'assistant', message: { id: 'm2', model: 'claude', content: [{ type: 'text', text }] } }),
    ends: () => result({ is_error: false, result: 'x' }),
    lastError: () => (store.eventsAfter(S, 0).findLast((e) => e.type === 'error')!.payload as { message: string }).message,
    kinds: () =>
      store
        .eventsAfter(S, 0)
        .map((e) => e.type)
        .filter((type) => ['assistant.message', 'error', 'turn.completed'].includes(type)),
  }
}

test('a chat sends the same message to a new process, and the person sees one turn with its answer', async () => {
  const c = chat()
  await c.submit()
  c.begins('refused-1')
  c.refuses(REFUSED)
  await sent()
  assert.deepEqual(
    c.starts.map(({ sent, closed, live }) => [sent, closed, live.feature.without]),
    [
      [[MESSAGE], true, false],
      [[MESSAGE], false, true],
    ],
  )
  assert.equal(c.store.getSession(S)!.status, 'running')
  c.answers('Fine.')
  c.ends()
  assert.deepEqual(c.kinds(), ['assistant.message', 'turn.completed'])
  assert.equal(c.store.getSession(S)!.status, 'idle')
})

test('the new process goes on from before the message, so the conversation has it once', async () => {
  const EARLIER = { sdkSessionId: 'conversation-1', uuid: 'entry-9' }
  for (const [earlier, from] of [
    [null, [null, null]],
    [EARLIER, [EARLIER.sdkSessionId, EARLIER.uuid]],
  ] as const) {
    forgetRefusedFeature()
    const c = chat(earlier)
    await c.submit()
    c.begins('refused-1')
    c.refuses(REFUSED)
    assert.deepEqual(c.starts[1]!.from, from)
    // It does not start: nobody edited a message, so nothing is said of an edit.
    c.refuses('No answer.')
    assert.deepEqual(c.kinds(), ['error', 'turn.completed'])
  }
})

test('a chat tries once: not after a part of the answer, not after Stop, not for another feature, and not a second time', async () => {
  const cases: [string, (c: ReturnType<typeof chat>) => void, number, RegExp?][] = [
    ['after a part of the answer', (c) => (c.answers('First,'), c.refuses(REFUSED)), 1, / Try again\./],
    ['after Stop', (c) => ((c.starts[0]!.live.interrupted = true), c.refuses(REFUSED)), 1],
    ['another feature', (c) => c.refuses(refusal('code_execution')), 1],
    ['refused again', (c) => (c.refuses(REFUSED), c.refuses(REFUSED)), 2],
  ]
  for (const [name, happens, starts, words] of cases) {
    forgetRefusedFeature()
    const c = chat()
    await c.submit()
    happens(c)
    assert.equal(c.starts.length, starts, name)
    assert.equal(c.kinds().at(-1), 'turn.completed', name)
    assert.equal(c.store.getSession(S)!.status, 'idle', name)
    if (words) assert.match(c.lastError(), words, name)
  }
})

test('a second process that does not start ends the turn with words that say what to do', async () => {
  const c = chat()
  await c.submit()
  c.manager.createLive = () => {
    throw new Error('no program')
  }
  c.refuses(REFUSED)
  assert.deepEqual(c.kinds(), ['error', 'turn.completed'])
  assert.match(c.lastError(), /^Madison could not start this answer\. Send your message again\./)
  assert.equal(c.store.getSession(S)!.status, 'idle')
})
