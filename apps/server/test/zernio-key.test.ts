import '../../../scripts/checks/test-temp.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createApp, currentAdChanges } from '../src/app.ts'
import { expectedServers, SessionManager } from '../src/agent.ts'
import type { Config } from '../src/config.ts'
import { childEnv } from '../src/guard.ts'
import { loadMcpServers } from '../src/mcp.ts'
import { McpProxy } from '../src/mcp-proxy.ts'
import { StoredZernioKey, storedZernioKey, useZernioKey } from '../src/zernio-key.ts'

const KEY = 'sk_typed_in_the_page'
const target = { baseUrl: 'http://web:3000', token: 'callback-token' }

function install() {
  const mcp = loadMcpServers(undefined, {})
  const sent: string[] = []
  const proxy = new McpProxy(mcp.servers, 'http://127.0.0.1:8787', {
    fetch: (async (_url: unknown, init: RequestInit) => {
      sent.push(new Headers(init.headers).get('authorization') ?? '')
      return new Response('{}', { headers: { 'content-type': 'application/json' } })
    }) as typeof fetch,
  })
  const cfg = {
    mcp,
    mcpProxy: proxy,
    zernioApiKey: null,
    zernioApi: 'v2',
    callbackApps: { madison: target },
    token: 't'.repeat(32),
  } as unknown as Config
  return { cfg, proxy, sent }
}

/** A web app that answers with `answer()`. */
function webApp(answer: () => Response | Error) {
  const asked: { url: string; auth: string | null }[] = []
  const fetchImpl = (async (url: string, init: RequestInit) => {
    asked.push({ url, auth: new Headers(init.headers).get('authorization') })
    const given = answer()
    if (given instanceof Error) throw given
    return given
  }) as unknown as typeof fetch
  return { asked, fetchImpl }
}

test('the typed key goes to the proxy, and the CLI gets a proxy key only', async () => {
  const { cfg, proxy, sent } = install()
  assert.ok('zernio' in cfg.mcp.skipped)
  useZernioKey(cfg, KEY, {})
  const { servers, release } = proxy.servers(cfg.mcp.servers, { kind: 'chat', sessionId: 's' })
  assert.ok(!JSON.stringify(servers).includes(KEY))
  const { headers } = servers.zernio as { headers: Record<string, string> }
  const call = () =>
    proxy.handle(
      new Request('http://127.0.0.1:8787/mcp-proxy/zernio', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }),
      'zernio',
    )
  assert.equal((await call()).status, 200)
  // A new key counts at once, also for a chat that runs.
  useZernioKey(cfg, 'sk_second', {})
  await call()
  assert.deepEqual(sent, [`Bearer ${KEY}`, 'Bearer sk_second'])
  useZernioKey(cfg, null, {})
  assert.equal((await call()).status, 404)
  assert.equal(cfg.zernioApiKey, null)
  release()
})

test('the typed key is not in the environment of this service or of the agent', () => {
  const { cfg } = install()
  useZernioKey(cfg, KEY)
  assert.ok(!JSON.stringify(process.env).includes(KEY))
  assert.ok(!JSON.stringify(childEnv()).includes(KEY))
})

test('the key is asked for with the callback token, taken once, and kept while the web app is down', async () => {
  const given: (string | null)[] = []
  const logged: string[] = []
  let answer: () => Response | Error = () => Response.json({ key: KEY })
  const { asked, fetchImpl } = webApp(() => answer())
  const stored = new StoredZernioKey({ target, use: (key) => given.push(key), log: (line) => logged.push(line), fetchImpl })
  assert.equal(await stored.ask(), true)
  assert.equal(await stored.ask(), true)
  assert.deepEqual(asked[0], { url: 'http://web:3000/api/internal/madison/zernio-key', auth: 'Bearer callback-token' })
  for (const bad of [
    () => new Error('down'),
    () => new Response('no', { status: 500 }),
    () => new Response(`{"key": "${KEY}`),
    () => Response.json({ key: 5 }),
    () => Response.json({}),
  ]) {
    answer = bad
    assert.equal(await stored.ask(), false)
  }
  assert.deepEqual(given, [KEY])
  answer = () => Response.json({ key: null })
  await stored.ask()
  assert.deepEqual(given, [KEY, null])
  assert.ok(!logged.join('\n').includes(KEY), 'never in the log')
})

test('an older answer never replaces a newer one', async () => {
  const given: (string | null)[] = []
  const waiting: ((res: Response) => void)[] = []
  const fetchImpl = (() => new Promise<Response>((resolve) => waiting.push(resolve))) as unknown as typeof fetch
  const stored = new StoredZernioKey({ target, use: (key) => given.push(key), log: () => {}, fetchImpl })
  const answers = Promise.all([stored.ask(), stored.ask()])
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(waiting.length, 1, 'the second question waits for the first answer')
  waiting[0]!(Response.json({ key: 'sk_old' }))
  while (waiting.length < 2) await new Promise((resolve) => setImmediate(resolve))
  waiting[1]!(Response.json({ key: KEY }))
  assert.deepEqual(await answers, [true, true])
  assert.deepEqual(given, ['sk_old', KEY])
})

test('a question with no answer is asked again after 5 seconds, also later, and one with an answer after 5 minutes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let up = true
  const { asked, fetchImpl } = webApp(() => (up ? Response.json({ key: KEY }) : new Error('down')))
  const stored = new StoredZernioKey({ target, use: () => {}, log: () => {}, fetchImpl })
  const after = async (ms: number) => {
    t.mock.timers.tick(ms)
    await new Promise((resolve) => setImmediate(resolve))
    return asked.length
  }
  await stored.ask()
  assert.equal(await after(299_999), 1)
  // The web app says that the key changed, and then does not answer.
  up = false
  assert.equal(await stored.ask(), false)
  assert.equal(await after(4_999), 2)
  up = true
  assert.equal(await after(1), 3)
  assert.equal(await after(299_999), 3)
  assert.equal(await after(1), 4)
  stored.stop()
  assert.equal(await after(600_000), 4)
})

test('questions do not pile up behind a web app that hangs', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const waiting: (() => void)[] = []
  const fetchImpl = (() => new Promise((_resolve, reject) => waiting.push(() => reject(new Error('timeout'))))) as unknown as typeof fetch
  const stored = new StoredZernioKey({ target, use: () => {}, log: () => {}, fetchImpl })
  const settle = () => new Promise((resolve) => setImmediate(resolve))
  const first = stored.ask()
  const second = stored.ask()
  await settle()
  waiting[0]!()
  assert.equal(await first, false)
  // The second question runs now. The end of the first one set no timer for a third.
  t.mock.timers.tick(5_000)
  await settle()
  waiting[1]!()
  assert.equal(await second, false)
  await settle()
  assert.equal(waiting.length, 2)
  t.mock.timers.tick(5_000)
  await settle()
  assert.equal(waiting.length, 3)
  stored.stop()
})

test('a web app that never answers is in the log once, and the start does not wait for it', async () => {
  const logged: string[] = []
  const refuses = new StoredZernioKey({
    target,
    use: () => {},
    log: (line) => logged.push(line),
    fetchImpl: webApp(() => new Response('no', { status: 401 })).fetchImpl,
  })
  await refuses.start(1_000)
  await refuses.ask()
  refuses.stop()
  assert.equal(logged.length, 1)
  assert.match(logged[0]!, /no answer.*401/)
  const hangs = new StoredZernioKey({
    target,
    use: () => {},
    log: () => {},
    fetchImpl: (() => new Promise(() => {})) as unknown as typeof fetch,
  })
  await hangs.start(20)
  hangs.stop()
})

test('each change of the key renews the chats, and the same key does not', async (t) => {
  const { cfg } = install()
  let key: string | null = KEY
  let renewed = 0
  t.mock.method(globalThis, 'fetch', async () => Response.json({ key }))
  const stored = storedZernioKey(
    cfg,
    () => {},
    () => {
      renewed++
    },
  )!
  await stored.ask()
  await stored.ask()
  assert.deepEqual([renewed, expectedServers(cfg).includes('zernio')], [1, true])
  key = 'sk_second'
  await stored.ask()
  assert.deepEqual([renewed, cfg.zernioApiKey], [2, 'sk_second'])
  key = null
  await stored.ask()
  assert.deepEqual([renewed, expectedServers(cfg).includes('zernio')], [3, false])
  stored.stop()
})

test('a chat that answers keeps its process until the turn ends; an idle one closes at once', () => {
  const closed: string[] = []
  const store = { append: () => {}, updateSession: () => {}, getSession: () => null } as never
  const manager = new SessionManager(
    store,
    {
      agentCwd: '/nonexistent',
      worktreesDir: '/nonexistent',
      mcp: { servers: {} },
      sessionIdleMs: 60_000,
      maxLiveSessions: 4,
    } as unknown as Config,
    () => {},
  )
  const process = (sessionId: string, turnActive: boolean) => ({
    sessionId,
    turnActive,
    closed: false,
    cwd: '/nonexistent',
    proc: { close: () => closed.push(sessionId) },
    idleTimer: null,
    interruptTimer: null,
    heldTimer: null,
    held: null,
    turnStartedAt: Date.now(),
    expectedServers: [],
  })
  const inner = manager as unknown as { live: Map<string, unknown>; finishTurn: (live: unknown, status: string) => void }
  const busy = process('busy', true)
  inner.live.set('busy', busy)
  inner.live.set('idle', process('idle', false))
  manager.renewProcesses()
  assert.deepEqual(closed, ['idle'])
  inner.finishTurn(busy, 'success')
  assert.deepEqual(closed, ['idle', 'busy'])
  assert.equal(inner.live.size, 0)
})

test('a new Codex sign-in renews the Codex chats only: a Claude chat keeps its process', () => {
  const closed: string[] = []
  const store = { append: () => {}, updateSession: () => {}, getSession: () => null } as never
  const manager = new SessionManager(
    store,
    {
      agentCwd: '/nonexistent',
      worktreesDir: '/nonexistent',
      mcp: { servers: {} },
      sessionIdleMs: 60_000,
      maxLiveSessions: 4,
    } as unknown as Config,
    () => {},
  )
  const process = (sessionId: string, runtime: 'claude' | 'codex') => ({
    sessionId,
    runtime,
    turnActive: false,
    closed: false,
    cwd: '/nonexistent',
    proc: { close: () => closed.push(sessionId) },
    idleTimer: null,
    interruptTimer: null,
    heldTimer: null,
    held: null,
    turnStartedAt: Date.now(),
    expectedServers: [],
  })
  const inner = manager as unknown as { live: Map<string, unknown> }
  inner.live.set('claude', process('claude', 'claude'))
  inner.live.set('codex', process('codex', 'codex'))
  manager.renewProcesses('codex')
  assert.deepEqual(closed, ['codex'])
  assert.deepEqual([...inner.live.keys()], ['claude'])
})

test('the health answer says whether there is a key, and not which', async () => {
  const { cfg } = install()
  const app = createApp({
    store: {} as never,
    manager: { liveCount: 0, queuedTurns: 0 } as never,
    jobs: {} as never,
    cfg,
    version: 'test',
    log: () => {},
    titles: {} as never,
  })
  const health = async () => (await app.request('/health')).text()
  assert.match(await health(), /"zernioKey":false/)
  useZernioKey(cfg, KEY, {})
  assert.match(await health(), /"zernioKey":true/)
  assert.ok(!(await health()).includes(KEY))
})

test('nothing is asked where the settings have a key, where the CLI would get it, or with no web app: a hosted install', () => {
  const { cfg } = install()
  assert.ok(storedZernioKey(cfg, () => {}))
  for (const over of [{ zernioApiKey: 'from-env' }, { mcpProxy: null }, { callbackApps: {} }])
    assert.equal(
      storedZernioKey({ ...cfg, ...over } as Config, () => {}),
      null,
    )
})

test('the web app can say that the key changed, with the token of the service', async () => {
  const { cfg } = install()
  let asks = 0
  const appOf = (zernioKey: { ask: () => Promise<boolean> } | null) =>
    createApp({
      store: {} as never,
      manager: {} as never,
      jobs: {} as never,
      cfg,
      version: 'test',
      log: () => {},
      titles: {} as never,
      zernioKey,
    })
  const call = (app: ReturnType<typeof appOf>, token = cfg.token) =>
    app.request('/zernio-key/changed', { method: 'POST', headers: { authorization: `Bearer ${token}` } })
  const app = appOf({
    ask: async () => {
      asks++
      return true
    },
  })
  assert.equal((await call(app, 'wrong')).status, 401)
  assert.equal(asks, 0)
  assert.deepEqual(await (await call(app)).json(), { ok: true, taken: true })
  assert.equal((await call(appOf(null))).status, 404)
})

test('the staged changes are read with one client, which keeps what it read, until the key changes', async () => {
  const made: (string | null)[] = []
  const make = ((options: { apiKey: string | null }) => {
    made.push(options.apiKey)
    return { listStaged: async () => [], decide: async () => ({}) }
  }) as never
  const cfg: Pick<Config, 'zernioApiKey' | 'zernioApi'> = { zernioApiKey: 'one', zernioApi: 'v2' }
  const changes = currentAdChanges(cfg, make)
  await changes.listStaged()
  await changes.listStaged()
  assert.deepEqual(made, ['one'])
  cfg.zernioApiKey = 'two'
  await changes.listStaged()
  await changes.listStaged()
  cfg.zernioApi = 'v1'
  await changes.listStaged()
  assert.deepEqual(made, ['one', 'two', 'two'])
})
