import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { mock, test } from 'node:test'
import { codexConfigToml, OPENAI_KEY_ENV } from '../src/runtime/codex-config.ts'
import { codexInstructions, listSkills, RUNTIME_NOTE } from '../src/runtime/instructions.ts'
import { CodexRpc } from '../src/runtime/codex-rpc.ts'
import { codexFromEnv } from '../src/runtime/codex-env.ts'
import { checkCodexServers, CodexMapper, CodexServer, codexProcess, isCodexConversation, type CodexProxy } from '../src/runtime/codex.ts'
import type { AgentEvent } from '../src/runtime/types.ts'

const tmp = () => mkdtempSync(join(tmpdir(), 'codex-test-'))

/** A fake `codex app-server`: answers requests with `answer`, and lets the test send notifications and requests. */
class FakeCodex {
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  private events = new EventEmitter()
  requests: { method: string; params: any }[] = []
  answers: { id: number | string; result?: any; error?: any }[] = []
  private nextId = 1000
  answer: (method: string, params: any) => any = () => ({})
  /** Methods whose answers wait for `release()`. */
  held = new Set<string>()
  private waiting: (() => void)[] = []
  release() {
    this.held.clear()
    for (const reply of this.waiting.splice(0)) reply()
  }
  constructor() {
    let buf = ''
    this.stdin.on('data', (d) => {
      buf += String(d)
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const msg = JSON.parse(buf.slice(0, i))
        buf = buf.slice(i + 1)
        if (msg.method && msg.id !== undefined) {
          this.requests.push({ method: msg.method, params: msg.params })
          const reply = () => {
            const result = this.answer(msg.method, msg.params)
            if (result && result.__error) this.send({ id: msg.id, error: result.__error })
            else this.send({ id: msg.id, result })
          }
          if (this.held.has(msg.method)) this.waiting.push(reply)
          else reply()
        } else if (msg.method) this.requests.push({ method: msg.method, params: msg.params })
        else this.answers.push(msg)
      }
    })
  }
  send(msg: unknown) {
    this.stdout.write(`${JSON.stringify(msg)}\n`)
  }
  notify(method: string, params: unknown) {
    this.send({ method, params })
  }
  /** A request from Codex to Madison; resolves with Madison's answer. */
  ask(method: string, params: unknown): Promise<any> {
    const id = this.nextId++
    this.send({ id, method, params })
    return new Promise((resolve) => {
      const check = setInterval(() => {
        const a = this.answers.find((x) => x.id === id)
        if (a) {
          clearInterval(check)
          resolve(a)
        }
      }, 2)
    })
  }
  kill() {
    this.events.emit('exit', null, 'SIGTERM')
  }
  once(event: 'exit', l: (code: number | null, signal: NodeJS.Signals | null) => void) {
    this.events.once(event, l)
    return this
  }
}

const settle = () => new Promise((r) => setTimeout(r, 20))

function fakeProxy() {
  const calls: string[] = []
  const proxy: CodexProxy = {
    processServers: (all) => {
      calls.push(`servers ${Object.keys(all).join(',')}`)
      return {
        key: 'k'.repeat(64),
        servers: {
          zernio: { type: 'http', url: 'http://127.0.0.1:8787/mcp-proxy/zernio', headers: { Authorization: 'Bearer x' } },
          madison: { type: 'http', url: 'http://127.0.0.1:8787/mcp-proxy/madison', headers: { Authorization: 'Bearer x' } },
        },
        release: () => calls.push('release'),
      }
    },
    bindThread: (key, threadId, scope) => calls.push(`bind ${threadId} ${JSON.stringify(scope)}`),
    unbindThread: (key, threadId) => calls.push(`unbind ${threadId}`),
  }
  return { proxy, calls }
}

function setup(answer?: (method: string, params: any) => any, over: Partial<ConstructorParameters<typeof CodexServer>[0]> = {}) {
  const home = tmp()
  const answers =
    answer ??
    ((method: string) => {
      if (method === 'thread/start') return { thread: { id: 'th-1' }, model: 'gpt-x' }
      if (method === 'thread/resume') return { thread: { id: 'th-old' }, model: 'gpt-x' }
      if (method === 'thread/fork') return { thread: { id: 'th-fork' }, model: 'gpt-x' }
      if (method === 'mcpServerStatus/list') return { data: [{ name: 'zernio', runtimeStatus: 'connected' }] }
      if (method === 'turn/start') return { turn: { id: 'tu-1' } }
      return {}
    })
  // One fake app-server per start; `fake` is the first.
  const fakes: FakeCodex[] = []
  const make = () => {
    const f = new FakeCodex()
    f.answer = answers
    fakes.push(f)
    return f
  }
  const fake = make()
  const { proxy, calls } = fakeProxy()
  const envs: NodeJS.ProcessEnv[] = []
  const logs: string[] = []
  const server = new CodexServer({
    bin: 'codex',
    home,
    model: 'gpt-x',
    login: { kind: 'apiKey' },
    apiKey: () => 'sk-test-key',
    proxy,
    servers: () => ({ zernio: { type: 'http', url: 'https://zernio.example/mcp' } }),
    log: (m) => logs.push(m),
    version: 't',
    start: async (env) => {
      envs.push(env)
      return new CodexRpc(envs.length === 1 ? fake : make())
    },
    ...over,
  })
  return { home, fake, fakes, server, calls, envs, logs }
}

async function collect(proc: AsyncIterable<AgentEvent[]>, until: (e: AgentEvent) => boolean): Promise<AgentEvent[]> {
  const out: AgentEvent[] = []
  for await (const batch of proc) {
    out.push(...batch)
    if (batch.some(until)) break
  }
  return out
}

test('config: Madison sets every switch; an API key goes through its own provider entry; a bad server name is refused', () => {
  const toml = codexConfigToml({
    model: 'gpt-x',
    login: { kind: 'apiKey', baseUrl: 'https://gw.example/v1' },
    mcpServers: { zernio: 'http://127.0.0.1:8787/mcp-proxy/zernio' },
  })
  for (const line of [
    'model = "gpt-x"',
    'model_provider = "madison"',
    'approval_policy = "never"',
    'sandbox_mode = "read-only"',
    'web_search = "disabled"',
    'project_doc_max_bytes = 0',
    'base_url = "https://gw.example/v1"',
    'env_key = "MADISON_OPENAI_API_KEY"',
    'shell_tool = false',
    'multi_agent = false',
    'default_mode_request_user_input = true',
    '[features.code_mode]\ndirect_only_tool_namespaces = ["message_user","mcp__zernio"]',
    '[agents]\nenabled = false',
    'name = "skill-installer"\nenabled = false',
    '[mcp_servers.zernio]\nurl = "http://127.0.0.1:8787/mcp-proxy/zernio"\nbearer_token_env_var = "MADISON_PROXY_KEY"',
    'default_tools_approval_mode = "approve"',
  ])
    assert.ok(toml.includes(line), line)
  const chatgpt = codexConfigToml({ model: null, login: { kind: 'chatgpt' }, mcpServers: {} })
  assert.ok(!chatgpt.includes('model_provider'), 'a ChatGPT login uses Codex own OpenAI provider')
  assert.throws(() => codexConfigToml({ model: null, login: { kind: 'chatgpt' }, mcpServers: { 'a]\nx': 'u' } }), /not allowed/)
  assert.equal(codexConfigToml({ model: 'a"\nb', login: { kind: 'chatgpt' }, mcpServers: {} }).split('\n')[0], 'model = "a\\"\\nb"')
})

test('instructions: CLAUDE.md and its imports, the skills to load; an import outside the folder is left out', () => {
  const dir = tmp()
  const outside = tmp()
  writeFileSync(join(outside, 'secret.txt'), 'SECRET')
  mkdirSync(join(dir, 'knowledge'))
  mkdirSync(join(dir, '.claude', 'skills', 'seo-audit'), { recursive: true })
  writeFileSync(join(dir, '.claude', 'skills', 'seo-audit', 'SKILL.md'), '---\nname: seo-audit\ndescription: "Audit a page"\n---\nbody')
  writeFileSync(join(dir, 'knowledge', 'brand.md'), 'BRAND')
  symlinkSync(join(outside, 'secret.txt'), join(dir, 'knowledge', 'link.md'))
  writeFileSync(join(dir, 'CLAUDE.md'), `MASTER\n@knowledge/brand.md\n@../${outside.split('/').pop()}/secret.txt\n@knowledge/link.md\n`)
  const text = codexInstructions(dir)
  assert.ok(text.includes('MASTER') && text.includes('BRAND'))
  assert.ok(!text.includes('SECRET'), 'no file outside the folder, by .. or by a link')
  assert.ok(text.includes('- seo-audit: Audit a page') && text.includes('load_skill'))
  // The company text asks for Claude Code's tools (Bash, WebFetch): the note says what to use here, before that text.
  assert.ok(text.includes(RUNTIME_NOTE) && text.indexOf(RUNTIME_NOTE) < text.indexOf('MASTER'))
  assert.match(RUNTIME_NOTE, /Bash, WebFetch/)
  assert.deepEqual(listSkills(tmp()), [])
})

test('mapper: a turn with text, a tool call, thinking and usage; a login refusal; a failed turn', () => {
  const m = new CodexMapper('codex:th-1')
  const all = (list: [string, unknown][]) => list.flatMap(([method, params]) => m.apply({ method, params }))
  const events = all([
    ['thread/tokenUsage/updated', { threadId: 'th-1', tokenUsage: { total: { inputTokens: 100, outputTokens: 10 } } }],
    ['turn/started', { threadId: 'th-1', turn: { id: 'tu-1' } }],
    ['item/started', { threadId: 'th-1', turnId: 'tu-1', item: { type: 'agentMessage', id: 'msg-1' } }],
    ['item/agentMessage/delta', { threadId: 'th-1', turnId: 'tu-1', itemId: 'msg-1', delta: 'he' }],
    ['item/completed', { threadId: 'th-1', turnId: 'tu-1', item: { type: 'reasoning', id: 'r-1', summary: ['why'], content: [] } }],
    [
      'item/started',
      {
        threadId: 'th-1',
        turnId: 'tu-1',
        item: { type: 'mcpToolCall', id: 'call-1', server: 'zernio', tool: 'posts_list', arguments: { a: 1 } },
      },
    ],
    [
      'item/completed',
      {
        threadId: 'th-1',
        turnId: 'tu-1',
        item: { type: 'mcpToolCall', id: 'call-1', status: 'completed', result: { content: [{ type: 'text', text: 'ok' }] }, error: null },
      },
    ],
    ['item/completed', { threadId: 'th-1', turnId: 'tu-1', item: { type: 'agentMessage', id: 'msg-1', text: 'hello' } }],
    ['thread/tokenUsage/updated', { threadId: 'th-1', tokenUsage: { total: { inputTokens: 150, outputTokens: 25 } } }],
    ['turn/completed', { threadId: 'th-1', turn: { id: 'tu-1', status: 'completed', error: null } }],
  ])
  assert.deepEqual(
    events.filter((e) => e.type !== 'activity'),
    [
      { type: 'message.start', messageId: 'msg-1' },
      { type: 'text.delta', text: 'he' },
      {
        type: 'assistant',
        messageId: 'r-1',
        content: [{ type: 'thinking', thinking: 'why' }],
        chainPoint: { sdkSessionId: 'codex:th-1', uuid: 'tu-1' },
        loginRefused: false,
      },
      {
        type: 'assistant',
        messageId: 'call-1',
        content: [{ type: 'tool_use', id: 'call-1', name: 'mcp__zernio__posts_list', input: { a: 1 } }],
        chainPoint: { sdkSessionId: 'codex:th-1', uuid: 'tu-1' },
        loginRefused: false,
      },
      { type: 'tool.results', results: [{ toolUseId: 'call-1', content: 'ok', isError: false }], chainPoint: null },
      {
        type: 'assistant',
        messageId: 'msg-1',
        content: [{ type: 'text', text: 'hello' }],
        chainPoint: { sdkSessionId: 'codex:th-1', uuid: 'tu-1' },
        loginRefused: false,
      },
      {
        type: 'result',
        result: {
          ok: true,
          text: 'hello',
          error: null,
          numTurns: 1,
          durationMs: (events.at(-1) as any).result.durationMs,
          totalCostUsd: 0,
          usage: { inputTokens: 50, outputTokens: 15 },
        },
      },
    ],
  )
  const refused = all([
    ['turn/started', { threadId: 'th-1', turn: { id: 'tu-2' } }],
    ['error', { threadId: 'th-1', turnId: 'tu-2', willRetry: false, error: { message: '401', codexErrorInfo: 'unauthorized' } }],
    ['turn/completed', { threadId: 'th-1', turn: { id: 'tu-2', status: 'failed', error: null } }],
  ])
  assert.equal((refused[0] as any).loginRefused, true)
  assert.equal((refused[1] as any).result.ok, false)
  assert.equal((refused[1] as any).result.error, '401')
  const failed = all([
    ['turn/started', { threadId: 'th-1', turn: { id: 'tu-3' } }],
    [
      'item/completed',
      { threadId: 'th-1', turnId: 'tu-3', item: { type: 'mcpToolCall', id: 'c', status: 'failed', error: { message: 'refused' } } },
    ],
    ['turn/completed', { threadId: 'th-1', turn: { id: 'tu-3', status: 'interrupted', error: null } }],
  ])
  assert.deepEqual((failed[1] as any).results, [{ toolUseId: 'c', content: 'refused', isError: true }])
  assert.equal((failed[2] as any).result.error, 'interrupted')
  m.apply({ method: 'turn/started', params: { turn: { id: 'tu-4' } } })
  assert.deepEqual(
    m.apply({ method: 'turn/completed', params: { turn: { id: 'other', status: 'completed' } } }),
    [],
    'not the running turn',
  )
})

test('a chat on Codex: the thread is bound in the proxy before its first turn; images go as files and are removed after', async () => {
  const { fake, server, calls, envs, home } = setup()
  const imageDir = join(home, 'images')
  const proc = codexProcess(server, {
    scope: { kind: 'chat', sessionId: 's1' },
    cwd: home,
    model: 'gpt-x',
    baseInstructions: 'BASE',
    resume: null,
    ask: async () => null,
    imageDir,
    log: () => {},
  })
  proc.send({ text: 'hi', images: [{ mediaType: 'image/png', data: Buffer.from('PNG').toString('base64') }] })
  const init = await collect(proc, (e) => e.type === 'init')
  assert.deepEqual(init.at(-1), {
    type: 'init',
    conversationId: 'codex:th-1',
    model: 'gpt-x',
    permissionMode: 'default',
    tools: [],
    mcpServers: [{ name: 'zernio', status: 'connected' }],
  })
  assert.ok(isCodexConversation('codex:th-1') && !isCodexConversation('a-claude-session'))
  await settle()
  const start = fake.requests.find((r) => r.method === 'thread/start')!
  assert.equal(start.params.baseInstructions, 'BASE')
  assert.equal(start.params.approvalPolicy, 'never')
  const turn = fake.requests.find((r) => r.method === 'turn/start')!
  assert.ok(calls.indexOf('bind th-1 {"kind":"chat","sessionId":"s1"}') >= 0, 'bound')
  assert.deepEqual(turn.params.input[0], { type: 'text', text: 'hi', text_elements: [] })
  const image = turn.params.input[1].path as string
  assert.equal(readFileSync(image, 'utf8'), 'PNG')
  // The app-server gets only what it needs.
  assert.deepEqual(Object.keys(envs[0]!).sort(), [
    'CODEX_HOME',
    'GIT_DIR',
    'HOME',
    'LANG',
    'MADISON_OPENAI_API_KEY',
    'MADISON_PROXY_KEY',
    'PATH',
  ])
  assert.equal(envs[0]!.MADISON_PROXY_KEY, 'k'.repeat(64))
  assert.equal(envs[0]!.GIT_DIR, '/dev/null')
  assert.ok(readFileSync(join(home, 'config.toml'), 'utf8').includes('[mcp_servers.madison]'))

  fake.notify('turn/started', { threadId: 'th-1', turn: { id: 'tu-1' } })
  fake.notify('item/completed', { threadId: 'th-1', turnId: 'tu-1', item: { type: 'agentMessage', id: 'm', text: 'done' } })
  fake.notify('turn/completed', { threadId: 'th-1', turn: { id: 'tu-1', status: 'completed' } })
  const rest = await collect(proc, (e) => e.type === 'result')
  assert.equal((rest.at(-1) as any).result.text, 'done')
  assert.equal(existsSync(image), false, 'the image file is gone after the turn')

  // Another thread's notifications are not this chat's.
  fake.notify('item/completed', { threadId: 'th-2', turnId: 'x', item: { type: 'agentMessage', id: 'z', text: 'not mine' } })
  proc.close()
  await settle()
  assert.ok(calls.includes('unbind th-1'))
  assert.ok(fake.requests.some((r) => r.method === 'thread/unsubscribe' && r.params.threadId === 'th-1'))
})

test('a question from Codex reaches the card and the answers go back by question id; a server confirm step is declined', async () => {
  const { fake, server } = setup()
  const asked: unknown[] = []
  const proc = codexProcess(server, {
    scope: { kind: 'chat', sessionId: 's1' },
    cwd: tmp(),
    model: null,
    baseInstructions: '',
    resume: null,
    ask: async (questions) => {
      asked.push(questions)
      return { q1: ['Blue'] }
    },
    imageDir: tmp(),
    log: () => {},
  })
  await collect(proc, (e) => e.type === 'init')
  const answer = await fake.ask('item/tool/requestUserInput', {
    threadId: 'th-1',
    turnId: 'tu-1',
    itemId: 'i',
    questions: [
      { id: 'q1', header: 'Color', question: 'Which?', isOther: false, isSecret: false, options: [{ label: 'Blue', description: '' }] },
    ],
  })
  assert.deepEqual(answer.result, { answers: { q1: { answers: ['Blue'] } } })
  assert.deepEqual(asked, [[{ id: 'q1', header: 'Color', question: 'Which?', options: [{ label: 'Blue', description: '' }] }]])
  const declined = await fake.ask('mcpServer/elicitation/request', { threadId: 'th-1' })
  assert.equal(declined.result.action, 'decline')
  const refused = await fake.ask('item/commandExecution/requestApproval', { threadId: 'th-1' })
  assert.ok(refused.error, 'any other request from Codex is refused')
  proc.close()
})

test('resume and rewind: the stored thread is resumed, or forked at the kept turn; interrupt names the running turn', async () => {
  const { fake, server } = setup()
  const base = {
    scope: { kind: 'chat', sessionId: 's1' } as const,
    cwd: tmp(),
    model: null,
    baseInstructions: '',
    ask: async () => null,
    imageDir: tmp(),
    log: () => {},
  }
  const resumed = codexProcess(server, { ...base, resume: { conversationId: 'codex:th-old', lastTurnId: null } })
  assert.equal(((await collect(resumed, (e) => e.type === 'init')).at(-1) as any).conversationId, 'codex:th-old')
  const resume = fake.requests.find((r) => r.method === 'thread/resume')!
  assert.deepEqual([resume.params.threadId, resume.params.excludeTurns], ['th-old', true])
  fake.notify('turn/started', { threadId: 'th-old', turn: { id: 'tu-9' } })
  await settle()
  await resumed.interrupt()
  assert.deepEqual(fake.requests.find((r) => r.method === 'turn/interrupt')!.params, { threadId: 'th-old', turnId: 'tu-9' })
  resumed.close()
  const forked = codexProcess(server, { ...base, resume: { conversationId: 'codex:th-old', lastTurnId: 'tu-3' } })
  assert.equal(((await collect(forked, (e) => e.type === 'init')).at(-1) as any).conversationId, 'codex:th-fork')
  const fork = fake.requests.find((r) => r.method === 'thread/fork')!
  assert.equal(fork.params.threadId, 'th-old')
  assert.deepEqual([fork.params.lastTurnId, fork.params.excludeTurns], ['tu-3', true])
  forked.close()
})

test('the app-server ends mid-turn: the turn fails, the stream ends, the proxy key is released, the next chat starts it again', async () => {
  const { fake, server, calls, envs } = setup()
  const base = {
    scope: { kind: 'chat', sessionId: 's1' } as const,
    cwd: tmp(),
    model: null,
    baseInstructions: '',
    resume: null,
    ask: async () => null,
    imageDir: tmp(),
    log: () => {},
  }
  const proc = codexProcess(server, base)
  await collect(proc, (e) => e.type === 'init')
  fake.notify('turn/started', { threadId: 'th-1', turn: { id: 'tu-1' } })
  await settle()
  fake.kill()
  const rest = []
  for await (const batch of proc) rest.push(...batch)
  assert.equal((rest.at(-1) as any).result.ok, false)
  assert.ok(calls.includes('release'))
  const again = codexProcess(server, base)
  await collect(again, (e) => e.type === 'init')
  assert.equal(envs.length, 2, 'started again')
  again.close()
})

test('no API key when Codex is set to one: the thread does not start, and the turn fails with the reason', async () => {
  const { server } = setup()
  ;(server.opts as any).apiKey = () => null
  const proc = codexProcess(server, {
    scope: { kind: 'chat', sessionId: 's1' },
    cwd: tmp(),
    model: null,
    baseInstructions: '',
    resume: null,
    ask: async () => null,
    imageDir: tmp(),
    log: () => {},
  })
  const events = []
  for await (const batch of proc) events.push(...batch)
  assert.match((events.at(-1) as any).result.error, /no.*API key|there is none/)
})

test('a new chat on a Codex install: a Codex thread, its id stored as codex:<thread>, a Codex question as the card', async () => {
  const { SessionManager } = await import('../src/agent.ts')
  const { Store } = await import('../src/store.ts')
  const { fake, server, home } = setup()
  const S = 'c'.repeat(24)
  const store = new Store(':memory:')
  store.createSession({ id: S, userEmail: 'a@example.com', permissionMode: 'default', model: null })
  const cfg = {
    token: 't'.repeat(32),
    agentCwd: home,
    worktreesDir: '/nonexistent',
    mcp: { servers: { zernio: { type: 'http', url: 'https://zernio.example/mcp' } } },
    sessionIdleMs: 60_000,
    maxLiveSessions: 4,
  } as any
  const workspaces = {
    ensure: () => {
      throw new Error('no worktree in this test')
    },
  } as any
  const manager = new SessionManager(store, cfg, () => {}, workspaces)
  manager.useCodex({ server, imageDir: join(home, 'images') })
  manager.submit(S, { text: 'hi', images: [] })
  for (let i = 0; i < 50 && !fake.requests.some((r) => r.method === 'turn/start'); i++) await settle()
  assert.equal(store.getSession(S)?.sdkSessionId, 'codex:th-1')
  const events = (type: string) =>
    store
      .eventsAfter(S, 0)
      .filter((e) => e.type === type)
      .map((e) => e.payload as any)
  assert.equal(events('session.init')[0].sdkSessionId, 'codex:th-1')

  fake.notify('turn/started', { threadId: 'th-1', turn: { id: 'tu-1' } })
  const answer = fake.ask('item/tool/requestUserInput', {
    threadId: 'th-1',
    turnId: 'tu-1',
    itemId: 'i',
    questions: [
      { id: 'q1', header: 'Color', question: 'Which?', isOther: false, isSecret: false, options: [{ label: 'Blue', description: '' }] },
    ],
  })
  for (let i = 0; i < 50 && events('request.opened').length === 0; i++) await settle()
  const card = events('request.opened')[0]
  assert.equal(card.kind, 'question')
  assert.equal(card.questions[0].question, 'Which?')
  assert.equal(manager.reply(card.requestId, { kind: 'question', answers: { 'Which?': 'Blue' } }), true)
  assert.deepEqual((await answer).result, { answers: { q1: { answers: ['Blue'] } } })

  fake.notify('item/completed', { threadId: 'th-1', turnId: 'tu-1', item: { type: 'agentMessage', id: 'm', text: 'Blue it is' } })
  fake.notify('turn/completed', { threadId: 'th-1', turn: { id: 'tu-1', status: 'completed' } })
  for (let i = 0; i < 50 && events('turn.completed').length === 0; i++) await settle()
  assert.equal(events('assistant.message')[0].content[0].text, 'Blue it is')
  assert.equal(events('turn.completed')[0].status, 'success')
  assert.deepEqual(store.getChainPoint(S), { sdkSessionId: 'codex:th-1', uuid: 'tu-1' })
  manager.shutdown()
})

test('the provider: Claude by default; Codex only with the proxy; the API key or the ChatGPT login', () => {
  const { proxy } = fakeProxy()
  const cfg = { dataDir: '/data', mcp: { servers: {} }, mcpProxy: proxy as any }
  assert.equal(
    codexFromEnv({}, cfg, () => {}, 't'),
    null,
  )
  assert.equal(
    codexFromEnv({ MADISON_PROVIDER: 'claude' }, cfg, () => {}, 't'),
    null,
  )
  // Gemini is runtime/gemini-env.ts's.
  assert.equal(
    codexFromEnv({ MADISON_PROVIDER: 'gemini' }, cfg, () => {}, 't'),
    null,
  )
  assert.throws(() => codexFromEnv({ MADISON_PROVIDER: 'codex' }, { ...cfg, mcpProxy: null }, () => {}, 't'), /MCP proxy/)
  const withKey = codexFromEnv(
    { MADISON_PROVIDER: 'codex', OPENAI_API_KEY: 'sk-x', OPENAI_BASE_URL: 'https://gw/v1', CODEX_MODEL: 'gpt-x' },
    cfg,
    () => {},
    't',
  )!
  assert.deepEqual(withKey.access().login, { kind: 'apiKey', baseUrl: 'https://gw/v1' })
  assert.equal(withKey.access().apiKey, 'sk-x')
  assert.equal(withKey.server.opts.home, '/data/codex')
  assert.equal(withKey.server.opts.model, 'gpt-x')
  assert.deepEqual(codexFromEnv({ MADISON_PROVIDER: ' codex\n' }, cfg, () => {}, 't')!.access().login, { kind: 'chatgpt' })
  // OpenRouter as a custom endpoint can only read, and only the words for its own address name the provider OpenRouter.
  const gate = codexFromEnv({ MADISON_PROVIDER: 'codex', MADISON_AUTH: 'local', MADISON_OPENROUTER: 'true' }, cfg, () => {}, 't')!.server
    .opts.gate!
  assert.match(gate(null, 'https://openrouter.ai/api/v1')!, /with OpenRouter as the provider in Settings/)
  assert.equal(
    gate(null, 'https://eu.openrouter.ai/api/v1'),
    'Madison has no tool test for the models of the custom endpoint eu.openrouter.ai.',
  )
  for (const other of [null, 'https://gw.example/v1', 'https://notopenrouter.ai/v1', 'https://openrouter.ai.example/v1'])
    assert.equal(gate(null, other), null)
  // Exact names, as the schema's check takes them.
  assert.throws(() => codexFromEnv({ MADISON_PROVIDER: 'Codex' }, cfg, () => {}, 't'), /claude, codex or gemini/)
})

test('Stop before turn/started names the turn of the answer, unbinds the thread, and a closed chat stops its turn', async () => {
  const { fake, server, calls } = setup()
  const base = {
    scope: { kind: 'chat', sessionId: 's1' } as const,
    cwd: tmp(),
    model: null,
    baseInstructions: '',
    resume: null,
    ask: async () => null,
    imageDir: tmp(),
    log: () => {},
  }
  const proc = codexProcess(server, base)
  proc.send({ text: 'hi', images: [] })
  await collect(proc, (e) => e.type === 'init')
  for (let i = 0; i < 50 && !fake.requests.some((r) => r.method === 'turn/start'); i++) await settle()
  await settle()
  assert.equal(calls.filter((c) => c.startsWith('bind th-1')).length, 2, 'bound at start and again for the turn')
  await proc.interrupt()
  assert.deepEqual(fake.requests.find((r) => r.method === 'turn/interrupt')!.params, { threadId: 'th-1', turnId: 'tu-1' })
  assert.ok(calls.includes('unbind th-1'), 'Stop unbinds the thread')
  // A late turn/started of the stopped turn, then its end: a new send binds again.
  proc.send({ text: 'again', images: [] })
  await settle()
  assert.equal(calls.filter((c) => c.startsWith('bind th-1')).length, 3)
  const closing = codexProcess(server, base)
  closing.send({ text: 'x', images: [] })
  await collect(closing, (e) => e.type === 'init')
  await settle()
  const before = fake.requests.filter((r) => r.method === 'turn/interrupt').length
  closing.close()
  await settle()
  assert.equal(fake.requests.filter((r) => r.method === 'turn/interrupt').length, before + 1, 'close interrupts the running turn')
  proc.close()
})

test('a new MCP server list: new threads get a new app-server; the old one stops when its last thread ends', async () => {
  let n = 0
  const { server, envs, fakes } = setup((method) => {
    if (method === 'thread/start') return { thread: { id: `th-${++n}` }, model: 'gpt-x' }
    if (method === 'mcpServerStatus/list') return { data: [] }
    return {}
  })
  let servers: Record<string, any> = { zernio: { type: 'http', url: 'https://zernio.example/mcp' } }
  ;(server.opts as any).servers = () => servers
  const base = {
    scope: { kind: 'chat', sessionId: 's1' } as const,
    cwd: tmp(),
    model: null,
    baseInstructions: '',
    resume: null,
    ask: async () => null,
    imageDir: tmp(),
    log: () => {},
  }
  let killed = 0
  const a = codexProcess(server, base)
  await collect(a, (e) => e.type === 'init')
  fakes[0]!.kill = function () {
    killed++
    FakeCodex.prototype.kill.call(this)
  }
  servers = { ...servers, another: { type: 'http', url: 'https://another.example/mcp' } }
  const b = codexProcess(server, base)
  await collect(b, (e) => e.type === 'init')
  assert.equal(envs.length, 2, 'the new chat runs on a new app-server')
  assert.equal(killed, 0, 'the old one keeps its running chat')
  const c = codexProcess(server, base)
  await collect(c, (e) => e.type === 'init')
  assert.equal(envs.length, 2, 'the list did not change again: same app-server')
  a.close()
  await settle()
  assert.equal(killed, 1, 'the old app-server stops with its last thread')
  b.close()
  c.close()
})

function codexManager(opts: {
  codex: boolean
  sdkSessionId?: string | null
  permissionMode?: string
  endpoint?: string | null
  dataDir?: string
  openRouter?: boolean
}) {
  return (async () => {
    const { SessionManager } = await import('../src/agent.ts')
    const { Store } = await import('../src/store.ts')
    const s = setup(undefined, {
      ...(opts.endpoint ? { login: { kind: 'apiKey', baseUrl: opts.endpoint } } : {}),
      ...(opts.openRouter ? { company: 'openrouter' } : {}),
    })
    const S = 'd'.repeat(24)
    const store = new Store(':memory:')
    store.createSession({
      id: S,
      userEmail: 'a@example.com',
      permissionMode: (opts.permissionMode ?? 'default') as any,
      model: 'claude-sonnet-4',
    })
    if (opts.sdkSessionId) store.updateSession(S, { sdkSessionId: opts.sdkSessionId })
    let host: any = null
    const cfg = {
      token: 't'.repeat(32),
      agentCwd: s.home,
      dataDir: opts.dataDir ?? s.home,
      worktreesDir: '/nonexistent',
      mcp: { servers: { zernio: { type: 'http', url: 'https://zernio.example/mcp' } } },
      sessionIdleMs: 60_000,
      maxLiveSessions: 4,
      callbackApps: {},
      mcpProxy: { setHost: (h: unknown) => (host = h), dropApprovals() {} },
    } as any
    const login = { worked: mock.fn(), refused: mock.fn(), report: () => ({}) } as any
    const workspaces = {
      ensure: () => {
        throw new Error('no worktree')
      },
    } as any
    const manager = new SessionManager(store, cfg, () => {}, workspaces, login)
    if (opts.codex) manager.useCodex({ server: s.server, imageDir: join(s.home, 'images') })
    if (opts.openRouter) manager.useOpenRouter({ server: s.server, imageDir: join(s.home, 'images') })
    const events = (type: string) =>
      store
        .eventsAfter(S, 0)
        .filter((e) => e.type === type)
        .map((e) => e.payload as any)
    const until = async (check: () => boolean) => {
      for (let i = 0; i < 100 && !check(); i++) await settle()
    }
    return { ...s, S, store, manager, host: () => host, login, events, until }
  })()
}

test('a chat that closes while Codex forks its thread keeps the id of the fork, for a delete for good', async () => {
  const t = await codexManager({ codex: true, sdkSessionId: 'codex:th-old' })
  t.store.setResumeAt(t.S, 'tu-0')
  // The fork is there, and Codex does not say yet which servers it has.
  t.fake.held.add('mcpServerStatus/list')
  t.manager.submit(t.S, { text: 'hi', images: [] })
  await t.until(() => t.fake.requests.some((r) => r.method === 'mcpServerStatus/list'))
  t.manager.closeSession(t.S)
  assert.deepEqual(t.store.conversationsOf(t.S).toSorted(), ['codex:th-fork', 'codex:th-old'])
  assert.equal(t.store.getSession(t.S)!.sdkSessionId, 'codex:th-old', 'a restore goes on where the chat stood')
})

test('the proxy host: a held call opens the permission card under its own id; no turn, no card', async () => {
  const t = await codexManager({ codex: true })
  const host = t.host()
  assert.ok(host, 'the manager gave the proxy its host')
  assert.equal(host.chat('nope'), null)
  assert.equal(host.chat(t.S).sessionId, t.S)
  assert.deepEqual(
    await host.ask({
      sessionId: t.S,
      toolName: 'mcp__zernio__posts_create',
      input: {},
      toolUseId: 'call-1',
      signal: new AbortController().signal,
    }),
    {
      allow: false,
      message: 'No active turn.',
    },
  )
  t.manager.submit(t.S, { text: 'hi', images: [] })
  await t.until(() => t.fake.requests.some((r) => r.method === 'turn/start'))
  const asked = host.ask({
    sessionId: t.S,
    toolName: 'mcp__zernio__posts_create',
    input: { a: 1 },
    toolUseId: 'call-1',
    signal: new AbortController().signal,
  })
  await t.until(() => t.events('request.opened').length > 0)
  const card = t.events('request.opened')[0]
  assert.equal(card.kind, 'permission')
  assert.equal(card.toolUseId, 'call-1')
  t.manager.reply(card.requestId, { kind: 'permission', decision: 'allow' })
  assert.deepEqual(await asked, { allow: true })
  t.manager.shutdown()
})

test('Codex results leave the Claude login watch alone; a Codex login refusal says what to do; plan mode is refused', async () => {
  const t = await codexManager({ codex: true, permissionMode: 'plan' })
  const refusedCodex = mock.fn()
  t.manager.codexRefused = refusedCodex
  // A new id at each call: the refusal must carry the one of the turn's start, not one read when it came.
  let ids = 0
  t.manager.codexAccessId = () => (++ids === 1 ? 'chat-access' : `later-${ids}`)
  t.manager.submit(t.S, { text: 'hi', images: [] })
  await t.until(() => t.fake.requests.some((r) => r.method === 'turn/start'))
  assert.equal(t.store.getSession(t.S)?.permissionMode, 'default', 'a Codex chat leaves plan mode')
  assert.equal(t.fake.requests.find((r) => r.method === 'thread/start')!.params.model, 'gpt-x', 'no Claude model for Codex')
  t.fake.notify('turn/started', { threadId: 'th-1', turn: { id: 'tu-1' } })
  t.fake.notify('error', { threadId: 'th-1', turnId: 'tu-1', willRetry: false, error: { message: '401', codexErrorInfo: 'unauthorized' } })
  t.fake.notify('turn/completed', { threadId: 'th-1', turn: { id: 'tu-1', status: 'failed' } })
  await t.until(() => t.events('turn.completed').length > 0)
  assert.equal(t.login.refused.mock.callCount(), 0)
  assert.equal(t.login.worked.mock.callCount(), 0)
  assert.equal(refusedCodex.mock.callCount(), 1, 'the Codex sign-in is looked at again')
  assert.deepEqual(refusedCodex.mock.calls[0]!.arguments, ['chat-access'], 'with the access its turn started on')
  assert.match(t.events('error').at(-1).message, /OpenAI did not accept the key or the login of Madison.*in Settings.*\.env/)
  assert.equal(t.events('error').at(-1).kind, 'login')
  await assert.rejects(t.manager.setMode(t.S, 'plan'), /Plan mode is not available/)
  t.manager.shutdown()
  // Another failure of a Codex turn does not look at the sign-in.
  const o = await codexManager({ codex: true })
  const otherChecks = mock.fn()
  o.manager.codexRefused = otherChecks
  o.manager.submit(o.S, { text: 'hi', images: [] })
  await o.until(() => o.fake.requests.some((r) => r.method === 'turn/start'))
  o.fake.notify('turn/started', { threadId: 'th-1', turn: { id: 'tu-1' } })
  o.fake.notify('error', {
    threadId: 'th-1',
    turnId: 'tu-1',
    willRetry: false,
    error: { message: 'stream disconnected', codexErrorInfo: 'other' },
  })
  o.fake.notify('turn/completed', { threadId: 'th-1', turn: { id: 'tu-1', status: 'failed' } })
  await o.until(() => o.events('turn.completed').length > 0)
  assert.equal(o.events('turn.completed').length, 1)
  assert.equal(otherChecks.mock.callCount(), 0)
  o.manager.shutdown()
})

test('a Codex chat turn that works clears a refused sign-in, with the access it started on', async () => {
  const t = await codexManager({ codex: true })
  const worked = mock.fn()
  t.manager.codexWorked = worked
  let ids = 0
  t.manager.codexAccessId = () => (++ids === 1 ? 'chat-access' : `later-${ids}`)
  t.manager.submit(t.S, { text: 'hi', images: [] })
  await t.until(() => t.fake.requests.some((r) => r.method === 'turn/start'))
  t.fake.notify('turn/started', { threadId: 'th-1', turn: { id: 'tu-1' } })
  t.fake.notify('turn/completed', { threadId: 'th-1', turn: { id: 'tu-1', status: 'completed' } })
  await t.until(() => t.events('turn.completed').length > 0)
  assert.equal(t.events('turn.completed')[0].status, 'success')
  assert.deepEqual(
    worked.mock.calls.map((c) => c.arguments),
    [['chat-access']],
  )
  t.manager.shutdown()
})

test('an open Codex chat looks at the login file before its turn: a new sign-in seen then gives this turn a new process', async () => {
  const t = await codexManager({ codex: true })
  t.manager.submit(t.S, { text: 'hi', images: [] })
  await t.until(() => t.fake.requests.some((r) => r.method === 'turn/start'))
  t.fake.notify('turn/started', { threadId: 'th-1', turn: { id: 'tu-1' } })
  t.fake.notify('turn/completed', { threadId: 'th-1', turn: { id: 'tu-1', status: 'completed' } })
  await t.until(() => t.events('turn.completed').length > 0)
  assert.equal(t.fake.requests.filter((r) => r.method === 'thread/resume').length, 0)
  // The look at the start of the next message sees a new login file: main.ts renews the Codex chats.
  let seen = false
  t.manager.codexAccessId = () => {
    if (!seen) {
      seen = true
      t.manager.renewProcesses('codex')
    }
    return 'after-sign-in'
  }
  t.manager.submit(t.S, { text: 'again', images: [] })
  await t.until(() => t.fake.requests.filter((r) => r.method === 'turn/start').length === 2)
  const methods = t.fake.requests.map((r) => r.method)
  assert.ok(methods.includes('thread/resume'), 'a new process resumes the thread')
  assert.ok(methods.indexOf('thread/resume') < methods.lastIndexOf('turn/start'), 'before the turn starts: the turn runs in it')
  t.manager.shutdown()
})

test('a chat that ran on Codex, on an install that runs on Claude now: its turn fails with what to do', async () => {
  const t = await codexManager({ codex: false, sdkSessionId: 'codex:th-old' })
  t.manager.submit(t.S, { text: 'hi', images: [] })
  await t.until(() => t.events('turn.completed').length > 0)
  assert.match(t.events('error').at(-1).message, /ran on Codex/)
  assert.equal(t.fake.requests.length, 0)
  const claude = await codexManager({ codex: true, sdkSessionId: 'a-claude-session-id' })
  assert.equal((claude.manager as any).onCodex(claude.store.getSession(claude.S)), false, 'a Claude conversation stays on Claude')
  t.manager.shutdown()
  claude.manager.shutdown()
})

/** Sends a message in a chat of an older conversation, with Codex at `endpoint`. The words of a refusal, or null when the turn started. */
async function goesOnAt(
  endpoint: string | null,
  opts: { mark: 'model' | 'ran' | null; wasOn: boolean; model?: string; edited?: boolean; ranAt?: string },
): Promise<string | null> {
  const dataDir = tmp()
  if (opts.wasOn) mkdirSync(join(dataDir, 'codex-openrouter-test'))
  const t = await codexManager({ codex: true, sdkSessionId: 'codex:th-old', endpoint, dataDir })
  t.store.append(t.S, 'session.init', { sdkSessionId: 'codex:th-old', model: opts.model ?? 'z-ai/glm-5.4' })
  if (opts.mark === 'model') t.store.settleOldEndpoint('openrouter.ai')
  // Only once: a later chat is never judged by the name of its model.
  if (opts.mark === null) for (const host of [null, 'openrouter.ai']) t.store.settleOldEndpoint(host)
  if (opts.edited) t.store.setResumeAt(t.S, 'tu-0')
  if (opts.mark === 'ran') t.store.addConversation(t.S, 'codex:th-old', opts.ranAt ?? 'openrouter.ai')
  t.manager.submit(t.S, { text: 'hi', images: [] })
  const sent = () => t.fake.requests.some((r) => r.method === 'turn/start')
  await t.until(() => sent() || t.events('turn.completed').length > 0)
  const words = sent() ? null : (t.events('error').at(-1).message as string)
  if (words) assert.equal(t.events('error').length, 1)
  // Nothing of the chat went to Codex.
  if (words) assert.equal(t.fake.requests.filter((r) => /^(thread|turn)\//.test(r.method)).length, 0)
  t.manager.shutdown()
  return words
}

test('a chat of an older endpoint at OpenRouter goes to no other company once OpenRouter is a provider here', async () => {
  const [router, other] = ['https://openrouter.ai/api/v1', 'https://gw.example/v1']
  for (const mark of ['model', 'ran'] as const)
    for (const endpoint of [null, other])
      assert.match((await goesOnAt(endpoint, { mark, wasOn: true }))!, /^This chat ran at a model service that .* Start a new chat/)
  assert.match((await goesOnAt(null, { mark: 'ran', wasOn: true, edited: true }))!, /Start a new chat/)
  // The switch is off again, and the endpoint is back.
  assert.equal(await goesOnAt(router, { mark: 'ran', wasOn: true }), null)
  // Another host of OpenRouter keeps the data in another place.
  const europe = 'https://eu.openrouter.ai/api/v1'
  assert.match((await goesOnAt(europe, { mark: 'ran', wasOn: true }))!, /Start a new chat/)
  assert.match((await goesOnAt(router, { mark: 'ran', wasOn: true, ranAt: 'eu.openrouter.ai' }))!, /Start a new chat/)
  assert.equal(await goesOnAt(europe, { mark: 'ran', wasOn: true, ranAt: 'eu.openrouter.ai' }), null)
  // The switch was never on: as before.
  assert.equal(await goesOnAt(null, { mark: 'ran', wasOn: false }), null)
  // Other chats: a wrong model id at OpenAI, or a gateway whose models have a slash.
  assert.equal(await goesOnAt(null, { mark: null, wasOn: true, model: 'openai/gpt-6' }), null)
  assert.equal(await goesOnAt(other, { mark: null, wasOn: true }), null)
  assert.equal(await goesOnAt(null, { mark: 'model', wasOn: true, model: 'gpt-6' }), null)
})

test('a chat that runs at OpenRouter as a custom endpoint is kept with the host', async () => {
  for (const host of ['openrouter.ai', 'eu.openrouter.ai']) {
    const t = await codexManager({ codex: true, endpoint: `https://${host}/api/v1` })
    t.manager.submit(t.S, { text: 'hi', images: [] })
    await t.until(() => t.fake.requests.some((r) => r.method === 'turn/start'))
    assert.equal(t.store.openRouterHostOf('codex:th-1'), host)
    t.manager.shutdown()
  }
  const own = await codexManager({ codex: true })
  own.manager.submit(own.S, { text: 'hi', images: [] })
  await own.until(() => own.fake.requests.some((r) => r.method === 'turn/start'))
  assert.equal(own.store.openRouterHostOf('codex:th-1'), null)
  own.manager.shutdown()
})

test('the gate of a thread follows the model and the endpoint that it runs on, not the choice of now', async () => {
  let gateOf: (() => string | null) | null | undefined
  const proxy = {
    ...fakeProxy().proxy,
    bindThread: (_key: string, _id: string, _scope: unknown, gate?: (() => string | null) | null) => void (gateOf = gate),
  }
  let login: any = { kind: 'apiKey', baseUrl: 'https://openrouter.ai/api/v1' }
  const { server, fake } = setup(undefined, { proxy, login: () => login, gate: (model, endpoint) => `${model} at ${endpoint}` })
  const proc = codexProcess(server, { ...chatOn('gpt-asked'), resume: null })
  proc.send({ text: 'hi', images: [] })
  for (let i = 0; i < 100 && !fake.requests.some((r) => r.method === 'turn/start'); i++) await settle()
  // The owner changes the choice while the turn runs: the turn goes on at the old endpoint.
  login = { kind: 'chatgpt' }
  assert.equal(gateOf!(), 'gpt-x at https://openrouter.ai/api/v1')
  proc.close()
})

const chatOn = (model: string) => ({
  scope: { kind: 'chat' as const, sessionId: 's1' },
  cwd: tmp(),
  model,
  baseInstructions: '',
  resume: { conversationId: 'openrouter:th-old', lastTurnId: null },
  ask: async () => null,
  imageDir: tmp(),
  log: () => {},
})

/** An OpenRouter chat goes on with the model `new`, and Codex still has its thread open with `old` for the first `times` answers. */
async function resumesOn(times: number) {
  let asked = 0
  const bound: (string | null)[] = []
  const proxy = {
    ...fakeProxy().proxy,
    bindThread: (_key: string, _id: string, _scope: unknown, gate?: (() => string | null) | null) => void bound.push(gate!()),
  }
  const { server, fake } = setup(
    (method) => {
      if (method === 'thread/resume') return { thread: { id: 'th-old' }, model: ++asked > times ? 'new' : 'old' }
      if (method === 'mcpServerStatus/list') return { data: [] }
      return method === 'turn/start' ? { turn: { id: 'tu-1' } } : {}
    },
    { proxy, company: 'openrouter', gate: (model) => model },
  )
  const proc = codexProcess(server, chatOn('new'))
  proc.send({ text: 'hi', images: [] })
  const events = await collect(proc, (e) => e.type === 'init' || e.type === 'result')
  await settle()
  const methods = fake.requests.map((r) => r.method).filter((method) => /^(thread|turn)\//.test(method))
  return { proc, bound, methods, last: events.at(-1) as any }
}

test('OpenRouter: a thread that Codex still has open on the old model is let go and opened again before a turn starts', async () => {
  const { proc, bound, methods, last } = await resumesOn(2)
  assert.deepEqual([last.type, last.model], ['init', 'new'])
  assert.deepEqual(methods, ['thread/resume', 'thread/unsubscribe', 'thread/resume', 'thread/unsubscribe', 'thread/resume', 'turn/start'])
  assert.deepEqual([...new Set(bound)], ['new'])
  proc.close()
})

test('after a Stop while the thread did not open, the next message asks Codex again', async () => {
  const stopped = async (company: 'codex' | 'openrouter') => {
    const t = await codexManager({ codex: company === 'codex', openRouter: company === 'openrouter', sdkSessionId: `${company}:th-old` })
    t.store.updateSession(t.S, { provider: company, model: 'z-ai/glm-5.4' })
    const { answer } = t.fake
    // OpenRouter: Codex keeps the old model. Codex: it is still closing the thread.
    if (company === 'codex')
      t.fake.answer = (method, params) =>
        method === 'thread/resume' ? { __error: { code: -32600, message: 'thread th-old is closing' } } : answer(method, params)
    const count = (method: string) => t.fake.requests.filter((r) => r.method === method).length
    t.manager.submit(t.S, { text: 'hi', images: [] })
    await t.until(() => count('thread/resume') > 0)
    const stop = t.manager.interrupt(t.S)
    for (let i = 0; i < 4 && t.events('turn.completed').length === 0; i++) await t.until(() => t.events('turn.completed').length > 0)
    await stop
    assert.equal(t.events('turn.completed').at(-1).status, 'interrupted')
    const before = count('thread/resume')
    t.manager.submit(t.S, { text: 'again', images: [] })
    await t.until(() => count('thread/resume') > before)
    assert.ok(count('thread/resume') > before, company)
    assert.equal(count('turn/start'), 0)
    t.manager.shutdown()
  }
  await Promise.all([stopped('codex'), stopped('openrouter')])
})

test('OpenRouter: a Stop before the first turn of a new chat keeps its process, as Codex has nothing of the thread to resume', async () => {
  const t = await codexManager({ codex: false, openRouter: true })
  t.store.updateSession(t.S, { provider: 'openrouter', model: 'gpt-x' })
  t.fake.held.add('mcpServerStatus/list')
  t.manager.submit(t.S, { text: 'hi', images: [] })
  await t.until(() => t.fake.requests.some((r) => r.method === 'mcpServerStatus/list'))
  const stop = t.manager.interrupt(t.S)
  t.fake.release()
  await stop
  await t.until(() => t.events('turn.completed').length > 0)
  t.manager.submit(t.S, { text: 'again', images: [] })
  await t.until(() => t.fake.requests.some((r) => r.method === 'turn/start'))
  const methods = t.fake.requests.map((r) => r.method).filter((method) => /^(thread|turn)\//.test(method))
  assert.deepEqual(methods, ['thread/start', 'turn/start'])
  assert.equal(t.events('error').length, 0)
  t.manager.shutdown()
})

test('a thread that Codex closes at this moment is opened again, and a message that waited too long says what to do', async () => {
  const answers = (closing: number, company: 'codex' | 'openrouter') => {
    let asked = 0
    return setup(
      (method) => {
        if (method === 'thread/resume')
          return ++asked > closing
            ? { thread: { id: 'th-old' }, model: 'new' }
            : { __error: { code: -32600, message: 'thread th-old is closing; retry thread/resume after the thread is closed' } }
        if (method === 'mcpServerStatus/list') return { data: [] }
        return method === 'turn/start' ? { turn: { id: 'tu-1' } } : {}
      },
      { company },
    )
  }
  const last = async (closing: number, company: 'codex' | 'openrouter') => {
    const { server, fake } = answers(closing, company)
    const proc = codexProcess(server, { ...chatOn('new'), resume: { conversationId: `${company}:th-old`, lastTurnId: null } })
    proc.send({ text: 'hi', images: [] })
    const event = (await collect(proc, (e) => e.type === 'init' || e.type === 'result')).at(-1) as any
    await settle()
    proc.close()
    return { event, turns: fake.requests.filter((r) => r.method === 'turn/start').length }
  }
  const [codex, router, never] = await Promise.all([last(1, 'codex'), last(2, 'openrouter'), last(Infinity, 'codex')])
  assert.deepEqual([codex.event.type, codex.turns, router.event.type, router.turns], ['init', 1, 'init', 1])
  assert.deepEqual([never.event.result.error, never.turns], ['This chat is not ready yet. Send your message again.', 0])
})

test('OpenRouter: no turn starts on another model than the one that was asked for', async () => {
  const { bound, methods, last } = await resumesOn(Infinity)
  assert.match(last.result.error, /did not change to its new model yet\. Send your message again/)
  assert.deepEqual([last.result.ownWords, last.result.chatOver], [true, false])
  assert.deepEqual([bound, methods.includes('turn/start'), methods.at(-1)], [[], false, 'thread/unsubscribe'])
})

test('a chat that opens a thread waits until the process before it let the thread go', async () => {
  const { server, fake } = setup()
  const first = codexProcess(server, { ...chatOn('gpt-x'), resume: { conversationId: 'codex:th-old', lastTurnId: null } })
  await collect(first, (e) => e.type === 'init')
  fake.held.add('thread/unsubscribe')
  first.close()
  const second = codexProcess(server, { ...chatOn('gpt-x'), resume: { conversationId: 'codex:th-old', lastTurnId: null } })
  await settle()
  const resumes = () => fake.requests.filter((r) => r.method === 'thread/resume').length
  assert.equal(resumes(), 1)
  fake.release()
  await collect(second, (e) => e.type === 'init')
  assert.equal(resumes(), 2)
  second.close()
})

test('runtimeOf, for GET /sessions/:id: a chat keeps the runtime of its conversation; a chat with none follows new chats', async () => {
  const fresh = await codexManager({ codex: true })
  const session = () => fresh.store.getSession(fresh.S)!
  assert.equal(fresh.manager.runtimeOf(session()), 'codex')
  fresh.manager.setNewRuntime('claude')
  assert.equal(fresh.manager.runtimeOf(session()), 'claude')
  const onCodex = await codexManager({ codex: true, sdkSessionId: 'codex:th-1' })
  onCodex.manager.setNewRuntime('claude')
  assert.equal(onCodex.manager.runtimeOf(onCodex.store.getSession(onCodex.S)!), 'codex')
  const onClaude = await codexManager({ codex: true, sdkSessionId: 'a-claude-session-id' })
  assert.equal(onClaude.manager.runtimeOf(onClaude.store.getSession(onClaude.S)!), 'claude')
  // A process of the chat runs: its runtime, though the chat has no conversation id yet and new chats moved to Codex.
  fresh.manager.setNewRuntime('claude')
  const live = (fresh.manager as any).live as Map<string, unknown>
  live.set(fresh.S, { runtime: 'claude' })
  fresh.manager.setNewRuntime('codex')
  assert.equal(fresh.manager.runtimeOf(session()), 'claude')
  live.delete(fresh.S)
  assert.equal(fresh.manager.runtimeOf(session()), 'codex')
  const codexGone = await codexManager({ codex: false, sdkSessionId: 'codex:th-old' })
  assert.equal(codexGone.manager.runtimeOf(codexGone.store.getSession(codexGone.S)!), 'codex', 'its turn says Codex does not run')
  const onGemini = await codexManager({ codex: true, sdkSessionId: 'gemini:s-1' })
  assert.equal(onGemini.manager.runtimeOf(onGemini.store.getSession(onGemini.S)!), 'gemini')
  for (const m of [fresh, onCodex, onClaude, codexGone, onGemini]) m.manager.shutdown()
})

test('Stop or close before the answer to turn/start: the turn is interrupted when its id comes', async () => {
  const { fake, server } = setup()
  const base = {
    scope: { kind: 'chat', sessionId: 's1' } as const,
    cwd: tmp(),
    model: null,
    baseInstructions: '',
    resume: null,
    ask: async () => null,
    imageDir: tmp(),
    log: () => {},
  }
  const proc = codexProcess(server, base)
  await collect(proc, (e) => e.type === 'init')
  fake.held.add('turn/start')
  proc.send({ text: 'hi', images: [] })
  for (let i = 0; i < 50 && !fake.requests.some((r) => r.method === 'turn/start'); i++) await settle()
  await proc.interrupt()
  assert.equal(fake.requests.filter((r) => r.method === 'turn/interrupt').length, 0, 'no turn id yet')
  fake.release()
  for (let i = 0; i < 50 && !fake.requests.some((r) => r.method === 'turn/interrupt'); i++) await settle()
  assert.deepEqual(fake.requests.find((r) => r.method === 'turn/interrupt')!.params, { threadId: 'th-1', turnId: 'tu-1' })
  proc.close()
})

test('a thread Codex does not have is a missing conversation; any other refusal is not', async () => {
  for (const [message, missing] of [
    ['no rollout found for thread id th-old', true],
    ['invalid session id: invalid character', true],
    ['turn tu-0 not found', false],
  ] as const) {
    const { server } = setup((method) => {
      if (method === 'thread/fork') return { __error: { code: -32600, message } }
      return {}
    })
    const proc = codexProcess(server, {
      scope: { kind: 'chat', sessionId: 's1' },
      cwd: tmp(),
      model: null,
      baseInstructions: '',
      resume: { conversationId: 'codex:th-old', lastTurnId: 'tu-0' },
      ask: async () => null,
      imageDir: tmp(),
      log: () => {},
    })
    const events = []
    for await (const batch of proc) events.push(...batch)
    assert.equal(/no conversation found/.test((events.at(-1) as any).result.error), missing, message)
  }
})

test('the OpenAI key is kept from the Claude CLI; view_image is off; token counts of a resumed thread', async () => {
  const guard = await import('../src/guard.ts')
  const forClaude = guard.childEnv({ PATH: '/bin', OPENAI_API_KEY: 'sk-fake', OPENAI_BASE_URL: 'https://gw.example/v1' })
  assert.equal(forClaude.OPENAI_API_KEY, undefined)
  assert.equal(forClaude.OPENAI_BASE_URL, undefined)
  assert.ok(codexConfigToml({ model: null, login: { kind: 'chatgpt' }, mcpServers: {} }).includes('view_image = false'))
  const m = new CodexMapper('codex:th-1')
  m.apply({ method: 'turn/started', params: { turn: { id: 'tu-1' } } })
  m.apply({
    method: 'thread/tokenUsage/updated',
    params: { tokenUsage: { total: { inputTokens: 5000, outputTokens: 900 }, last: { inputTokens: 300, outputTokens: 40 } } },
  })
  const [ev] = m.apply({ method: 'turn/completed', params: { turn: { id: 'tu-1', status: 'completed' } } }) as any[]
  assert.deepEqual(ev.result.usage, { inputTokens: 300, outputTokens: 40 }, 'not the whole thread')
})

test('turn images a crash left are removed when Codex starts', async () => {
  const { SessionManager } = await import('../src/agent.ts')
  const { Store } = await import('../src/store.ts')
  const { server, home } = setup()
  const imageDir = join(home, 'images')
  mkdirSync(imageDir)
  writeFileSync(join(imageDir, 'old.png'), 'x')
  const manager = new SessionManager(
    new Store(':memory:'),
    { agentCwd: home, worktreesDir: '/x', mcp: { servers: {} } } as any,
    () => {},
    {} as any,
  )
  manager.useCodex({ server, imageDir })
  assert.equal(existsSync(join(imageDir, 'old.png')), false)
})

test('the file tools folder of a Codex chat: its own worktree, a shared one too; none in the live checkout or for a job', async () => {
  const t = await codexManager({ codex: true })
  const host = t.host()
  const live = (manager: unknown) => (manager as any).live as Map<string, unknown>
  assert.equal(host.folder({ kind: 'chat', sessionId: t.S }), null, 'no live chat')
  live(t.manager).set(t.S, { sessionId: t.S, cwd: '/work/chats/x' })
  const folder = host.folder({ kind: 'chat', sessionId: t.S })
  assert.equal(folder.dir, '/work/chats/x')
  assert.equal(folder.writable, true)
  assert.equal(typeof folder.files.write, 'function')
  live(t.manager).set(t.S, { sessionId: t.S, cwd: t.home })
  assert.equal(host.folder({ kind: 'chat', sessionId: t.S }), null, 'never the live checkout')
  live(t.manager).set(t.S, { sessionId: t.S, cwd: '/work/chats/x' })
  ;(t.manager as any).cfg.agentUser = { user: 'claude', shellUser: 'agent', runDir: '/run' }
  // A workspace the shell user shares: the file tools run as the shell user (agent-user.ts agentRun).
  assert.equal(host.folder({ kind: 'chat', sessionId: t.S }).dir, '/work/chats/x', 'a workspace the shell user shares')
  ;(t.manager as any).cfg.agentUser = { user: 'claude', shellUser: null, runDir: '/run' }
  assert.equal(host.folder({ kind: 'chat', sessionId: t.S }).writable, true, 'as the agent user')
  assert.equal(host.folder({ kind: 'job', jobId: 'j1' }), null)
  live(t.manager).clear()
  t.manager.shutdown()
})

test('a chat still opening when the server list changes keeps its app-server', async () => {
  let n = 0
  const { server, envs, fakes } = setup((method) => {
    if (method === 'thread/start') return { thread: { id: `th-${++n}` }, model: 'gpt-x' }
    if (method === 'mcpServerStatus/list') return { data: [] }
    return {}
  })
  let servers: Record<string, any> = {}
  ;(server.opts as any).servers = () => servers
  const base = {
    scope: { kind: 'chat', sessionId: 's1' } as const,
    cwd: tmp(),
    model: null,
    baseInstructions: '',
    resume: null,
    ask: async () => null,
    imageDir: tmp(),
    log: () => {},
  }
  let killed = 0
  fakes[0]!.kill = function () {
    killed++
    FakeCodex.prototype.kill.call(this)
  }
  fakes[0]!.held.add('thread/start')
  const a = codexProcess(server, base)
  for (let i = 0; i < 50 && !fakes[0]!.requests.some((r) => r.method === 'thread/start'); i++) await settle()
  servers = { zernio: { type: 'http', url: 'https://zernio.example/mcp' } }
  const b = codexProcess(server, base)
  await collect(b, (e) => e.type === 'init')
  assert.equal(envs.length, 2)
  assert.equal(killed, 0, 'the opening chat counts')
  fakes[0]!.release()
  await collect(a, (e) => e.type === 'init')
  assert.equal(killed, 0)
  a.close()
  await settle()
  assert.equal(killed, 1, 'then it stops with its last thread')
  b.close()
})

test('a card the proxy ends without an answer puts the chat back to running', async () => {
  const t = await codexManager({ codex: true })
  const host = t.host()
  t.manager.submit(t.S, { text: 'hi', images: [] })
  await t.until(() => t.fake.requests.some((r) => r.method === 'turn/start'))
  const stop = new AbortController()
  const asked = host.ask({ sessionId: t.S, toolName: 'mcp__zernio__posts_create', input: {}, toolUseId: 'call-2', signal: stop.signal })
  await t.until(() => t.events('request.opened').length > 0)
  assert.equal(t.store.getSession(t.S)!.status, 'waiting')
  stop.abort()
  assert.equal((await asked).allow, false)
  assert.equal(t.store.getSession(t.S)!.status, 'running')
  t.manager.shutdown()
})

test('a chat on an old app-server that fails to open stops it; a start that failed at once is tried again', async () => {
  let n = 0
  const failing = tmp()
  const { server, envs, fakes } = setup((method, params) => {
    if (method === 'thread/start')
      return params.cwd === failing ? { __error: { code: -32603, message: 'busy' } } : { thread: { id: `th-${++n}` }, model: 'gpt-x' }
    if (method === 'mcpServerStatus/list') return { data: [] }
    return {}
  })
  let servers: Record<string, any> = {}
  ;(server.opts as any).servers = () => servers
  const base = {
    scope: { kind: 'chat', sessionId: 's1' } as const,
    cwd: tmp(),
    model: null,
    baseInstructions: '',
    resume: null,
    ask: async () => null,
    imageDir: tmp(),
    log: () => {},
  }
  let killed = 0
  fakes[0]!.kill = function () {
    killed++
    FakeCodex.prototype.kill.call(this)
  }
  fakes[0]!.held.add('thread/start')
  const a = codexProcess(server, { ...base, cwd: failing })
  for (let i = 0; i < 50 && !fakes[0]!.requests.some((r) => r.method === 'thread/start'); i++) await settle()
  servers = { zernio: { type: 'http', url: 'https://zernio.example/mcp' } }
  const b = codexProcess(server, base)
  await collect(b, (e) => e.type === 'init')
  fakes[0]!.release()
  for await (const _ of a);
  for (let i = 0; i < 50 && killed === 0; i++) await settle()
  assert.equal(killed, 1, 'the old app-server stops when its only opening chat fails')
  b.close()
  assert.equal(envs.length, 2)

  // A start that fails before its first await: the API key is gone.
  const broken = setup()
  ;(broken.server.opts as any).login = { kind: 'apiKey', baseUrl: null }
  let key: string | null = null
  ;(broken.server.opts as any).apiKey = () => key
  await assert.rejects(broken.server.connection(), /no OpenAI|there is none/)
  key = 'sk-fake'
  await broken.server.connection()
  assert.equal(broken.envs.length, 1, 'tried again, and started')
})

test('codexOnce: one turn on a thread Codex does not keep, never bound in the proxy, and its last answer', async () => {
  const { codexOnce } = await import('../src/runtime/codex.ts')
  const { fake, server, calls } = setup()
  const answer = async (turn: Record<string, unknown>) => {
    for (let i = 0; i < 50 && !fake.requests.some((r) => r.method === 'turn/start'); i++) await settle()
    fake.notify('item/completed', { threadId: 'th-1', turnId: 'tu-1', item: { type: 'agentMessage', id: 'a', text: 'first' } })
    fake.notify('item/completed', { threadId: 'th-1', turnId: 'tu-1', item: { type: 'agentMessage', id: 'b', text: 'Ad budget' } })
    fake.notify('turn/completed', { threadId: 'th-1', turn: { id: 'tu-1', ...turn } })
  }
  const asked = codexOnce(server, { cwd: '/empty', instructions: 'Name it.', text: 'hello', outputSchema: { type: 'object' } })
  await answer({ status: 'completed' })
  assert.equal(await asked, 'Ad budget')
  const start = fake.requests.find((r) => r.method === 'thread/start')!.params
  assert.equal(start.ephemeral, true)
  assert.equal(start.baseInstructions, 'Name it.')
  assert.deepEqual(fake.requests.find((r) => r.method === 'turn/start')!.params.outputSchema, { type: 'object' })
  for (let i = 0; i < 50 && !fake.requests.some((r) => r.method === 'thread/unsubscribe'); i++) await settle()
  assert.ok(fake.requests.some((r) => r.method === 'thread/unsubscribe'))
  assert.equal(calls.filter((c) => c.startsWith('bind ')).length, 0, 'no tools: the proxy refuses a thread it does not know')

  fake.requests.length = 0
  const failed = codexOnce(server, { cwd: '/empty', instructions: 'Name it.', text: 'hello' })
  await answer({ status: 'failed', error: { message: 'usage limit' } })
  await assert.rejects(failed, /usage limit/)
})

test('the startup check of a Codex install: its MCP servers, and a server that is not configured stops the start', async () => {
  const { probeCodexConnectors, ConnectorError } = await import('../src/agent.ts')
  let listed = [{ name: 'zernio', runtimeStatus: 'connected' }]
  const { server, fake } = setup((method) => {
    if (method === 'thread/start') return { thread: { id: 'th-1' }, model: 'gpt-x' }
    if (method === 'mcpServerStatus/list') return { data: listed }
    return {}
  })
  const cfg = { agentCwd: '/company', mcp: { servers: { zernio: { type: 'http', url: 'https://zernio.example/mcp' } } } } as any
  assert.deepEqual(await probeCodexConnectors(cfg, server), [{ name: 'zernio', status: 'connected' }])
  assert.equal(fake.requests.find((r) => r.method === 'thread/start')!.params.ephemeral, true)
  listed = [...listed, { name: 'gmail', runtimeStatus: 'connected' }]
  await assert.rejects(probeCodexConnectors(cfg, server), ConnectorError)
})

test('the state of an MCP server on Codex has the words that the chat shows', async () => {
  const states = ['connected', 'authenticationRequired', 'cancelled', 'failed', 'starting', undefined]
  const { server } = setup((method) => {
    if (method === 'thread/start') return { thread: { id: 'th-1' }, model: 'gpt-x' }
    if (method === 'mcpServerStatus/list') return { data: states.map((runtimeStatus) => ({ name: 'zernio', runtimeStatus })) }
    return {}
  })
  const shown = (await checkCodexServers(server, '/company')).map(({ status }) => status)
  assert.deepEqual(shown, ['connected', 'needs-auth', 'failed', 'failed', 'starting', 'pending'])
})

test('titles on a Codex install: Codex writes the title, and the Claude CLI is not started', async () => {
  const { titleWriter } = await import('../src/titles.ts')
  const { fake, server } = setup()
  const run = mock.fn(() => {
    throw new Error('not on Codex')
  })
  // A getter, read at each title (a runtime chosen while the service runs), works as the server does.
  let current: typeof server | null = null
  const write = titleWriter(
    { agentUser: null, titleModel: 'claude-haiku' } as any,
    () => {},
    run as any,
    () => current,
  )
  await assert.rejects(write('before Codex runs'))
  assert.equal(run.mock.callCount(), 1, 'no Codex yet: Claude writes it')
  current = server
  const title = write('How did the Black Friday ads do?')
  for (let i = 0; i < 50 && !fake.requests.some((r) => r.method === 'turn/start'); i++) await settle()
  fake.notify('item/completed', { threadId: 'th-1', turnId: 'tu-1', item: { type: 'agentMessage', id: 'a', text: '"Black Friday ads."' } })
  fake.notify('turn/completed', { threadId: 'th-1', turn: { id: 'tu-1', status: 'completed' } })
  assert.equal(await title, 'Black Friday ads')
  assert.equal(run.mock.callCount(), 1)
  assert.equal(fake.requests.find((r) => r.method === 'thread/start')!.params.baseInstructions.startsWith('You name a chat'), true)
})

test('the startup check of a Codex install, in the order of main.ts, with the real MCP proxy', async () => {
  const { McpProxy } = await import('../src/mcp-proxy.ts')
  const { SessionManager, probeCodexConnectors } = await import('../src/agent.ts')
  const { Store } = await import('../src/store.ts')
  const servers = { zernio: { type: 'http', url: 'https://zernio.example/mcp' } } as any
  const proxy = new McpProxy(servers, 'http://127.0.0.1:8787')
  const fake = new FakeCodex()
  fake.answer = (method) => {
    if (method === 'thread/start') return { thread: { id: 'th-1' }, model: 'gpt-x' }
    if (method === 'mcpServerStatus/list') return { data: [{ name: 'zernio', runtimeStatus: 'connected' }] }
    return {}
  }
  const home = tmp()
  const server = new CodexServer({
    bin: 'codex',
    home,
    model: null,
    login: { kind: 'chatgpt' },
    proxy,
    servers: () => servers,
    log: () => {},
    version: 't',
    start: async () => new CodexRpc(fake),
  })
  const cfg = { agentCwd: home, worktreesDir: '/nonexistent', mcp: { servers }, mcpProxy: proxy, callbackApps: {} } as any
  // Without the chats as its host, the proxy refuses to start an agent process: main.ts calls useCodex first.
  await assert.rejects(probeCodexConnectors(cfg, server), /no host/)
  const manager = new SessionManager(new Store(':memory:'), cfg, () => {}, {} as any)
  manager.useCodex({ server, imageDir: join(home, 'images') })
  assert.deepEqual(await probeCodexConnectors(cfg, server), [{ name: 'zernio', status: 'connected' }])
  await server.stop()
})

test('codexFromEnv gives Codex the names of the own servers, so a job starts with each of them off', async () => {
  const { McpProxy } = await import('../src/mcp-proxy.ts')
  const { CustomMcp } = await import('../src/custom-mcp.ts')
  const { codexOnce } = await import('../src/runtime/codex.ts')
  const servers = { zernio: { type: 'http', url: 'https://zernio.example/mcp' } } as any
  const mcpProxy = new McpProxy(servers, 'http://127.0.0.1:8787')
  mcpProxy.setHost({ chat: () => null, folder: () => null, ask: async () => ({ allow: false }) })
  const customMcp = new CustomMcp()
  mcpProxy.setCustom(customMcp)
  const tool = { name: 'search', remote: 'search', description: '', inputSchema: { type: 'object' }, rule: 'ask' as const }
  const own = (name: string) => ({ id: name, name, url: `https://${name}.example/mcp`, headers: {}, ownNetwork: false, tools: [tool] })
  customMcp.use([own('docs'), own('shop')])
  const env = { MADISON_PROVIDER: 'codex', OPENAI_API_KEY: 'made-up' }
  const { server } = codexFromEnv(env, { dataDir: tmp(), mcp: { servers }, mcpProxy, customMcp }, () => {}, 't')!
  const fake = new FakeCodex()
  fake.answer = (method) =>
    method === 'thread/start' ? { thread: { id: 'th-1' } } : method === 'turn/start' ? { turn: { id: 'tu-1' } } : {}
  server.opts.start = async () => new CodexRpc(fake)
  const running = codexOnce(server, { cwd: '/empty', instructions: 'A job.', text: 'go', scope: { kind: 'job', jobId: 'e'.repeat(24) } })
  for (let i = 0; i < 50 && !fake.requests.some((r) => r.method === 'turn/start'); i++) await settle()
  assert.deepEqual(fake.requests.find((r) => r.method === 'thread/start')!.params.config, {
    'mcp_servers.custom-docs.enabled': false,
    'mcp_servers.custom-shop.enabled': false,
  })
  endTurn(fake, { answer: 'done' })
  await running
  await server.stop()
})

test("a person's own MCP server on Codex: one program runs chats and jobs, so Madison asks for it to be off in a job and a scheduled run, and each call of the job is refused", async () => {
  const { McpProxy, THREAD_HEADER } = await import('../src/mcp-proxy.ts')
  const { CustomMcp } = await import('../src/custom-mcp.ts')
  const { codexOnce } = await import('../src/runtime/codex.ts')
  const zernio = { zernio: { type: 'http', url: 'https://zernio.example/mcp' } } as any
  const proxy = new McpProxy(zernio, 'http://127.0.0.1:8787')
  const custom = new CustomMcp()
  const tool = { name: 'search', remote: 'search', description: '', inputSchema: { type: 'object' }, rule: 'allow' as const }
  custom.use([{ id: '1', name: 'docs', url: 'https://docs.example/mcp', headers: {}, ownNetwork: false, tools: [tool] }])
  proxy.setCustom(custom)
  let cards = 0
  proxy.setHost({ chat: () => null, folder: () => null, ask: async () => (cards++, { allow: true }) })
  // The key that the app-server gets for the proxy: a call of Codex carries it, with its thread.
  let key = ''
  const watched: CodexProxy = {
    processServers: (all) => {
      const run = proxy.processServers(all, { threadHeader: true })
      key = run.key
      return run
    },
    bindThread: (k, thread, scope) => proxy.bindThread(k, thread, scope),
    unbindThread: (k, thread) => proxy.unbindThread(k, thread),
  }
  const { home, fake, server } = setup(undefined, {
    proxy: watched,
    servers: () => ({ ...zernio, ...custom.configs() }),
    chatOnly: () => Object.keys(custom.configs()),
  })
  const running = codexOnce(server, {
    cwd: '/empty',
    instructions: 'A job.',
    text: 'go',
    scope: { kind: 'job', jobId: 'e'.repeat(24) },
  })
  for (let i = 0; i < 50 && !fake.requests.some((r) => r.method === 'turn/start'); i++) await settle()
  assert.match(readFileSync(join(home, 'config.toml'), 'utf8'), /mcp_servers\.custom-docs\]/)
  const res = await proxy.handle(
    new Request('http://x/mcp-proxy/custom-docs', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', [THREAD_HEADER]: 'th-1' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search', arguments: {} } }),
    }),
    'custom-docs',
  )
  const answer = JSON.parse(await res.text())
  assert.match(JSON.stringify(answer), /\bjobs?\b/i)
  assert.equal(cards, 0)
  endTurn(fake, { answer: 'done' })
  await running
  // The settings that Madison sends. Whether Codex obeys them is not what a fake can show.
  const off = { 'mcp_servers.custom-docs.enabled': false }
  const started = () => fake.requests.filter((r) => r.method.startsWith('thread/') && r.method !== 'thread/unsubscribe').at(-1)!
  assert.deepEqual(started().params.config, off)
  const open = async (forRun: boolean, resume: { conversationId: string; lastTurnId: string | null } | null) => {
    const seen = fake.requests.length
    const chat = codexProcess(server, {
      scope: { kind: 'chat', sessionId: 'c'.repeat(24) },
      cwd: '/work',
      model: null,
      baseInstructions: '',
      forRun,
      resume,
      ask: async () => null,
      imageDir: tmp(),
      log: () => {},
    })
    for (let i = 0; i < 50 && !fake.requests.slice(seen).some((r) => /^thread\/(start|resume|fork)$/.test(r.method)); i++) await settle()
    const { method, params } = started()
    chat.close()
    await settle()
    return [method, params.config]
  }
  const old = { conversationId: 'codex:th-old', lastTurnId: null }
  assert.deepEqual(await open(true, null), ['thread/start', off])
  assert.deepEqual(await open(true, old), ['thread/resume', off])
  assert.deepEqual(await open(true, { ...old, lastTurnId: 'tu-1' }), ['thread/fork', off])
  assert.deepEqual(await open(false, null), ['thread/start', undefined])
  assert.deepEqual(await open(false, old), ['thread/resume', undefined])
  await server.stop()
})

test('a thread without the own servers keeps the settings of its model', async () => {
  const { codexOnce } = await import('../src/runtime/codex.ts')
  const own = { 'custom-docs': { type: 'http', url: 'http://custom.invalid/1' } } as any
  const { proxy } = fakeProxy()
  const { fake, server } = setup(undefined, {
    proxy: { ...proxy, processServers: (all) => ({ ...proxy.processServers(all), servers: { ...own } }) },
    servers: () => own,
    chatOnly: () => Object.keys(own),
    threadConfig: () => ({ model_context_window: 64_000 }),
  })
  const running = codexOnce(server, { cwd: '/empty', instructions: 'A job.', text: 'go' })
  for (let i = 0; i < 50 && !fake.requests.some((r) => r.method === 'turn/start'); i++) await settle()
  assert.deepEqual(fake.requests.find((r) => r.method === 'thread/start')!.params.config, {
    model_context_window: 64_000,
    'mcp_servers.custom-docs.enabled': false,
  })
  endTurn(fake, { answer: 'done' })
  await running
  await server.stop()
})

test('the chats on OpenRouter get the own servers too, for chats only', async () => {
  const { OpenRouterApi, openRouterFromEnv } = await import('../src/runtime/openrouter.ts')
  const own = { 'custom-docs': { type: 'http', url: 'http://custom.invalid/1' } } as any
  const zernio = { zernio: { type: 'http', url: 'https://zernio.example/mcp' } } as any
  const settings = { OPENROUTER_API_KEY: 'made-up' }
  const optionsWith = (customMcp: { configs: () => any } | null) => {
    const cfg = { dataDir: tmp(), mcp: { servers: zernio }, mcpProxy: fakeProxy().proxy as any, customMcp }
    return openRouterFromEnv(settings, cfg, () => {}, 't', {
      api: new OpenRouterApi(settings),
      target: null,
      model: () => 'test/model',
      contextOf: () => null,
      gate: () => null,
      onKey: () => {},
    }).server.opts
  }
  const on = optionsWith({ configs: () => own })
  assert.deepEqual(on.servers(), { ...zernio, ...own })
  assert.deepEqual(on.chatOnly?.(), ['custom-docs'])
  const off = optionsWith(null)
  assert.deepEqual(off.servers(), zernio)
  assert.deepEqual(off.chatOnly?.(), [])
})

test('a chat on Codex: its scheduled run gets a process of its own with the own servers off, and the next message one with them', async () => {
  const { SessionManager } = await import('../src/agent.ts')
  const { Store } = await import('../src/store.ts')
  const { isUnattendedTurn } = await import('../src/agent-actions.ts')
  const { UNATTENDED_MARK } = await import('@madison/chat-tools')
  const own = { 'custom-docs': { type: 'http', url: 'http://custom.invalid/1' } } as any
  const { proxy } = fakeProxy()
  const withOwn: CodexProxy = { ...proxy, processServers: (all) => ({ ...proxy.processServers(all), servers: { ...own } }) }
  const answer = (method: string, params: any) => {
    if (/^thread\/(start|resume)$/.test(method)) return { thread: { id: 'th-1' }, model: 'gpt-x' }
    if (method === 'mcpServerStatus/list') return { data: [{ name: 'custom-docs', runtimeStatus: 'connected' }] }
    return method === 'turn/start' ? { turn: { id: `tu-${params.threadId}` } } : {}
  }
  const { fake, server, home } = setup(answer, { proxy: withOwn, servers: () => own, chatOnly: () => Object.keys(own) })
  const S = 'c'.repeat(24)
  const store = new Store(':memory:')
  store.createSession({ id: S, userEmail: 'a@example.com', permissionMode: 'default', model: null })
  const cfg = {
    token: 't'.repeat(32),
    agentCwd: home,
    worktreesDir: '/nonexistent',
    mcp: { servers: {} },
    customMcp: { configs: () => own, turnStarted: () => {}, isUnattended: (id: string) => isUnattendedTurn(store, id) },
    sessionIdleMs: 60_000,
    maxLiveSessions: 4,
  } as any
  const lines: string[] = []
  const manager = new SessionManager(store, cfg, (l) => lines.push(l), {
    ensure: () => {
      throw new Error('no worktree in this test')
    },
  } as any)
  manager.useCodex({ server, imageDir: join(home, 'images') })
  const turns = () => fake.requests.filter((r) => r.method === 'turn/start')
  for (const [n, text] of ['hello', `${UNATTENDED_MARK} the daily run`, 'and now I write again'].entries()) {
    store.append(S, 'user.message', { messageId: `m${n}`, text, images: [], userEmail: 'a@example.com' })
    manager.submit(S, { text, images: [] })
    for (let i = 0; i < 50 && turns().length === n; i++) await settle()
    assert.equal(turns().length, n + 1, lines.join('\n'))
    const threadId = turns().at(-1)!.params.threadId
    fake.notify('turn/started', { threadId, turn: { id: 'tu-th-1' } })
    fake.notify('turn/completed', { threadId, turn: { id: 'tu-th-1', status: 'completed' } })
    const ended = () => store.eventsAfter(S, 0).filter((e) => e.type === 'turn.completed').length
    for (let i = 0; i < 50 && ended() === n; i++) await settle()
  }
  const opened = fake.requests.filter((r) => /^thread\/(start|resume|fork)$/.test(r.method))
  assert.deepEqual(
    opened.map((r) => r.params.config),
    [undefined, { 'mcp_servers.custom-docs.enabled': false }, undefined],
  )
  manager.shutdown()
})

test('codexOnce: a stop ends the wait at any step; an app-server that ends fails the turn', async () => {
  const { codexOnce } = await import('../src/runtime/codex.ts')
  const { fake, server } = setup()
  fake.held.add('thread/start')
  const stop = new AbortController()
  const asked = codexOnce(server, { cwd: '/empty', instructions: 'Name it.', text: 'hello', signal: stop.signal })
  for (let i = 0; i < 50 && !fake.requests.some((r) => r.method === 'thread/start'); i++) await settle()
  stop.abort()
  await assert.rejects(asked, /stopped/)
  fake.release()
  for (let i = 0; i < 50 && !fake.requests.some((r) => r.method === 'thread/unsubscribe'); i++) await settle()
  assert.ok(
    fake.requests.some((r) => r.method === 'thread/unsubscribe'),
    'the thread is closed after the stop',
  )
  assert.equal(fake.requests.filter((r) => r.method === 'turn/start').length, 0, 'no turn after the stop')

  const lost = codexOnce(server, { cwd: '/empty', instructions: 'Name it.', text: 'hello', effort: 'low' })
  for (let i = 0; i < 50 && !fake.requests.some((r) => r.method === 'turn/start'); i++) await settle()
  assert.equal(fake.requests.find((r) => r.method === 'turn/start')!.params.effort, 'low')
  fake.kill()
  await assert.rejects(lost, /stopped/)
})

/** Runs one job on Codex to its end, with the fake app-server answering `answer` as the turn's last message. */
async function codexJob(
  kind: string,
  input: unknown,
  answer: string | Ending,
  opts: { loginNeeded?: boolean; access?: 'key' | 'login' } = {},
) {
  const { JobRunner } = await import('../src/jobs.ts')
  const { Store } = await import('../src/store.ts')
  const { fake, server, calls } = setup()
  const store = new Store(':memory:')
  const id = 'e'.repeat(24)
  store.insertJob({ id, kind, params: {} })
  const folders: [string, { writable: boolean } | null][] = []
  let slot: Promise<void> | undefined
  const codexRefused = mock.fn()
  const codexWorked = mock.fn()
  let accessIds = 0
  const manager = {
    codexRefused,
    codexWorked,
    // A new id at each call: the job's refusal and success must carry the one of its start.
    codexAccessId: () => `access-${++accessIds}`,
    codexAccessKind: () => opts.access ?? 'login',
    withSlot: (run: () => Promise<void>) => void (slot = run()),
    codexServer: server,
    brainFolder: (dir: string, writable: boolean) => ({ dir, files: {}, writable }),
    setJobFolder: (jobId: string, folder: { writable: boolean } | null) =>
      void folders.push([jobId, folder && { writable: folder.writable }]),
  }
  const settings = {
    callbackUrl: 'https://app.test',
    callbackToken: 'tok',
    agentCwd: tmp(),
    mcp: { servers: {}, own: {} },
    jobTimeoutMs: 60_000,
    callbackApps: {},
  } as any
  const login = { needed: opts.loginNeeded === true, onWorking: () => {}, worked: () => {}, refused: () => {} }
  const claude = mock.fn(() => {
    throw new Error('no Claude on a Codex install')
  })
  const lines: string[] = []
  const runner = new JobRunner(
    store,
    manager as never,
    { notifyJob: async () => {} } as never,
    settings,
    (line) => lines.push(line),
    (async () => new Response(JSON.stringify(input), { status: 200 })) as typeof fetch,
    login as never,
    claude as never,
  )
  runner.enqueue(id)
  for (let i = 0; i < 100 && !fake.requests.some((r) => r.method === 'turn/start'); i++) await settle()
  endTurn(fake, typeof answer === 'string' ? { answer } : answer)
  await slot
  return { job: store.getJob(id)!, id, fake, calls, folders, claude, lines, settings, codexRefused, codexWorked }
}

const AUDIT_INPUT = { audit: { id: 'a'.repeat(24) }, campaigns: [], items: [] }
const AUDIT_RESULT = { summary: 'Nothing worth an ad.', lostAmount: null, items: [], proposals: [], notes: [] }

test('a job on Codex: bound to its job in the proxy, its schema as the output schema, the same checks, the live checkout, no Claude', async () => {
  const { job, id, fake, calls, folders, claude, settings, codexWorked } = await codexJob(
    'keyword-audit',
    AUDIT_INPUT,
    JSON.stringify(AUDIT_RESULT),
  )
  assert.equal(job.status, 'succeeded', JSON.stringify(job.error))
  assert.equal(codexWorked.mock.callCount(), 1, 'a Codex answer clears a refused sign-in')
  assert.deepEqual(codexWorked.mock.calls[0]!.arguments, ['access-1'])
  assert.deepEqual(job.result, AUDIT_RESULT)
  assert.equal(job.costUsd, null, 'Codex reports no cost')
  assert.equal(claude.mock.callCount(), 0)
  assert.ok(calls.includes(`bind th-1 ${JSON.stringify({ kind: 'job', jobId: id })}`), calls.join('; '))
  assert.ok(calls.includes('unbind th-1'))
  const start = fake.requests.find((r) => r.method === 'thread/start')!.params
  assert.equal(start.ephemeral, true)
  assert.match(start.baseInstructions, /This is a job, not a chat/)
  const turn = fake.requests.find((r) => r.method === 'turn/start')!.params
  assert.deepEqual(refusedByOpenAi(turn.outputSchema, 'sent'), [])
  // A job reads the live checkout with Madison's file tools, which may not write there; it fetches no page.
  const prompt = JSON.stringify(turn.input)
  assert.doesNotMatch(prompt, /WebFetch|fetch_page|write_knowledge_file|With Edit and Write/)
  assert.deepEqual(folders, [
    [id, { writable: false }],
    [id, null],
  ])
  assert.equal(start.cwd, settings.agentCwd)
})

test('a job on Codex runs without a Claude login; an answer that is not JSON, empty or off the schema fails the job', async () => {
  const waited = await codexJob('keyword-audit', AUDIT_INPUT, JSON.stringify(AUDIT_RESULT), { loginNeeded: true })
  assert.equal(waited.job.status, 'succeeded', JSON.stringify(waited.job.error))
  const bad = await codexJob('keyword-audit', AUDIT_INPUT, 'Here is my answer.')
  assert.equal(bad.job.status, 'failed')
  assert.equal(bad.job.error?.code, 'invalid_result')
  const empty = await codexJob('keyword-audit', AUDIT_INPUT, '')
  assert.equal(empty.job.error?.code, 'internal')
  assert.match(empty.job.error?.message ?? '', /^Madison stopped with an error before she answered\. \(Error ID: [A-Z0-9]{8}\)$/)
  const off = await codexJob('keyword-audit', AUDIT_INPUT, JSON.stringify({ summary: 'x' }))
  assert.equal(off.job.error?.code, 'invalid_result')
  assert.match(off.job.error?.message ?? '', /^Madison's answer did not have the shape the app expects, .+ \(Error ID: [A-Z0-9]{8}\)$/)
})

/** The keywords strict structured output takes, as forModel leaves them. Anything else fails the test, so a new one is checked first. */
const STRICT_KEYWORDS = new Set(['type', 'required', 'additionalProperties', 'properties', 'description', 'items', 'enum', 'anyOf'])

const STRICT_TYPES = new Set(['string', 'number', 'boolean', 'integer', 'object', 'array', 'null'])
const typeOfValue = (value: unknown) => (value === null ? 'null' : typeof value)

/** Why strict structured output would refuse `node`: an empty list when it takes it. */
function strictProblems(node: any, at: string, inUnion = false): string[] {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) return [`${at}: not a schema`]
  const problems = Object.keys(node)
    .filter((word) => !STRICT_KEYWORDS.has(word))
    .map((word) => `${at}: ${word}`)
  // OpenAI: "schema must have a 'type' key", also beside an enum. Only a union has none.
  const types: unknown[] = node.type === undefined ? [] : [node.type].flat()
  if (types.length === 0 && node.anyOf === undefined) problems.push(`${at}: no type`)
  for (const type of types) if (!STRICT_TYPES.has(type as string)) problems.push(`${at}: type ${String(type)}`)
  for (const value of Array.isArray(node.enum) ? node.enum : [])
    if (!types.includes(typeOfValue(value)) && !(types.includes('integer') && Number.isInteger(value)))
      problems.push(`${at}: ${JSON.stringify(value)} is not of its type`)
  // OpenAI's page shows null in a list of types and in a union, never as the only type.
  if (types.length === 1 && types[0] === 'null' && !inUnion) problems.push(`${at}: only null`)
  if (types.includes('object') && Object.keys(node.properties ?? {}).length === 0) problems.push(`${at}: an object without properties`)
  if (types.includes('array') && node.items === undefined) problems.push(`${at}: a list without items`)
  if (node.type === 'object' || node.properties) {
    if (node.additionalProperties !== false) problems.push(`${at}: additionalProperties is not false`)
    const keys = Object.keys(node.properties ?? {})
    const required = [...(node.required ?? [])].sort()
    if (JSON.stringify(required) !== JSON.stringify([...keys].sort())) problems.push(`${at}: not every property is required`)
    for (const [key, value] of Object.entries(node.properties ?? {})) problems.push(...strictProblems(value, `${at}.${key}`))
  }
  if (node.items !== undefined) problems.push(...strictProblems(node.items, `${at}[]`))
  if (node.anyOf !== undefined)
    (node.anyOf as unknown[]).forEach((branch, i) => problems.push(...strictProblems(branch, `${at}|${i}`, true)))
  if (node.enum !== undefined && !Array.isArray(node.enum)) problems.push(`${at}: enum is not a list`)
  // Not on OpenAI's page: it can refuse a union of objects that start with the same property, unless its value tells them apart.
  const firsts = ((node.anyOf ?? []) as any[]).flatMap((b) => Object.entries(b?.properties ?? {}).slice(0, 1) as [string, any][])
  const told = firsts.map(([key, value]) => `${key}=${value.enum?.length === 1 ? JSON.stringify(value.enum[0]) : 'any'}`)
  if (new Set(told).size !== told.length) problems.push(`${at}: objects of a union start alike`)
  return problems
}

/** What OpenAI counts over a whole schema: its properties, its depth, its enum values and the characters of all names and values. */
function strictSizes(node: any, depth = 0): { properties: number; depth: number; values: number; longestEnum: number; chars: number } {
  const level = node.properties || node.items ? depth + 1 : depth
  const names = Object.keys(node.properties ?? {})
  const values: unknown[] = node.enum ?? []
  const length = values.reduce((sum: number, value) => sum + String(value).length, 0)
  const parts = [...Object.values(node.properties ?? {}), ...(node.items ? [node.items] : []), ...(node.anyOf ?? [])]
  return parts
    .map((part) => strictSizes(part, level))
    .reduce(
      (all, one) => ({
        properties: all.properties + one.properties,
        depth: Math.max(all.depth, one.depth),
        values: all.values + one.values,
        longestEnum: Math.max(all.longestEnum, one.longestEnum),
        chars: all.chars + one.chars,
      }),
      { properties: names.length, depth: level, values: values.length, longestEnum: values.length, chars: names.join('').length + length },
    )
}

/** Why OpenAI would refuse the whole schema: its root, each part, and its size (developers.openai.com, "Structured model outputs"). */
function refusedByOpenAi(schema: any, name: string): string[] {
  const problems = strictProblems(schema, name)
  if (schema.type !== 'object' || schema.anyOf) problems.push(`${name}: the root is not an object`)
  const sizes = strictSizes(schema)
  // An enum of more than 250 values has a limit of its own for its characters: none here comes near it.
  for (const [what, most] of Object.entries({ properties: 5_000, depth: 10, values: 1_000, longestEnum: 250, chars: 120_000 }))
    if (sizes[what as keyof typeof sizes] > most) problems.push(`${name}: ${what} ${sizes[what as keyof typeof sizes]} is over ${most}`)
  return problems
}

test('OpenAI takes the schema of every job kind and of the rule draft', async () => {
  const { forModel, JOB_KINDS } = await import('../src/schema.ts')
  const { RULE_DRAFT_SCHEMA } = await import('../src/rule-draft.ts')
  const { strictSchema } = await import('../src/runtime/codex-schema.ts')
  const sent = Object.entries(JOB_KINDS).map(([name, kind]) => [name, forModel(kind.result)] as const)
  assert.deepEqual(
    [...sent, ['rule draft', strictSchema(RULE_DRAFT_SCHEMA)] as const].flatMap(([name, schema]) => refusedByOpenAi(schema, name)),
    [],
  )
})

test('during the set-up a refused key of OpenAI does not send to Settings, which is closed then', async () => {
  const { CODEX_LOGIN_MESSAGE } = await import('../src/runtime/codex.ts')
  const { ownerText } = await import('@madison/errors')
  assert.equal(
    ownerText(CODEX_LOGIN_MESSAGE, { at: 'setup' }),
    'OpenAI did not accept the key or the login of Madison. Check it, or OPENAI_API_KEY in its .env when the key is there.',
  )
  assert.equal(ownerText(CODEX_LOGIN_MESSAGE), CODEX_LOGIN_MESSAGE)
})

test('the check of a schema for OpenAI finds each fault', () => {
  const obj = (properties: object) => ({ type: 'object', required: Object.keys(properties), additionalProperties: false, properties })
  const faults = (value: object) => refusedByOpenAi(obj({ a: value }), 's')
  assert.deepEqual(faults({ type: 'string', enum: ['x'] }), [])
  assert.deepEqual(faults({ type: 'string', const: 'x' }), ['s.a: const'])
  assert.deepEqual(faults({ enum: ['x'] }), ['s.a: no type', 's.a: "x" is not of its type'])
  assert.deepEqual(faults({ type: 'string', pattern: 'x' }), ['s.a: pattern'])
  assert.deepEqual(faults({ type: 'object', properties: {}, required: [], additionalProperties: false }), [
    's.a: an object without properties',
  ])
  assert.deepEqual(faults({ ...obj({ b: { type: 'string' } }), additionalProperties: true }), ['s.a: additionalProperties is not false'])
  assert.deepEqual(faults({ type: 'null' }), ['s.a: only null'])
  assert.deepEqual(faults({ anyOf: [{ type: 'null' }, { type: 'string' }] }), [])
  assert.deepEqual(faults({ type: 'array' }), ['s.a: a list without items'])
  assert.deepEqual(faults({ type: 'string', enum: Array.from({ length: 251 }, (_, i) => `v${i}`) }), ['s: longestEnum 251 is over 250'])
  const branch = (kind: string) => obj({ kind: { type: 'string', enum: [kind] } })
  assert.deepEqual(faults({ anyOf: [branch('one'), branch('two')] }), [])
  assert.deepEqual(faults({ anyOf: [branch('one'), branch('one')] }), ['s.a: objects of a union start alike'])
  let deep: object = { type: 'string' }
  for (let i = 0; i < 10; i++) deep = obj({ a: deep })
  assert.deepEqual(faults(deep), ['s: depth 11 is over 10'])
})

test('strictSchema makes the rule draft schema strict; fromStrict leaves out the nulls it added, and keeps real ones', async () => {
  const { RULE_DRAFT_SCHEMA } = await import('../src/rule-draft.ts')
  const { strictSchema, fromStrict } = await import('../src/runtime/codex-schema.ts')
  const { forModel } = await import('../src/schema.ts')
  assert.notDeepEqual(strictProblems(RULE_DRAFT_SCHEMA, 'claude'), [], 'the Claude schema is not strict: this test has something to do')
  assert.deepEqual(strictProblems(strictSchema(RULE_DRAFT_SCHEMA), 'codex'), [])
  // A small schema with each case: required, optional, optional and nullable, a list, oneOf branches told apart by a const.
  const schema = {
    type: 'object',
    required: ['a'],
    properties: {
      a: { type: 'string' },
      b: { type: 'string' },
      c: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      list: { type: 'array', items: { type: 'object', required: ['x'], properties: { x: { type: 'number' }, y: { type: 'number' } } } },
      pick: {
        oneOf: [
          { type: 'object', required: ['kind'], properties: { kind: { const: 'one' }, n: { type: 'number' } } },
          { type: 'object', required: ['kind'], properties: { kind: { const: 'two' }, s: { type: 'string' } } },
        ],
      },
    },
  }
  const strict = strictSchema(forModel(schema)) as any
  assert.deepEqual(strictProblems(strict, 'small'), [])
  assert.deepEqual(strict.properties.b, { anyOf: [{ type: 'string' }, { type: 'null' }] })
  assert.deepEqual(strict.properties.c, schema.properties.c, 'already nullable: left as it is')
  assert.equal(strict.properties.pick.anyOf.length, 2)
  const answer = { a: 'A', b: null, c: null, list: [{ x: 1, y: null }], pick: { kind: 'two', s: null } }
  assert.deepEqual(fromStrict(answer, schema), { a: 'A', c: null, list: [{ x: 1 }], pick: { kind: 'two' } })
  assert.deepEqual(fromStrict({ a: 'A', b: 'B' }, schema), { a: 'A', b: 'B' })
  // The schema as forModel gives it has an enum of one where this one has a const: the same branch.
  assert.deepEqual(fromStrict(answer, forModel(schema)), { a: 'A', c: null, list: [{ x: 1 }], pick: { kind: 'two' } })
})

/** A rule draft on the fake Codex: the writer with a Claude login that is needed (so Claude would refuse) and a Claude run that throws. */
/** How the fake turn ends: with the answer, or failed with Codex's error (the error notification, then turn/completed). */
type Ending = { answer: string } | { error: { message: string; codexErrorInfo: string } }

async function codexDraft(answer: string | Ending, access: 'key' | 'login' = 'login') {
  const ending: Ending = typeof answer === 'string' ? { answer } : answer
  const { ruleDraftWriter } = await import('../src/rule-draft.ts')
  const { fake, server, calls } = setup()
  const claude = mock.fn(() => {
    throw new Error('no Claude on a Codex install')
  })
  const lines: string[] = []
  const login = { needed: true, refused: () => {} }
  const cfg = { agentCwd: tmp(), jobModel: null } as any
  let accessIds = 0
  const codexLogin = { refused: mock.fn(), accessId: () => `access-${++accessIds}`, accessKind: () => access }
  const write = ruleDraftWriter(cfg, (line) => lines.push(line), login, claude as never, server, codexLogin as never)
  const draft = write({ text: 'tell me when a campaign spends twice its usual', userEmail: 'a@b.c', customerId: 'act_999', context: {} })
  draft.catch(() => {})
  for (let i = 0; i < 100 && !fake.requests.some((r) => r.method === 'turn/start'); i++) await settle()
  endTurn(fake, ending)
  return { draft, fake, calls, claude, lines, codexLogin }
}

function endTurn(fake: ReturnType<typeof setup>['fake'], ending: Ending) {
  if ('answer' in ending) {
    fake.notify('item/completed', { threadId: 'th-1', turnId: 'tu-1', item: { type: 'agentMessage', id: 'a', text: ending.answer } })
    fake.notify('turn/completed', { threadId: 'th-1', turn: { id: 'tu-1', status: 'completed' } })
  } else {
    fake.notify('error', { threadId: 'th-1', turnId: 'tu-1', willRetry: false, error: ending.error })
    fake.notify('turn/completed', { threadId: 'th-1', turn: { id: 'tu-1', status: 'failed' } })
  }
}

test('a rule draft on Codex: one turn with the strict schema, no tool bound, no Claude login needed, the same check', async () => {
  const { RULE_DRAFT_PROMPT } = await import('@madison/chat-tools')
  const rule = {
    why: 'Your campaigns spend about 40 EUR a day.',
    customerId: 'act_1',
    name: 'Spend twice the usual',
    level: 'campaign',
    every: '1h',
    conditions: [{ metric: 'spend', window: 'today', op: '>', value: 2, compareTo: 'usual' }],
    campaignName: null,
    match: null,
    confirmChecks: null,
    change: null,
  }
  const { draft, fake, calls, claude } = await codexDraft(JSON.stringify({ rule, problem: null }))
  const { campaignName: _c, match: _m, confirmChecks: _k, ...expected } = rule
  assert.deepEqual(await draft, { rule: { ...expected, customerId: 'act_999' }, problem: null })
  assert.equal(claude.mock.callCount(), 0)
  assert.ok(!calls.some((c) => c.startsWith('bind')), 'no thread bound: no tool call passes')
  const start = fake.requests.find((r) => r.method === 'thread/start')!.params
  assert.equal(start.ephemeral, true)
  assert.equal(start.baseInstructions, RULE_DRAFT_PROMPT)
  const schema = fake.requests.find((r) => r.method === 'turn/start')!.params.outputSchema
  assert.deepEqual(strictProblems(schema, 'sent'), [])
})

test('a rule draft on Codex: an answer that is not JSON is a 502 with the plain line', async () => {
  const { draft, lines } = await codexDraft('I would make a rule that')
  await assert.rejects(draft, (err: any) => err.status === 502 && err.code === 'draft_failed')
  assert.ok(lines.some((l) => l.includes('not JSON')))
})

const UNAUTHORIZED: Ending = { error: { message: 'unexpected status 401 Unauthorized', codexErrorInfo: 'unauthorized' } }

test('a rule draft on Codex without a working sign-in: a 409 that says so, and the sign-in is marked refused', async () => {
  const { NO_CODEX_LINE, NO_OPENAI_KEY_LINE } = await import('../src/rule-draft.ts')
  await assert.rejects((await codexDraft(UNAUTHORIZED, 'key')).draft, (err: any) => err.message === NO_OPENAI_KEY_LINE)
  const { draft, codexLogin } = await codexDraft(UNAUTHORIZED)
  await assert.rejects(draft, (err: any) => err.status === 409 && err.code === 'login_needed' && err.message === NO_CODEX_LINE)
  assert.equal(codexLogin.refused.mock.callCount(), 1)
  assert.deepEqual(codexLogin.refused.mock.calls[0]!.arguments, ['access-1'])
  // Another failure stays the plain 502.
  const other = await codexDraft({ error: { message: 'stream disconnected', codexErrorInfo: 'other' } })
  await assert.rejects(other.draft, (err: any) => err.status === 502 && err.code === 'draft_failed')
  assert.equal(other.codexLogin.refused.mock.callCount(), 0)
})

test('a job on Codex without a working sign-in fails with a line that says who can fix it', async () => {
  const { job, codexRefused, codexWorked } = await codexJob('keyword-audit', AUDIT_INPUT, UNAUTHORIZED)
  assert.equal(job.status, 'failed')
  assert.match(
    job.error?.message ?? '',
    /^OpenAI refused Madison's login\. The owner can log in again in Settings\. .+ \(Error ID: [A-Z0-9]{8}\)$/,
  )
  const byKey = await codexJob('keyword-audit', AUDIT_INPUT, UNAUTHORIZED, { access: 'key' })
  assert.match(byKey.job.error?.message ?? '', /^OpenAI refused the key that Madison uses\. The owner can change it in Settings\./)
  // A chosen endpoint of the owner with no key: an OpenAI key is not what is missing.
  const missing = { error: { message: 'Missing environment variable: `MADISON_OPENAI_API_KEY`.', codexErrorInfo: 'other' } }
  const endpoint = await codexJob('keyword-audit', AUDIT_INPUT, missing)
  assert.match(endpoint.job.error?.message ?? '', /^Madison has no API key for the chosen OpenAI-compatible endpoint\. /)
  await assert.rejects((await codexDraft(missing)).draft, (err: any) => /^Madison has no API key for the chosen/.test(err.message))
  assert.equal(codexRefused.mock.callCount(), 1, 'the access in use is marked refused')
  assert.deepEqual(codexRefused.mock.calls[0]!.arguments, ['access-1'])
  assert.equal(codexWorked.mock.callCount(), 0)
  const other = await codexJob('keyword-audit', AUDIT_INPUT, { error: { message: 'stream disconnected', codexErrorInfo: 'other' } })
  assert.equal(other.job.status, 'failed')
  assert.equal(other.codexRefused.mock.callCount(), 0)
})

test('a new ChatGPT sign-in (the login file changed) gets a new app-server for new threads: the old one may keep old tokens', async () => {
  const { server, envs, home } = setup(undefined, { login: { kind: 'chatgpt' }, apiKey: undefined })
  await server.connection()
  await server.connection()
  assert.equal(envs.length, 1, 'the same app-server while nothing changed')
  writeFileSync(join(home, 'auth.json'), '{"fake":"signed in again"}')
  await server.connection()
  assert.equal(envs.length, 2, 'a new app-server after the sign-in')
  // On an API key the login file says nothing: no new app-server for it.
  const keyed = setup()
  await keyed.server.connection()
  writeFileSync(join(keyed.home, 'auth.json'), '{"fake":"x"}')
  await keyed.server.connection()
  assert.equal(keyed.envs.length, 1)
})

test('codexOnce with Codex set to an API key and none: it fails with the reason, and no turn starts', async () => {
  const { codexOnce } = await import('../src/runtime/codex.ts')
  const { server, fake } = setup(undefined, { apiKey: () => null })
  await assert.rejects(codexOnce(server, { cwd: tmp(), instructions: '', text: 'hi' }), /API key, and there is none/)
  assert.equal(fake.requests.filter((r) => r.method === 'turn/start').length, 0)
})

test('strictSchema refuses what it cannot bring back, keeps enum and const values, and fromStrict never guesses a branch', async () => {
  const { strictSchema, fromStrict } = await import('../src/runtime/codex-schema.ts')
  const obj = (properties: object, required: string[] = []) => ({ type: 'object', properties, required })
  assert.throws(() => strictSchema({ $ref: '#/$defs/a' }), /\$ref/)
  assert.throws(() => strictSchema(obj({ a: { $defs: {} } })), /#\/properties\/a has \$defs/)
  assert.throws(() => strictSchema({ type: 'array', items: [{ type: 'string' }] }), /tuple/)
  assert.throws(() => strictSchema({ type: 'object', additionalProperties: { type: 'string' } }), /map/)
  assert.throws(() => strictSchema({ type: ['object', 'null'], properties: {} }), /type list/)
  // Values are copied as they are, never read as schemas.
  const values = obj({ e: { enum: [{ minimum: 1 }, 'x'] }, c: { const: { type: 'object' } } }, ['e', 'c']) as any
  const strict = strictSchema(values) as any
  assert.deepEqual(strict.properties.e.enum, [{ minimum: 1 }, 'x'])
  assert.deepEqual(strict.properties.c.const, { type: 'object' })
  // An optional property whose enum or const takes null keeps its real null.
  const nulls = obj({ e: { enum: ['a', null] }, c: { const: null } })
  assert.deepEqual(fromStrict({ e: null, c: null }, nulls), { e: null, c: null })
  // A union inside a nullable is found; two branches that both fit leave the value as it is.
  const one = obj({ kind: { const: 'one' }, n: { type: 'number' } }, ['kind'])
  const nested = obj({ pick: { anyOf: [{ oneOf: [one, obj({ kind: { const: 'two' } }, ['kind'])] }, { type: 'null' }] } }, ['pick'])
  assert.deepEqual(fromStrict({ pick: { kind: 'one', n: null } }, nested), { pick: { kind: 'one' } })
  const twins = obj({ pick: { anyOf: [obj({ n: { type: 'number' } }), obj({ s: { type: 'string' } })] } }, ['pick'])
  assert.deepEqual(fromStrict({ pick: { n: null, s: null } }, twins), { pick: { n: null, s: null } })
})

test('a typed key that comes, changes or goes starts a new app-server for new threads; the key is only in its environment', async () => {
  let key: string | null = null
  const login = () => (key ? ({ kind: 'apiKey' } as const) : ({ kind: 'chatgpt' } as const))
  const { server, envs, home } = setup(undefined, { login, apiKey: () => key })
  await server.connection().then(({ generation }) => server.opened(generation))
  assert.equal(envs.length, 1)
  assert.equal(envs[0]![OPENAI_KEY_ENV], undefined, 'the ChatGPT login: no key')
  key = `sk-${'b'.repeat(40)}`
  await server.connection().then(({ generation }) => server.opened(generation))
  assert.equal(envs.length, 2, 'a new app-server with the key')
  assert.equal(envs[1]![OPENAI_KEY_ENV], key)
  assert.match(readFileSync(join(home, 'config.toml'), 'utf8'), /model_provider = "madison"/)
  assert.doesNotMatch(readFileSync(join(home, 'config.toml'), 'utf8'), /sk-b/, 'the key is not in the config file')
  await server.connection().then(({ generation }) => server.opened(generation))
  assert.equal(envs.length, 2, 'the same key: the same app-server')
  key = `sk-${'c'.repeat(40)}`
  await server.connection().then(({ generation }) => server.opened(generation))
  assert.equal(envs.length, 3)
  assert.equal(envs[2]![OPENAI_KEY_ENV], key)
})

test('codexFromEnv: the typed OpenAI key reaches Codex when the settings have none, and the endpoint chosen in the page takes its own', async () => {
  const { codexFromEnv } = await import('../src/runtime/codex-env.ts')
  const cfg = { dataDir: tmp(), mcp: { servers: {} }, mcpProxy: fakeProxy().proxy } as any
  const typed = { openai: `sk-${'d'.repeat(40)}`, endpoint: { key: `gw-${'k'.repeat(24)}`, url: 'https://gw.example/v1' } }
  let endpoint: string | null = null
  const codex = codexFromEnv({ MADISON_PROVIDER: 'codex' }, cfg, () => {}, 't', { keys: () => typed, endpoint: () => endpoint })!
  assert.deepEqual(codex.access(), { login: { kind: 'apiKey', baseUrl: null }, apiKey: typed.openai, source: 'app' })
  endpoint = 'https://gw.example/v1'
  assert.deepEqual(codex.access(), { login: { kind: 'apiKey', baseUrl: typed.endpoint.url }, apiKey: typed.endpoint.key, source: 'app' })
  const settings = codexFromEnv({ MADISON_PROVIDER: 'codex', OPENAI_API_KEY: 'sk-env' }, cfg, () => {}, 't', {
    keys: () => typed,
    endpoint: () => endpoint,
  })!
  assert.equal(settings.access().source, 'settings')
  assert.equal(settings.access().apiKey, 'sk-env')
})

test('the sign-in code is read from turn/completed itself, and an error Codex retries is not kept', async () => {
  const { NO_CODEX_LINE } = await import('../src/rule-draft.ts')
  const { ruleDraftWriter } = await import('../src/rule-draft.ts')
  const { fake, server } = setup()
  const write = ruleDraftWriter({ agentCwd: tmp(), jobModel: null } as any, () => {}, null, undefined, server)
  const draft = write({ text: 'a rule', userEmail: 'a@b.c', customerId: 'act_1', context: {} })
  draft.catch(() => {})
  for (let i = 0; i < 100 && !fake.requests.some((r) => r.method === 'turn/start'); i++) await settle()
  fake.notify('turn/completed', {
    threadId: 'th-1',
    turn: { id: 'tu-1', status: 'failed', error: { message: '401', codexErrorInfo: 'unauthorized' } },
  })
  await assert.rejects(draft, (err: any) => err.status === 409 && err.message === NO_CODEX_LINE)

  const second = setup()
  const write2 = ruleDraftWriter({ agentCwd: tmp(), jobModel: null } as any, () => {}, null, undefined, second.server)
  const draft2 = write2({ text: 'a rule', userEmail: 'a@b.c', customerId: 'act_1', context: {} })
  draft2.catch(() => {})
  for (let i = 0; i < 100 && !second.fake.requests.some((r) => r.method === 'turn/start'); i++) await settle()
  second.fake.notify('error', {
    threadId: 'th-1',
    turnId: 'tu-1',
    willRetry: true,
    error: { message: '401', codexErrorInfo: 'unauthorized' },
  })
  second.fake.notify('turn/completed', { threadId: 'th-1', turn: { id: 'tu-1', status: 'failed' } })
  await assert.rejects(draft2, (err: any) => err.status === 502)
})

test('strictSchema refuses every schema word it does not walk: allOf, not, if/then/else, contains', async () => {
  const { strictSchema } = await import('../src/runtime/codex-schema.ts')
  for (const word of ['allOf', 'not', 'if', 'then', 'else', 'contains', 'propertyNames', 'dependentSchemas'])
    assert.throws(
      () => strictSchema({ type: 'object', properties: {}, [word]: word === 'allOf' ? [{}] : {} }),
      new RegExp(`has ${word}`),
      word,
    )
})

test('a chosen endpoint with no key: the app-server starts with no key variable, and the turn says what to do', async () => {
  const { plainCodexError } = await import('../src/runtime/codex.ts')
  const { server, envs, logs, fake } = setup(undefined, {
    login: { kind: 'apiKey', baseUrl: 'https://gw.example/v1' },
    apiKey: () => null,
  })
  const proc = codexProcess(server, {
    scope: { kind: 'chat', sessionId: 's1' },
    cwd: tmp(),
    model: null,
    baseInstructions: '',
    resume: null,
    ask: async () => null,
    imageDir: tmp(),
    log: () => {},
  })
  await collect(proc, (e) => e.type === 'init')
  assert.equal(envs.length, 1, 'started: the startup check passes')
  assert.equal(envs[0]![OPENAI_KEY_ENV], undefined)
  assert.ok(
    logs.some((l) => /no API key for the chosen OpenAI-compatible endpoint/.test(l)),
    logs.join('\n'),
  )
  proc.send({ text: 'hi', images: [] })
  for (let i = 0; i < 100 && !fake.requests.some((r) => r.method === 'turn/start'); i++) await settle()
  const missing = `Missing environment variable: \`${OPENAI_KEY_ENV}\`.`
  fake.notify('turn/completed', {
    threadId: 'th-1',
    turn: { id: 'tu-1', status: 'failed', error: { message: missing, codexErrorInfo: 'other' } },
  })
  const events = await collect(proc, (e) => e.type === 'result')
  assert.match((events.at(-1) as any).result.error, /Type its key in Settings, under Model provider/)
  assert.doesNotMatch((events.at(-1) as any).result.error, new RegExp(OPENAI_KEY_ENV))
  assert.equal(plainCodexError('other trouble'), 'other trouble')
  proc.close()
})

test('startCodexRpc: a start that fails (no program, a program that ends) rejects, and nothing fails later', async () => {
  const { startCodexRpc } = await import('../src/runtime/codex-rpc.ts')
  const opts = { env: { PATH: process.env.PATH }, cwd: tmpdir(), clientVersion: 't' }
  // No such program, and one that ends before it answers: the start fails, and nothing throws later.
  await assert.rejects(startCodexRpc({ ...opts, bin: join(tmpdir(), 'no-such-codex') }), /ENOENT/)
  await assert.rejects(startCodexRpc({ ...opts, bin: 'false' }))
})

test('codexOnce: a job turn that calls tools past maxToolCalls is interrupted and fails, as maxTurns on Claude', async () => {
  const { codexOnce } = await import('../src/runtime/codex.ts')
  const { fake, server } = setup()
  const asked = codexOnce(server, {
    cwd: '/empty',
    instructions: 'Name it.',
    text: 'hello',
    maxToolCalls: 5,
    freeTools: ['mcp__madison__read_file'],
  })
  for (let i = 0; i < 50 && !fake.requests.some((r) => r.method === 'turn/start'); i++) await settle()
  // Madison's file reads do not count, as the job's prompt says.
  for (let n = 0; n < 20; n++)
    fake.notify('item/started', {
      threadId: 'th-1',
      turnId: 'tu-1',
      item: { type: 'mcpToolCall', id: `r${n}`, server: 'madison', tool: 'read_file', arguments: {} },
    })
  await settle()
  assert.equal(fake.requests.filter((r) => r.method === 'turn/interrupt').length, 0, 'reads are free')
  for (let n = 0; n < 100; n++)
    fake.notify('item/started', {
      threadId: 'th-1',
      turnId: 'tu-1',
      item: { type: 'mcpToolCall', id: `c${n}`, server: 'zernio', tool: 'posts_list', arguments: {} },
    })
  await assert.rejects(asked, /error_max_turns: the run made more than 5 tool calls/)
  for (let i = 0; i < 50 && !fake.requests.some((r) => r.method === 'turn/interrupt'); i++) await settle()
  assert.equal(fake.requests.filter((r) => r.method === 'turn/interrupt').length, 1, 'the turn is interrupted once')
  for (let i = 0; i < 50 && !fake.requests.some((r) => r.method === 'thread/unsubscribe'); i++) await settle()
  assert.ok(
    fake.requests.some((r) => r.method === 'thread/unsubscribe'),
    'and its thread closed',
  )
})

test('a line of Codex over the limit is dropped, not the process; a reply in it fails its request only', async () => {
  const fake = new FakeCodex()
  let id = 0
  // The answers are written by hand.
  fake.held.add('thread/read')
  const log: string[] = []
  const rpc = new CodexRpc(fake, { lineMax: 200, log: (line) => log.push(line) })
  const write = (text: string) => fake.stdout.emit('data', text)
  const ask = () => {
    id++
    return rpc.request('thread/read', {})
  }
  const lost = ask()
  write(`{"id":${id},"result":"${'x'.repeat(300)}`)
  await assert.rejects(lost, /over 200 characters/)
  write('more of it"}\n')
  const next = ask()
  write(`{"id":${id},"result":"ok"}\n`)
  assert.equal(await next, 'ok')
  // A long message that is no reply fails nothing.
  const other = ask()
  write(`{"method":"item/completed","params":"${'x'.repeat(300)}`)
  write(`"}\n{"id":${id},"result":"still"}\n`)
  assert.equal(await other, 'still')
  assert.deepEqual(log, Array(2).fill('codex: dropped a line over 200 characters'))
})

test('the last lines of a Codex that ended are masked as whole lines before they are cut, and the rest stays readable', async () => {
  // Made-up keys: two shapes, put together here, and one that only the program was given.
  const google = ['AI', 'za', 'F4ke_'.repeat(7)].join('')
  const openai = ['sk', 'proj', 'f4ke'.repeat(12)].join('-')
  const given = 'a key of an own endpoint'.replaceAll(' ', '.')
  const lastLines = async (pieces: string[]) => {
    const { server, fake, logs } = setup(undefined, { apiKey: () => given })
    await server.connection()
    for (const piece of pieces) fake.stderr.write(piece)
    await settle()
    fake.kill()
    await settle()
    return logs
  }
  for (const key of [google, openai, given]) {
    assert.deepEqual(await lastLines([`the key ${key} was refused\n`, 'stopped after 3 tries\n']), [
      'codex app-server ended (SIGTERM): the key *** was refused\nstopped after 3 tries',
    ])
    // In two pieces.
    assert.deepEqual(await lastLines([`the key ${key.slice(0, 9)}`, `${key.slice(9)} was refused\n`]), [
      'codex app-server ended (SIGTERM): the key *** was refused',
    ])
    // Over the place of each cut: the first 500 characters of a piece, and the last 500 of all.
    for (const before of [240, 245, 249]) {
      const [line] = await lastLines([`${'x '.repeat(before)}${key} end\n`])
      assert.match(line!, /^codex app-server ended \(SIGTERM\): (?:x )+\**(?: end?)?$/)
    }
    const [line] = await lastLines([`the key ${key}\n`, `${'y '.repeat(238)}y\n`])
    assert.match(line!, /\*\n(?:y )+y$/)
    assert.ok(!line!.includes(key.slice(-6)))
  }
})

test('an error of Codex is masked in the log before it is cut, and the chat gets the same text as before', async () => {
  const given = 'a key of an own endpoint'.replaceAll(' ', '.')
  const said = `no thread with ${given} in folder 7`
  const { server, home } = setup((method) => (method === 'thread/start' ? { __error: { code: -32603, message: said } } : {}), {
    apiKey: () => given,
  })
  const logs: string[] = []
  const proc = codexProcess(server, {
    scope: { kind: 'chat', sessionId: 's1' },
    cwd: home,
    model: 'gpt-x',
    baseInstructions: 'BASE',
    resume: null,
    ask: async () => null,
    imageDir: tmp(),
    log: (line) => logs.push(line),
  })
  const events = await collect(proc, (e) => e.type === 'result')
  assert.equal((events.at(-1) as any).result.error, `The Codex agent program did not start: thread/start: ${said}`)
  assert.deepEqual(logs, ['codex: the thread did not start: thread/start: no thread with *** in folder 7'])
  proc.close()
})
