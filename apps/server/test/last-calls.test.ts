// What the service says of the last call with each API key: a word in the log and a sign in GET /health, from each place that calls a model.
// Every refusal here is made up, and holds a part of a made-up key: it must be in no line of the log and in no answer.
import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import type { ModelProviderName } from '@madison/errors'
import { SessionManager } from '../src/agent.ts'
import { anthropicKeyInUse, useAnthropicKey, useOwnLogin } from '../src/anthropic-key.ts'
import { createApp, type Deps } from '../src/app.ts'
import type { Config } from '../src/config.ts'
import { JobRunner } from '../src/jobs.ts'
import { LastCalls } from '../src/last-calls.ts'
import { proveLogin } from '../src/login.ts'
import { McpProxy } from '../src/mcp-proxy.ts'
import { ruleDraftWriter } from '../src/rule-draft.ts'
import { claudeEvents } from '../src/runtime/claude.ts'
import { CodexServer } from '../src/runtime/codex.ts'
import { GeminiHost } from '../src/runtime/gemini.ts'
import { Store } from '../src/store.ts'
import { SubagentTracker } from '../src/subagents.ts'
import { titleWriter } from '../src/titles.ts'
import { keepOutOfLog } from '../src/runtime/program-lines.ts'
import { FakeAcpAgent, text } from './gemini-fake-acp.ts'

/** What a provider repeats of a key. */
const PART = 'made-up***TAIL9'
const KEY = 'made-up-key-0123456789-TAIL9'
const SAID = 'the words of the provider'
const REFUSED: Record<ModelProviderName, string> = {
  claude: `Failed to authenticate. API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key ${PART} ${SAID}"}}`,
  codex: `unexpected status 401 Unauthorized: Incorrect API key provided: ${PART}. ${SAID}, url: http://127.0.0.1:1/v1/responses`,
  gemini: `API key not valid. Please pass a valid API key. ${PART} ${SAID} {"code":400,"status":"INVALID_ARGUMENT","reasons":["API_KEY_INVALID"]}`,
  openrouter: `unexpected status 401 Unauthorized: User not found. ${PART} ${SAID}, url: http://127.0.0.1:1/api/v1/responses`,
}
const NO_CREDIT = `Credit balance is too low ${SAID}`
const BUSY = 'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}'

const S = 'a'.repeat(24)
const cfg = {
  token: 't'.repeat(32),
  agentCwd: mkdtempSync(join(tmpdir(), 'madison-last-calls-')),
  worktreesDir: '/nonexistent',
  claudeExecutable: '/bin/claude',
  titleModel: 'small',
  jobModel: null,
  mcp: { servers: {}, own: {} },
  sessionIdleMs: 60_000,
  maxLiveSessions: 4,
  jobTimeoutMs: 60_000,
  callbackApps: {},
  callbackUrl: 'https://app.test',
  callbackToken: 'tok',
} as unknown as Config

/** The service's own part, with a key of each provider, and all that it says. */
function service() {
  const keys: Record<ModelProviderName, string | null> = { claude: KEY, codex: KEY, gemini: KEY, openrouter: KEY }
  const said: string[] = []
  const log = (line: string) => void said.push(line)
  const calls = new LastCalls((provider) => keys[provider], log)
  return {
    keys,
    said,
    log,
    calls,
    /** The answer to the web app, after a look for the key and the provider's words in it and in all else that was said. */
    async health(...more: unknown[]) {
      const app = createApp({
        cfg,
        version: 't',
        log,
        store: null,
        manager: { liveCount: 0, queuedTurns: 0 },
        lastCalls: calls,
      } as unknown as Deps)
      const body = (await (await app.request('/health')).json()) as { lastCall: unknown }
      const all = [...said, JSON.stringify(body), JSON.stringify(more)].join('\n')
      for (const never of [KEY, PART, 'TAIL9', SAID]) assert.ok(!all.includes(never), `${never} in ${all}`)
      return body.lastCall
    },
  }
}

afterEach(() => {
  useAnthropicKey(null)
  useOwnLogin(false)
})

// ---- the note itself

test('a refused call is a sign until the next call that is good; the log has one word for it, once', async () => {
  const s = service()
  for (let i = 0; i < 2; i++) s.calls.start('claude').failed({ text: REFUSED.claude })
  assert.deepEqual(await s.health(), { claude: 'refused' })
  s.calls.start('claude').failed({ text: NO_CREDIT })
  assert.deepEqual(await s.health(), { claude: 'credit' })
  s.calls.start('claude').worked()
  s.calls.start('claude').worked()
  assert.deepEqual(await s.health(), {})
  assert.deepEqual(s.said, [
    'last call of claude: the key was refused: invalid',
    'last call of claude: no credit left',
    'last call of claude: the key was taken again',
  ])
})

test('the whole note is a digest of the key and the word', () => {
  const s = service()
  s.calls.start('gemini').failed({ text: REFUSED.gemini })
  const [[provider, note]] = [...(s.calls as any).notTaken] as [[string, Record<string, string>]]
  assert.equal(provider, 'gemini')
  assert.deepEqual(Object.keys(note).sort(), ['key', 'word'])
  assert.match(note.key!, /^[0-9a-f]{64}$/)
  assert.equal(note.word, 'invalid')
})

test('a late answer to an earlier key says nothing of the key in use', async () => {
  const s = service()
  const late = s.calls.start('claude')
  s.keys.claude = 'another-key'
  late.failed({ text: REFUSED.claude })
  assert.deepEqual(await s.health(), {})
  // Nor does a good one clear the refusal of the new key.
  const early = s.calls.start('claude')
  s.keys.claude = 'a-third-key'
  s.calls.start('claude').failed({ text: REFUSED.claude })
  early.worked()
  assert.deepEqual(await s.health(), { claude: 'refused' })
})

test('a new key has no sign, and an install with no API key never has one', async () => {
  const s = service()
  s.calls.start('codex').failed({ text: REFUSED.codex })
  assert.deepEqual(await s.health(), { codex: 'refused' })
  s.keys.codex = 'another-key'
  assert.deepEqual(await s.health(), {})
  s.keys.codex = null
  s.calls.start('codex').failed({ text: REFUSED.codex })
  assert.deepEqual(await s.health(), {})
})

test('a refusal does not come back with an old key, and each good call with the key in use is told on', () => {
  const s = service()
  const told: string[] = []
  s.calls.onWorked = (provider) => void told.push(provider)
  s.calls.start('claude').failed({ text: REFUSED.claude })
  s.keys.claude = 'made-up-newer-key'
  assert.deepEqual(s.calls.report(), {})
  s.keys.claude = KEY
  assert.deepEqual(s.calls.report(), {})
  const late = s.calls.start('codex')
  s.calls.start('claude').worked()
  s.keys.codex = null
  late.worked()
  assert.deepEqual(told, ['claude'])
})

test('two people at once: the answer that comes last counts', async () => {
  const s = service()
  const [one, two] = [s.calls.start('claude'), s.calls.start('claude')]
  two.failed({ text: REFUSED.claude })
  one.worked()
  assert.deepEqual(await s.health(), {})
})

test('the key in use: the one of the settings, else the typed one, and none for a login, a token or a cloud', () => {
  useAnthropicKey('typed-key')
  assert.equal(anthropicKeyInUse({}), 'typed-key')
  assert.equal(anthropicKeyInUse({ ANTHROPIC_API_KEY: ' set-key ' }), 'set-key')
  assert.equal(anthropicKeyInUse({ ANTHROPIC_API_KEY: 'set-key', CLAUDE_CODE_OAUTH_TOKEN: 'x' }), 'set-key')
  assert.equal(anthropicKeyInUse({ CLAUDE_CODE_OAUTH_TOKEN: 'x' }), null)
  assert.equal(anthropicKeyInUse({ ANTHROPIC_API_KEY: 'set-key', ANTHROPIC_AUTH_TOKEN: 'x' }), null)
  assert.equal(anthropicKeyInUse({ ANTHROPIC_API_KEY: 'set-key', CLAUDE_CODE_USE_BEDROCK: '1' }), null)
  useOwnLogin(true)
  assert.equal(anthropicKeyInUse({ ANTHROPIC_API_KEY: 'set-key' }), null)
})

// ---- chats

/** A chat with a turn that runs. `ends`: its result, as the program gives it. */
function chat(s: ReturnType<typeof service>, runtime: ModelProviderName) {
  const store = new Store(':memory:')
  store.createSession({ id: S, userEmail: 'a@example.com', permissionMode: 'default', model: null })
  const manager = new SessionManager(store, cfg, s.log) as any
  manager.lastCalls = s.calls
  const live = {
    sessionId: S,
    runtime,
    cwd: cfg.agentCwd,
    turnActive: false,
    interrupted: false,
    ready: Promise.resolve(),
    subagents: new SubagentTracker(),
    proc: { send() {}, close() {}, mcpServerStatus: async () => [], interrupt: async () => {} },
  } as any
  manager.live.set(S, live)
  manager.beginTurn(live, { text: 'hello', images: [] })
  const ends = (error: string | null, more: Record<string, unknown> = {}) =>
    manager.onEvent(live, {
      type: 'result',
      result: {
        ok: error === null,
        text: error === null ? 'Hi' : null,
        error,
        numTurns: 1,
        durationMs: 5,
        totalCostUsd: 0,
        usage: { inputTokens: 0, outputTokens: 0 },
        ...more,
      },
    })
  return { manager, live, ends, events: () => store.eventsAfter(S, 0) }
}
const refusedLogin = { type: 'assistant', messageId: 'm', content: [], chainPoint: { sdkSessionId: 's', uuid: 'u' }, loginRefused: true }

for (const runtime of ['claude', 'codex', 'gemini'] as const)
  test(`a chat on ${runtime}: a refused turn is a sign, the next good turn takes it away`, async () => {
    const s = service()
    const c = chat(s, runtime)
    c.manager.onEvent(c.live, refusedLogin)
    c.ends(REFUSED[runtime])
    assert.deepEqual(await s.health(c.events()), { [runtime]: 'refused' })
    chat(s, runtime).ends(null)
    assert.deepEqual(await s.health(), {})
  })

test('Claude Code: its own message of a refused login is a sign, also when its text names no reason', async () => {
  const s = service()
  const c = chat(s, 'claude')
  const message = { id: 'm1', model: '<synthetic>', content: [{ type: 'text', text: 'Please run /login' }] }
  const sdk = [
    { type: 'assistant', parent_tool_use_id: null, session_id: 's', uuid: 'u1', error: 'authentication_failed', message },
    { type: 'result', subtype: 'success', is_error: true, result: 'Please run /login', num_turns: 1, duration_ms: 5, total_cost_usd: 0 },
  ]
  for (const one of sdk) for (const event of claudeEvents(one as any)) c.manager.onEvent(c.live, event)
  assert.deepEqual(await s.health(c.events()), { claude: 'refused' })
  assert.ok(s.said.includes('last call of claude: the key was refused: other'), s.said.join('\n'))
})

test('no credit is a sign of its own, and the log has these words in place of the text of the provider', async () => {
  const s = service()
  const c = chat(s, 'claude')
  c.ends(NO_CREDIT)
  assert.deepEqual(await s.health(c.events()), { claude: 'credit' })
  assert.ok(
    s.said.some((line) => /the turn ended with an error.*no credit left/.test(line)),
    s.said.join('\n'),
  )
})

test('a turn that a person stopped, a busy provider and words of Madison leave the sign as it is', async () => {
  for (const before of [null, REFUSED.claude]) {
    const s = service()
    if (before) s.calls.start('claude').failed({ text: before })
    const sign = await s.health()
    const stopped = chat(s, 'claude')
    stopped.live.interrupted = true
    stopped.ends(before ? null : REFUSED.claude)
    const cut = chat(s, 'claude')
    cut.live.interrupted = true
    cut.manager.failTurn(cut.live, 'the agent process failed', new Error(before ? NO_CREDIT : REFUSED.claude))
    chat(s, 'claude').ends(BUSY)
    chat(s, 'claude').ends('Madison has no working login here. API key not valid', { ownWords: true })
    assert.deepEqual(await s.health(), sign)
  }
})

test('an agent program that fails with the refusal is a sign too, and its log line has the word', async () => {
  const s = service()
  const c = chat(s, 'gemini')
  c.manager.failTurn(c.live, 'the agent process failed', new Error(REFUSED.gemini))
  assert.deepEqual(await s.health(c.events()), { gemini: 'refused' })
  assert.ok(
    s.said.some((line) => /the agent process failed.*the key was refused: invalid/.test(line)),
    s.said.join('\n'),
  )
  const rewound = chat(s, 'gemini')
  rewound.live.rewinding = true
  rewound.ends(REFUSED.gemini)
  await s.health(rewound.events())
})

// ---- jobs, titles, rule drafts and the check of the login

const AUDIT = { audit: { id: 'a'.repeat(24) }, campaigns: [], items: [] }
const DONE = { summary: 'Nothing worth an ad.', lostAmount: null, items: [], proposals: [], notes: [] }

const claudeRun = (...messages: Record<string, unknown>[]) =>
  (() =>
    Object.assign(
      (async function* () {
        yield* messages
      })(),
      { mcpServerStatus: async () => [], close: () => {} },
    )) as never
const claudeFails = (result: string) => claudeRun({ type: 'result', subtype: 'success', is_error: true, result })
/** The time runs out, and then the refusal comes. */
const claudeTooLate = ((given: { options: { abortController: AbortController } }) => {
  given.options.abortController.abort()
  return (claudeFails(REFUSED.claude) as () => unknown)()
}) as never
const claudeAnswers = (more: Record<string, unknown>) => claudeRun({ type: 'result', subtype: 'success', is_error: false, ...more })

/** A Codex whose turn ends with this error, or with this answer. */
function codex(end: { error: string } | { answer: string }, company: 'codex' | 'openrouter' = 'codex') {
  let notify: (n: unknown) => void = () => {}
  const ended = () => {
    if ('answer' in end) notify({ method: 'item/completed', params: { item: { type: 'agentMessage', text: end.answer } } })
    const error = 'error' in end ? { message: end.error, codexErrorInfo: 'unauthorized' } : undefined
    notify({ method: 'turn/completed', params: { turn: { status: error ? 'failed' : 'completed', error } } })
  }
  const request = async (method: string) => {
    if (method === 'turn/start') setImmediate(ended)
    return method === 'thread/start' ? { thread: { id: 'th' }, model: 'm' } : { turn: { id: 'tu' } }
  }
  return {
    company,
    opts: { model: 'm', proxy: { unbindThread() {} } },
    configFor: () => ({}),
    runs: CodexServer.prototype.runs,
    bind() {},
    connection: async () => ({ rpc: { request }, key: 'k', generation: 1 }),
    register: (_id: string, _generation: number, thread: { notify: typeof notify }) => (notify = thread.notify),
    unregister() {},
    opened() {},
  } as never
}
function gemini(s: ReturnType<typeof service>, end: { error: string } | { answer: string }): GeminiHost {
  const agent = new FakeAcpAgent()
  agent.prompts = [
    'error' in end ? [{ error: { code: 500, message: end.error } }] : [text(end.answer), { end: { stopReason: 'end_turn' } }],
  ]
  return new GeminiHost({
    command: 'gemini',
    root: mkdtempSync(join(tmpdir(), 'madison-last-calls-gemini-')),
    model: 'gemini-fake',
    servers: [],
    instructions: 'You are Madison.',
    apiKey: () => s.keys.gemini,
    log: s.log,
    spawn: agent.spawn,
  })
}

async function job(
  s: ReturnType<typeof service>,
  { on = {}, run }: { on?: { codexServer?: unknown; geminiHost?: GeminiHost }; run?: never } = {},
) {
  const store = new Store(':memory:')
  store.insertJob({ id: S, kind: 'keyword-audit', params: {} })
  let slot: Promise<void> | undefined
  const manager = {
    codexServer: null,
    geminiHost: null,
    ...on,
    lastCalls: s.calls,
    codexRefused() {},
    codexWorked() {},
    codexAccessId: () => null,
    codexAccessKind: () => 'key',
    brainFolder: (dir: string, writable: boolean) => ({ dir, files: {}, writable }),
    setJobFolder() {},
    withSlot: (go: () => Promise<void>) => void (slot = go()),
  }
  const mcpProxy = new McpProxy({}, 'http://127.0.0.1:1')
  mcpProxy.setHost({ chat: () => null, folder: () => null, ask: async () => ({ allow: true }) } as never)
  const settings = { ...cfg, mcpProxy } as unknown as Config
  const input = (async () => Response.json(AUDIT)) as unknown as typeof fetch
  new JobRunner(store, manager as never, { notifyJob: async () => {} } as never, settings, s.log, input, null, run).enqueue(S)
  await slot
  return store.getJob(S)!
}

test('a job on Claude: refused is a sign, the job says it in the words it had, and the next good job takes it away', async () => {
  const s = service()
  const failed = await job(s, { run: claudeFails(REFUSED.claude) })
  assert.deepEqual(await s.health(failed), { claude: 'refused' })
  assert.match(failed.error!.message, /^Anthropic refused the key that Madison uses\./)
  assert.ok(
    s.said.some((line) => /failed \(internal\).*agent run failed: the key was refused: invalid/.test(line)),
    s.said.join('\n'),
  )
  const done = await job(s, { run: claudeAnswers({ structured_output: DONE, total_cost_usd: 0.1 }) })
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error))
  assert.deepEqual(await s.health(), {})
})

test('a job on Claude that fails with no words: the log says so', async () => {
  const noWords = { type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['', ' '] }
  for (const run of [claudeFails(''), claudeFails(' \n'), claudeRun(noWords)]) {
    const s = service()
    assert.equal((await job(s, { run })).status, 'failed')
    const lines = s.said.filter((line) => line.includes('failed (internal)'))
    assert.equal(lines.length, 1, s.said.join('\n'))
    assert.match(lines[0]!, /agent run failed: the program gave no reason/)
  }
})

test('a job and a title that ran out of time give no sign', async () => {
  const s = service()
  const late = await job(s, { run: claudeTooLate })
  assert.notEqual(late.status, 'succeeded')
  await assert.rejects(titleWriter(cfg, s.log, claudeTooLate, null, null, s.calls)('hello'))
  assert.deepEqual(await s.health(), {})
})

test('a job on Claude whose login message is refused', async () => {
  const s = service()
  const message = { content: [{ type: 'text', text: `Invalid API key ${PART}` }] }
  const failed = await job(s, { run: claudeRun({ type: 'assistant', error: 'authentication_failed', message }) })
  assert.deepEqual(await s.health(failed), { claude: 'refused' })
})

test('a job on Codex, on OpenRouter and on Gemini: refused, then good', async () => {
  const answer = JSON.stringify(DONE)
  const s = service()
  const onCodex = await job(s, { on: { codexServer: codex({ error: REFUSED.codex }) } })
  assert.deepEqual(await s.health(onCodex), { codex: 'refused' })
  const good = await job(s, { on: { codexServer: codex({ answer }) } })
  assert.equal(good.status, 'succeeded', JSON.stringify(good.error))
  assert.deepEqual(await s.health(), {})
  const onOpenRouter = await job(s, { on: { codexServer: codex({ error: REFUSED.openrouter }, 'openrouter') } })
  assert.match(onOpenRouter.error!.message, /^OpenRouter refused the key/)
  assert.deepEqual(await s.health(onOpenRouter), { openrouter: 'refused' })
  await job(s, { on: { codexServer: codex({ answer }, 'openrouter') } })
  assert.deepEqual(await s.health(), {})
  const onGemini = await job(s, { on: { geminiHost: gemini(s, { error: REFUSED.gemini }) } })
  assert.deepEqual(await s.health(onGemini), { gemini: 'refused' })
  const better = await job(s, { on: { geminiHost: gemini(s, { answer }) } })
  assert.equal(better.status, 'succeeded', JSON.stringify(better.error))
  assert.deepEqual(await s.health(), {})
})

test('a title and a rule draft on each provider: refused, then good', async () => {
  const draft = { rule: null, problem: 'Name one number to watch.' }
  const request = { text: 'x', userEmail: 'p@example.test', customerId: 'act_1', context: { platform: 'meta' } } as never
  for (const provider of ['claude', 'codex', 'gemini', 'openrouter'] as const) {
    const s = service()
    const error = REFUSED[provider]
    const title = (end: { error: string } | { answer: string }) =>
      titleWriter(
        cfg,
        s.log,
        'error' in end ? claudeFails(end.error) : claudeAnswers({ result: end.answer }),
        provider === 'codex' || provider === 'openrouter' ? codex(end, provider) : null,
        provider === 'gemini' ? gemini(s, end) : null,
        s.calls,
      )('hello')
    const rule = (end: { error: string } | { answer: string }) =>
      ruleDraftWriter(
        cfg,
        s.log,
        null,
        'error' in end ? claudeFails(end.error) : claudeAnswers({ result: '', structured_output: JSON.parse(end.answer) }),
        provider === 'codex' || provider === 'openrouter' ? codex(end, provider) : null,
        null,
        provider === 'gemini' ? gemini(s, end) : null,
        s.calls,
      )(request)
    for (const [write, answer] of [
      [title, 'Spend by campaign'],
      [rule, JSON.stringify(draft)],
    ] as const) {
      await assert.rejects(write({ error }))
      assert.deepEqual(await s.health(), { [provider]: 'refused' }, `${provider} ${write.name}`)
      await write({ answer })
      assert.deepEqual(await s.health(), {}, `${provider} ${write.name}`)
    }
  }
})

test('a title and the login check: a refused login is a sign, also when its text names no reason', async () => {
  const text = 'Please run /login'
  const refused = claudeRun(
    { type: 'assistant', error: 'authentication_failed', message: { content: [{ type: 'text', text }] } },
    { type: 'result', subtype: 'success', is_error: true, result: text },
  )
  const ofTitle = service()
  await assert.rejects(titleWriter(cfg, ofTitle.log, refused, null, null, ofTitle.calls)('hello'))
  assert.deepEqual(await ofTitle.health(), { claude: 'refused' })
  const ofCheck = service()
  await proveLogin(cfg, ofCheck.log, refused, undefined, ofCheck.calls)
  assert.deepEqual(await ofCheck.health(), { claude: 'refused' })
})

test('the short message of the login check counts for the key, and that of the subscription does not', async () => {
  const s = service()
  await proveLogin(cfg, s.log, claudeFails(REFUSED.claude), 'subscription', s.calls)
  assert.deepEqual(await s.health(), {})
  await proveLogin(cfg, s.log, claudeFails(REFUSED.claude), undefined, s.calls)
  assert.deepEqual(await s.health(), { claude: 'refused' })
  await proveLogin(cfg, s.log, claudeAnswers({ result: 'OK' }), 'subscription', s.calls)
  assert.deepEqual(await s.health(), { claude: 'refused' })
  await proveLogin(cfg, s.log, claudeAnswers({ result: 'OK' }), undefined, s.calls)
  assert.deepEqual(await s.health(), {})
})

test('a job, a title, a rule draft and the login check: a known key that stands at a cut of the log leaves no part of itself there', async () => {
  // Made up, with no shape that says key.
  const key = ['mesa', 'lamp', 'river', 'cloud', 'stone', '12'].join('.')
  keepOutOfLog(key)
  const words = (count: number) => 'x '.repeat(Math.ceil(count / 2)).slice(0, count)
  const throws = (message: string) =>
    (() => {
      const failing = { next: () => Promise.reject(new Error(message)), return: async () => ({ done: true, value: undefined }) }
      return { [Symbol.asyncIterator]: () => failing, mcpServerStatus: async () => [], close: () => {} }
    }) as never
  const request = { text: 'x', userEmail: 'p@example.test', customerId: 'act_1', context: { platform: 'meta' } } as never
  const places: Record<string, (s: ReturnType<typeof service>, message: string) => Promise<unknown>> = {
    'a job whose program fails': (s, message) => job(s, { run: throws(message) }),
    'a job whose answer is an error': (s, message) => job(s, { run: claudeFails(message) }),
    'a title': (s, message) => assert.rejects(titleWriter(cfg, s.log, throws(message), null, null, s.calls)('hello')),
    'a rule draft': (s, message) => assert.rejects(ruleDraftWriter(cfg, s.log, null, throws(message), null, null, null, s.calls)(request)),
    'the login check': (s, message) => proveLogin(cfg, s.log, throws(message), undefined, s.calls),
  }
  // An answer that is not in the form that was asked for: 200 or 300 characters of it are in the log.
  const notJson = (chars: number, moved: number) => ({ answer: `${words(chars - moved)} ${key} end` })
  const drafts = (s: ReturnType<typeof service>, onCodex: never, onGemini: GeminiHost | null) =>
    assert.rejects(ruleDraftWriter(cfg, s.log, null, claudeFails('x'), onCodex, null, onGemini, s.calls)(request))
  const answers: Record<string, (s: ReturnType<typeof service>, moved: number) => Promise<unknown>> = {
    'a job on Codex': (s, moved) => job(s, { on: { codexServer: codex(notJson(200, moved)) } }),
    'a job on Gemini': (s, moved) => job(s, { on: { geminiHost: gemini(s, notJson(200, moved)) } }),
    'a rule draft on Codex': (s, moved) => drafts(s, codex(notJson(300, moved)), null),
    'a rule draft on Gemini': (s, moved) => drafts(s, null as never, gemini(s, notJson(300, moved))),
  }
  for (const [place, run] of Object.entries(answers))
    for (let moved = 0; moved <= key.length + 4; moved += 1) {
      const s = service()
      await run(s, moved)
      const said = s.said.join('\n')
      assert.match(said, /not JSON: x x x/, place)
      for (const part of [key.slice(0, 6), key.slice(-6)]) assert.ok(!said.includes(part), `${place}, moved ${moved}: ${part}`)
    }
  for (const [place, run] of Object.entries(places))
    for (let moved = 0; moved <= key.length + 4; moved += 1)
      for (const message of [
        `${words(2_000 - moved)} ${key} end`,
        // The end of the error output as the SDK gives it: the last 2,048 characters.
        `Claude Code process exited with code 1. stderr: ${`${key} ${words(2_047 - moved)}`.slice(-2_048).trim()}`,
      ]) {
        const s = service()
        await run(s, message)
        const said = s.said.join('\n')
        assert.ok(said.includes('x x x'), `${place}: ${said}`)
        for (const part of [key.slice(0, 6), key.slice(-6)]) assert.ok(!said.includes(part), `${place}, moved ${moved}: ${part}`)
      }
})
