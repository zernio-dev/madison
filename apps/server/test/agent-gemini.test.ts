// Gemini chats in the session manager (ZERNIO-4972): a new chat runs on the install's Gemini CLI, its id stored as
// gemini:<session>; its tool calls reach the MCP proxy under the session's key and thread, and a write that needs staff's
// Allow waits for the chat's own card: Allow runs it once, Deny refuses it.

import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk'
import { SessionManager } from '../src/agent.ts'
import { LOGIN_NEEDED } from '../src/login.ts'
import { McpProxy } from '../src/mcp-proxy.ts'
import { type AcpMcpServer, GEMINI_LOGIN_MESSAGE, GeminiHost } from '../src/runtime/gemini.ts'
import { Store } from '../src/store.ts'
import { FakeAcpAgent, type FakeStep, toolCall, toolDone } from './gemini-fake-acp.ts'

const settle = () => new Promise((r) => setTimeout(r, 10))

function setup(opts: { apiKey?: string | null } = {}) {
  const sent: string[] = []
  const fetchFn = (async (url: string, init: RequestInit) => {
    sent.push(`${url} ${String(init.body)}`)
    return Response.json({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'ran' }] } })
  }) as unknown as typeof fetch
  const servers: Record<string, McpServerConfig> = {
    zernio: { type: 'http', url: 'https://zernio.example/mcp', headers: { Authorization: 'Bearer REAL-ZERNIO-TOKEN' } },
  }
  const proxy = new McpProxy(servers, 'http://127.0.0.1:8787', { fetch: fetchFn })
  const home = mkdtempSync(join(tmpdir(), 'madison-agent-gemini-'))
  const agent = new FakeAcpAgent()
  const host = new GeminiHost({
    command: 'gemini',
    root: join(home, 'gemini'),
    model: 'gemini-fake',
    servers: ['madison', 'zernio'],
    instructions: 'You are Madison.',
    apiKey: () => (opts.apiKey === undefined ? 'fake-gemini-key' : opts.apiKey),
    log: () => {},
    spawn: agent.spawn,
  })
  const S = 'g'.repeat(24)
  const store = new Store(':memory:')
  store.createSession({ id: S, userEmail: 'a@example.com', permissionMode: 'default', model: null })
  const cfg = {
    token: 't'.repeat(32),
    agentCwd: home,
    worktreesDir: '/nonexistent',
    mcp: { servers },
    mcpProxy: proxy,
    sessionIdleMs: 60_000,
    maxLiveSessions: 4,
  } as any
  const workspaces = {
    ensure: () => {
      throw new Error('no worktree in this test')
    },
  } as any
  const lines: string[] = []
  const manager = new SessionManager(store, cfg, (l) => lines.push(l), workspaces)
  manager.useGemini(host)
  const events = (type: string) =>
    store
      .eventsAfter(S, 0)
      .filter((e) => e.type === type)
      .map((e) => e.payload as any)
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 200 && !check(); i++) await settle()
    assert.ok(check())
  }
  // A tool call as the CLI makes it: to the zernio URL with the headers its session got, nothing in _meta.
  const results: string[] = []
  const callTool = (name: string, args: Record<string, unknown>): FakeStep => ({
    run: async () => {
      const news = agent.received.filter((m) => m.method === 'session/new')
      const zernio = (news.at(-1)!.params.mcpServers as AcpMcpServer[]).find((s) => s.name === 'zernio')!
      const res = await proxy.handle(
        new Request(zernio.url, {
          method: 'POST',
          headers: Object.fromEntries(zernio.headers.map((h) => [h.name, h.value])),
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
        }),
        'zernio',
      )
      const body = JSON.parse(await res.text())
      results.push(body.result?.content?.[0]?.text ?? '')
    },
  })
  return { agent, host, proxy, store, manager, S, events, until, sent, results, callTool, lines }
}

test('a Gemini chat: a held write waits for its Allow card; Allow runs it once, Deny refuses it', async () => {
  const t = setup()
  const write = { operation_id: 'createPost', arguments: { body: { content: 'Hi' } } }
  t.agent.prompts = [
    [t.callTool('call_operation', write), { end: { stopReason: 'end_turn' } }],
    // The CLI then tells the failed step under an id of its own, with the refusal's text.
    [
      t.callTool('call_operation', write),
      toolCall('cli-1', 'call_operation'),
      toolDone('cli-1', `failed with response: ${JSON.stringify([{ text: 'The user denied this action: Not "this" week.' }])}`, true),
      { end: { stopReason: 'end_turn' } },
    ],
  ]

  t.manager.submit(t.S, { text: 'post it', images: [] })
  await t.until(() => t.events('request.opened').length === 1)
  assert.equal(t.store.getSession(t.S)?.sdkSessionId, 'gemini:sess-1')
  assert.equal(t.events('session.init')[0].sdkSessionId, 'gemini:sess-1')
  const card = t.events('request.opened')[0]
  assert.equal(card.kind, 'permission')
  assert.equal(card.toolName, 'mcp__zernio__call_operation')
  assert.deepEqual(card.input, write)
  assert.equal(t.sent.length, 0, 'nothing reached Zernio while the card is open')
  assert.equal(t.manager.reply(card.requestId, { kind: 'permission', decision: 'allow' }), true)
  await t.until(() => t.events('turn.completed').length === 1)
  assert.equal(t.sent.length, 1)
  assert.ok(t.sent[0]!.startsWith('https://zernio.example/mcp'))
  assert.equal(t.results[0], 'ran')

  t.manager.submit(t.S, { text: 'again', images: [] })
  await t.until(() => t.events('request.opened').length === 2)
  const second = t.events('request.opened')[1]
  t.manager.reply(second.requestId, { kind: 'permission', decision: 'deny', message: 'Not "this" week.' })
  await t.until(() => t.events('turn.completed').length === 2)
  assert.match(t.results[1]!, /The user denied this action: Not "this" week/)
  assert.equal(t.events('tool.result').at(-1).content, 'Not allowed.', 'a refused step is no failure')
  assert.ok(!/Not .*this.* week/.test(t.lines.join('\n')), "the person's words are not logged")
  assert.equal(t.sent.length, 1, 'the refused write never reached Zernio')
  // One CLI for both turns, one session.
  assert.equal(t.agent.spawned.length, 1)
  assert.equal(t.agent.received.filter((m) => m.method === 'session/new').length, 1)
  t.manager.shutdown()
})

test('a Gemini chat: Stop closes an open card and the write does not run', async () => {
  const t = setup()
  t.agent.prompts = [[t.callTool('call_operation', { operation_id: 'createPost', arguments: {} }), { end: { stopReason: 'end_turn' } }]]
  t.manager.submit(t.S, { text: 'post it', images: [] })
  await t.until(() => t.events('request.opened').length === 1)
  await t.manager.interrupt(t.S)
  await t.until(() => t.results.length === 1)
  assert.match(t.results[0]!, /ended before staff answered/)
  assert.equal(t.sent.length, 0)
  t.manager.shutdown()
})

test('a Gemini chat: no plan mode; a refused key says what to do, not the Claude login card', async () => {
  const t = setup({ apiKey: null })
  t.agent.newSessionError = { code: -32000, message: 'Gemini API key is missing or not configured.' }
  await assert.rejects(t.manager.setMode(t.S, 'plan'), /Plan mode is not available when Madison runs on Gemini/)
  let codexChecks = 0
  t.manager.codexRefused = () => void codexChecks++
  t.manager.submit(t.S, { text: 'hi', images: [] })
  await t.until(() => t.events('turn.completed').length === 1)
  assert.equal(t.events('error').at(-1).message, GEMINI_LOGIN_MESSAGE)
  assert.equal(codexChecks, 0, 'a Gemini refusal does not look at the Codex sign-in')
  assert.equal(t.events('error').filter((e) => e.code === LOGIN_NEEDED).length, 0, 'no Claude login card')
  assert.equal(t.proxy.liveKeys, 0, 'the session that did not start holds no proxy key')
  t.manager.shutdown()
})

test('a Gemini chat whose CLI cannot start: the turn ends with a short reason, the log has the cause, and no key is left', async () => {
  const t = setup()
  // A file in the CLI's working folder: Madison refuses to start the CLI there.
  mkdirSync(join(t.host.opts.root, 'work'), { recursive: true })
  writeFileSync(join(t.host.opts.root, 'work', 'stray.txt'), '')
  t.manager.submit(t.S, { text: 'hi', images: [] })
  await t.until(() => t.events('turn.completed').length === 1)
  assert.match(t.events('error').at(-1).message, /The Gemini CLI could not start on the agent service/)
  assert.ok(!t.events('error').at(-1).message.includes(t.host.opts.root), 'no folder of the computer in the chat')
  assert.ok(t.lines.some((l) => l.includes('the Gemini CLI did not start') && l.includes('not empty')))
  assert.equal(t.proxy.liveKeys, 0)
  assert.equal(t.agent.spawned.length, 0)
  t.manager.shutdown()
})

test('a Gemini chat: an edit after a resume that failed is refused; it would start a new conversation', async () => {
  const t = setup()
  t.store.updateSession(t.S, { sdkSessionId: 'gemini:sess-old' })
  t.agent.loadError = { code: -32000, message: 'API key not valid. Please pass a valid API key.' }
  // As the app's message route does: the message, and the point of the conversation it continues from.
  const say = (messageId: string, text: string) => {
    const event = t.store.append(t.S, 'user.message', { messageId, text, images: [], userEmail: 'a@example.com' })
    t.store.recordMessage(t.S, messageId, event.seq, t.store.getChainPoint(t.S))
    t.store.forgetChainPoint(t.S)
    t.manager.submit(t.S, { text, images: [] })
  }
  say('m11', 'eleven')
  await t.until(() => t.events('turn.completed').length === 1)
  assert.equal(t.events('error').at(-1).message, GEMINI_LOGIN_MESSAGE)
  t.agent.loadError = null
  say('m12', 'twelve')
  await t.until(() => t.events('turn.completed').length === 2)
  const twelve = 'm12'
  assert.equal(t.store.getMessage(t.S, twelve)?.anchor?.sdkSessionId, 'gemini:sess-old')
  assert.throws(() => t.manager.rewind(t.S, twelve), /go back only to the first message/)
  assert.equal(t.store.getSession(t.S)?.sdkSessionId, 'gemini:sess-old')
  t.manager.shutdown()
})
