import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ConnectorError, SessionManager } from '../src/agent.ts'
import { McpProxy } from '../src/mcp-proxy.ts'
import { ModelChoiceWatch, type Provider, RUNTIME_PROVIDERS } from '../src/model-choice.ts'
import { RuntimeSwitch } from '../src/runtime/switch.ts'
import { Store } from '../src/store.ts'

function setup(opts: { proxy?: boolean; env?: NodeJS.ProcessEnv } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'switch-'))
  const proxy = opts.proxy === false ? null : new McpProxy({}, 'http://127.0.0.1:8787')
  const cfg = { dataDir: dir, agentCwd: dir, worktreesDir: join(dir, 'wt'), callbackApps: {}, mcp: { servers: {} }, mcpProxy: proxy } as any
  const lines: string[] = []
  let model: string | null = 'gpt-page'
  const switched: Provider[] = []
  const runtimes = new RuntimeSwitch({
    env: opts.env ?? {},
    cfg,
    log: (l) => lines.push(l),
    version: 't',
    target: null,
    codexModel: () => model,
    endpoint: () => null,
    onRuntime: (p) => switched.push(p),
    waitMs: 0,
  })
  const calls: string[] = []
  const host = {
    useCodex: (c: unknown) => calls.push(`codex ${c ? 'on' : 'off'}`),
    useGemini: (g: unknown) => calls.push(`gemini ${g ? 'on' : 'off'}`),
    setNewRuntime: (p: Provider) => calls.push(`new ${p}`),
    renewProcesses: () => calls.push('renew'),
  }
  return { runtimes, host, calls, lines, cfg, switched, setModel: (m: string | null) => (model = m) }
}

test('the switch: the provider of the page starts its runtime once, new work goes to it, and a started one stays', async () => {
  const { runtimes, host, calls, lines, setModel, switched } = setup()
  runtimes.attach(host)
  assert.deepEqual(calls, ['new claude'])
  assert.equal(await runtimes.use('codex'), 'codex')
  assert.equal(runtimes.running, 'codex')
  const codex = runtimes.codex
  assert.ok(codex)
  assert.equal(codex.server.opts.model, 'gpt-page', "the page's model of Codex")
  setModel('gpt-other')
  runtimes.modelChanged()
  assert.equal(codex.server.opts.model, 'gpt-other')
  await runtimes.use('claude')
  assert.equal(runtimes.codex, codex, 'Codex stays for the chats that run on it')
  await runtimes.use('codex')
  assert.equal(runtimes.codex, codex, 'started once')
  await runtimes.use('gemini')
  assert.ok(runtimes.gemini)
  assert.deepEqual(calls, ['new claude', 'codex on', 'new codex', 'new claude', 'new codex', 'gemini on', 'new gemini'])
  assert.ok(lines.some((l) => l.startsWith('provider: gemini runs new chats')))
  // Each change of the runtime of new work, once (jobs.ts: the jobs that wait for a Claude login run on it).
  assert.deepEqual(switched, ['codex', 'claude', 'codex', 'gemini'])
  runtimes.stop()
})

test('the switch: a runtime that cannot start (no MCP proxy) leaves new work where it was', async () => {
  const { runtimes, host, calls } = setup({ proxy: false })
  runtimes.attach(host)
  await assert.rejects(runtimes.use('codex'), /MCP proxy/)
  await assert.rejects(runtimes.use('gemini'), /MCP proxy/)
  assert.equal(runtimes.running, 'claude')
  assert.equal(runtimes.codex, null)
  // The queue goes on after a failure.
  assert.equal(await runtimes.use('claude'), 'claude')
  assert.deepEqual(calls, ['new claude', 'new claude'])
  runtimes.stop()
})

test('the switch: calls run in order, so the last choice wins', async () => {
  const { runtimes, host } = setup()
  runtimes.attach(host)
  const all = [runtimes.use('codex'), runtimes.use('gemini'), runtimes.use('claude')]
  await Promise.all(all)
  assert.equal(runtimes.running, 'claude')
  runtimes.stop()
})

test('the switch: started before the chats, it hands them the runtime when they come (the startup check needs it first)', async () => {
  const { runtimes, host, calls } = setup()
  await runtimes.use('codex')
  runtimes.attach(host)
  assert.deepEqual(calls, ['codex on', 'new codex'])
  runtimes.stop()
})

test('the chats: a new chat and jobs go to the runtime of new work; a chat keeps the runtime of its conversation', async () => {
  const { runtimes, cfg } = setup()
  const manager = new SessionManager(new Store(':memory:'), cfg, () => {}, {} as any)
  runtimes.attach(manager)
  const route = (sdkSessionId: string | null) => {
    const s = { sdkSessionId } as any
    return (manager as any).onCodex(s) ? 'codex' : (manager as any).onGemini(s) ? 'gemini' : 'claude'
  }
  assert.equal(route(null), 'claude')
  await runtimes.use('codex')
  assert.equal(route(null), 'codex')
  assert.equal(manager.codexServer, runtimes.codex!.server, 'jobs, titles and drafts on Codex')
  assert.equal(route('claude-session-1'), 'claude', 'a Claude chat stays on Claude')
  await runtimes.use('gemini')
  assert.equal(route(null), 'gemini')
  assert.equal(manager.codexServer, null, 'no Codex jobs while Gemini is chosen')
  assert.equal(route('codex:th-1'), 'codex', 'a Codex chat stays on Codex')
  await runtimes.use('claude')
  assert.equal(route(null), 'claude')
  assert.equal(route('codex:th-1'), 'codex')
  assert.equal(manager.codexServer, null)
  manager.shutdown()
  runtimes.stop()
})

test('the watch and the switch as main.ts joins them: leaving Codex keeps its model and its endpoint for its chats', async () => {
  const { runtimes, host } = setup()
  let answer: unknown = { choice: { provider: 'codex', model: 'gpt-x', endpointUrl: 'https://gw.example/v1' } }
  const env: NodeJS.ProcessEnv = {}
  const watch: ModelChoiceWatch = new ModelChoiceWatch({
    target: { baseUrl: 'https://app.test', token: 'cb' } as never,
    cfg: { defaultModel: null, jobModel: null },
    log: () => {},
    env,
    fetchImpl: (async () => Response.json(answer)) as typeof fetch,
    available: RUNTIME_PROVIDERS,
    runningNow: () => runtimes.running,
    onProvider: (p) => void runtimes.use(p).catch(() => watch.failed()),
    onChange: () => runtimes.modelChanged(),
  })
  ;(runtimes as any).opts.codexModel = () => env.CODEX_MODEL?.trim() || watch.appModel('codex')
  runtimes.attach(host)
  await watch.ask()
  await (runtimes as any).last
  assert.equal(runtimes.running, 'codex')
  const server = runtimes.codex!.server
  assert.equal(server.opts.model, 'gpt-x')
  for (const choice of [
    { provider: 'claude', model: 'claude-opus-4-1', endpointUrl: null },
    { provider: 'gemini', model: 'gemini-2.5-flash', endpointUrl: null },
  ]) {
    answer = { choice }
    await watch.ask()
    await (runtimes as any).last
    assert.equal(runtimes.running, choice.provider)
    assert.equal(server.opts.model, 'gpt-x', 'a model of another provider never goes to Codex')
    assert.equal(watch.endpointUrl(), 'https://gw.example/v1', 'the Codex chats keep their endpoint')
  }
  // Codex chosen again, with no endpoint now: the person chose OpenAI itself.
  answer = { choice: { provider: 'codex', model: null, endpointUrl: null } }
  await watch.ask()
  await (runtimes as any).last
  assert.equal(watch.endpointUrl(), null)
  assert.equal(server.opts.model, null)
  watch.stop()
  runtimes.stop()
})

test('the switch: a runtime that failed to start is reported, and the next choice of it tries again', async () => {
  const { runtimes, host } = setup({ proxy: false })
  let answer: unknown = { choice: { provider: 'codex', model: null, endpointUrl: null } }
  const tried: Provider[] = []
  const watch: ModelChoiceWatch = new ModelChoiceWatch({
    target: { baseUrl: 'https://app.test', token: 'cb' } as never,
    cfg: { defaultModel: null, jobModel: null },
    log: () => {},
    env: {},
    fetchImpl: (async () => Response.json(answer)) as typeof fetch,
    available: RUNTIME_PROVIDERS,
    runningNow: () => runtimes.running,
    onProvider: (p) => {
      tried.push(p)
      void runtimes.use(p).catch(() => watch.failed())
    },
  })
  runtimes.attach(host)
  await watch.ask()
  await (runtimes as any).last
  await new Promise((r) => setImmediate(r))
  assert.equal(watch.report().chosen, 'codex')
  assert.equal(watch.report().running, 'claude', '/health says what runs')
  assert.equal(
    watch.report().startFailed,
    'OpenAI (Codex) did not pass its start check, so Madison keeps Claude. Madison tries it again by itself; the service log says why.',
  )
  answer = { choice: { provider: 'claude', model: null, endpointUrl: null } }
  await watch.ask()
  assert.equal(watch.report().startFailed, null, 'a new choice clears it')
  answer = { choice: { provider: 'codex', model: null, endpointUrl: null } }
  await watch.ask()
  assert.deepEqual(tried, ['codex', 'claude', 'codex'], 'Claude chosen, then Codex tried again')
  watch.stop()
  runtimes.stop()
})

test('the switch: Codex or Gemini takes new work only after its check passes; a failed check is tried again at the next choice', async () => {
  const { runtimes, host, calls } = setup()
  let ok = false
  const checks: string[] = []
  ;(runtimes as any).opts.check = async (p: string) => {
    checks.push(p)
    if (!ok) throw new Error('spawn codex ENOENT')
  }
  runtimes.attach(host)
  await assert.rejects(runtimes.use('codex'), /ENOENT/)
  assert.equal(runtimes.running, 'claude')
  assert.equal(runtimes.codex, null, 'closed: the next choice starts a new one')
  assert.deepEqual(calls.slice(-2), ['codex on', 'codex off'])
  assert.equal(runtimes.isUp('codex'), false, '/health has no codexKey for it')
  assert.ok(!calls.includes('new codex'), 'no new work went to it')
  ok = true
  assert.equal(await runtimes.use('codex'), 'codex')
  assert.equal(runtimes.isUp('codex'), true)
  await runtimes.use('claude')
  await runtimes.use('codex')
  assert.deepEqual(checks, ['codex', 'codex'], 'checked until it passed, then not again')
  runtimes.stop()
})

test('the switch: a check that never answers fails after its time limit, and later choices go on', async () => {
  const { runtimes, host, calls } = setup()
  ;(runtimes as any).opts.check = () => new Promise(() => {})
  ;(runtimes as any).opts.checkMs = 50
  runtimes.attach(host)
  const first = runtimes.use('gemini')
  const second = runtimes.use('claude')
  assert.equal(runtimes.busy, true)
  await assert.rejects(first, /the check of gemini took longer than/)
  assert.equal(await second, 'claude')
  assert.equal(runtimes.busy, false)
  assert.equal(runtimes.isUp('gemini'), false)
  // The CLI that did not answer is closed: the next choice starts a new one.
  assert.equal(runtimes.gemini, null)
  assert.deepEqual(calls.slice(-3), ['gemini on', 'gemini off', 'new claude'])
  ;(runtimes as any).opts.check = async () => {}
  assert.equal(await runtimes.use('gemini'), 'gemini')
  assert.ok(runtimes.gemini)
  // A failure with no later choice waiting: busy is false in its handler (main.ts then reports what runs).
  ;(runtimes as any).opts.check = async () => {
    throw new Error('no')
  }
  let busyInCatch: boolean | null = null
  await runtimes.use('codex').catch(() => (busyInCatch = runtimes.busy))
  assert.equal(busyInCatch, false)
  runtimes.stop()
})

test('the switch: a check that fails with a server the runtime must not have closes it too; the next choice checks a new one', async () => {
  const { runtimes, host } = setup()
  ;(runtimes as any).opts.check = async () => {
    throw new ConnectorError('claude.ai connector attached')
  }
  runtimes.attach(host)
  for (const provider of ['gemini', 'codex'] as const) {
    await assert.rejects(runtimes.use(provider), /connector attached/)
    assert.equal(runtimes[provider], null)
    assert.equal(runtimes.running, 'claude')
  }
  ;(runtimes as any).opts.check = async () => {}
  await runtimes.use('gemini')
  assert.ok(runtimes.gemini)
  runtimes.stop()
})

test('/health: running is the runtime of new work the whole time a choice starts, is checked or fails; starting names the chosen one', async () => {
  const { runtimes, host } = setup()
  let release: (() => void) | null = null
  let pass = false
  ;(runtimes as any).opts.check = () =>
    new Promise<void>((resolve, reject) => {
      release = () => (pass ? resolve() : reject(new Error('no')))
    })
  let answer: unknown = { choice: { provider: 'gemini', model: null, endpointUrl: null } }
  const tried: [Provider, boolean][] = []
  const watch: ModelChoiceWatch = new ModelChoiceWatch({
    target: { baseUrl: 'https://app.test', token: 'cb' } as never,
    cfg: { defaultModel: null, jobModel: null },
    log: () => {},
    env: {},
    fetchImpl: (async () => Response.json(answer)) as typeof fetch,
    available: RUNTIME_PROVIDERS,
    runningNow: () => runtimes.running,
    onProvider: (p, retry) => {
      tried.push([p, retry])
      if (retry && runtimes.busy) return
      if (retry) watch.retrying()
      void runtimes.use(p).catch(() => {
        if (!runtimes.busy) watch.failed()
      })
    },
  })
  runtimes.attach(host)
  const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r))
  }
  await watch.ask()
  await settle()
  // The check runs: Claude runs, Gemini starts.
  assert.equal(watch.report().running, 'claude')
  assert.equal(watch.report().starting, 'gemini')
  // A save in the page while the check runs: nothing flips, no second start.
  await watch.ask()
  assert.equal(watch.report().running, 'claude')
  assert.deepEqual(tried, [
    ['gemini', false],
    ['gemini', true],
  ])
  // The check fails: Claude still runs, and the page reads why.
  release!()
  await settle()
  assert.equal(watch.report().running, 'claude')
  assert.equal(watch.report().starting, null)
  assert.match(watch.report().startFailed!, /^Gemini did not pass its start check, so Madison keeps Claude\./)
  // The next answer tries again: while it is checked, running stays Claude, /health says it starts and keeps why it failed.
  await watch.ask()
  await settle()
  assert.equal(watch.report().running, 'claude')
  assert.equal(watch.report().starting, 'gemini')
  assert.match(watch.report().startFailed!, /^Gemini did not pass/)
  // It fails again: only why.
  release!()
  await settle()
  assert.equal(watch.report().starting, null)
  assert.match(watch.report().startFailed!, /^Gemini did not pass/)
  await watch.ask()
  await settle()
  assert.equal(watch.report().starting, 'gemini')
  // It passes now: Gemini runs.
  pass = true
  release!()
  await settle()
  assert.equal(watch.report().running, 'gemini')
  assert.equal(watch.report().starting, null)
  assert.equal(watch.report().startFailed, null)
  watch.stop()
  runtimes.stop()
})

test('/health: while Codex runs and Gemini is chosen, Codex is running and Gemini starting; a failed Gemini names Codex', async () => {
  const { runtimes, host } = setup()
  let release: ((ok: boolean) => void) | null = null
  runtimes.attach(host)
  await runtimes.use('codex')
  ;(runtimes as any).opts.check = () =>
    new Promise<void>((resolve, reject) => {
      release = (ok) => (ok ? resolve() : reject(new Error('no')))
    })
  const watch: ModelChoiceWatch = new ModelChoiceWatch({
    target: { baseUrl: 'https://app.test', token: 'cb' } as never,
    cfg: { defaultModel: null, jobModel: null },
    log: () => {},
    env: {},
    fetchImpl: (async () => Response.json({ choice: { provider: 'gemini', model: null, endpointUrl: null } })) as typeof fetch,
    available: RUNTIME_PROVIDERS,
    runningNow: () => runtimes.running,
    onProvider: (p) =>
      void runtimes.use(p).catch(() => {
        if (!runtimes.busy) watch.failed()
      }),
  })
  await watch.ask()
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r))
  assert.equal(watch.report().running, 'codex')
  assert.equal(watch.report().starting, 'gemini')
  release!(false)
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r))
  assert.equal(watch.report().running, 'codex')
  assert.match(watch.report().startFailed!, /^Gemini did not pass its start check, so Madison keeps OpenAI \(Codex\)\./)
  watch.stop()
  runtimes.stop()
})

test('/health: a new choice while a failed provider is tried again clears why it failed', async () => {
  const { runtimes, host } = setup()
  let release: (() => void) | null = null
  let pass = false
  ;(runtimes as any).opts.check = () =>
    new Promise<void>((resolve, reject) => {
      release = () => (pass ? resolve() : reject(new Error('no')))
    })
  let answer: unknown = { choice: { provider: 'gemini', model: null, endpointUrl: null } }
  const watch: ModelChoiceWatch = new ModelChoiceWatch({
    target: { baseUrl: 'https://app.test', token: 'cb' } as never,
    cfg: { defaultModel: null, jobModel: null },
    log: () => {},
    env: {},
    fetchImpl: (async () => Response.json(answer)) as typeof fetch,
    available: RUNTIME_PROVIDERS,
    runningNow: () => runtimes.running,
    onProvider: (p, retry) => {
      if (retry && runtimes.busy) return
      if (retry) watch.retrying()
      void runtimes.use(p).catch(() => {
        if (!runtimes.busy) watch.failed()
      })
    },
  })
  runtimes.attach(host)
  const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r))
  }
  await watch.ask()
  await settle()
  release!()
  await settle()
  await watch.ask()
  await settle()
  assert.equal(watch.report().starting, 'gemini')
  assert.ok(watch.report().startFailed)
  // Codex is chosen while Gemini is tried again: Codex starts, and no line names Gemini.
  answer = { choice: { provider: 'codex', model: null, endpointUrl: null } }
  await watch.ask()
  assert.equal(watch.report().running, 'claude')
  assert.equal(watch.report().starting, 'codex')
  assert.equal(watch.report().startFailed, null)
  // Gemini's try again fails while Codex waits: no line; Codex passes and runs.
  release!()
  await settle()
  assert.equal(watch.report().startFailed, null)
  pass = true
  release!()
  await settle()
  assert.equal(watch.report().running, 'codex')
  assert.equal(watch.report().starting, null)
  assert.equal(watch.report().startFailed, null)
  watch.stop()
  runtimes.stop()
})
