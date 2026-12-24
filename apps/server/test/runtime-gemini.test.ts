import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { childEnv } from '../src/guard.ts'
import { GEMINI_DEFAULT_MODEL } from '../src/runtime/gemini-base.ts'
import { geminiFromEnv } from '../src/runtime/gemini-env.ts'
import { GEMINI_CLI_VERSION, geminiEnv, geminiSettings, GEMINI_POLICY, writeGeminiHome } from '../src/runtime/gemini-config.ts'
import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk'
import { type HeldCall, McpProxy, THREAD_HEADER } from '../src/mcp-proxy.ts'
import { Store } from '../src/store.ts'
import {
  type AcpMcpServer,
  GeminiHost,
  geminiMcp,
  type GeminiMcp,
  GeminiTurn,
  geminiProcess,
  isGeminiConversation,
  isGeminiLoginError,
  madisonToolName,
  toAcpPrompt,
  toAcpServers,
  SessionToolCalls,
  type ToolCallInfo,
} from '../src/runtime/gemini.ts'
import type { AgentEvent } from '../src/runtime/types.ts'
import { FakeAcpAgent, text, toolCall, toolDone, type FakeStep } from './gemini-fake-acp.ts'
import { runtimeContract, type ContractScript } from './runtime-contract.ts'

const tempRoot = () => mkdtempSync(join(tmpdir(), 'madison-gemini-'))
const SERVERS = {
  zernio: {
    type: 'http',
    url: 'http://127.0.0.1:8787/mcp-proxy/zernio',
    headers: { Authorization: 'Bearer k1' },
  },
}

function host(agent: FakeAcpAgent, root = tempRoot(), apiKey: string | null = 'fake-gemini-key') {
  return new GeminiHost({
    command: 'gemini',
    root,
    model: 'gemini-fake',
    servers: ['zernio'],
    instructions: 'You are Madison.',
    apiKey: () => apiKey,
    log: () => {},
    spawn: agent.spawn,
  })
}

/** Servers with no proxy thread, for the tests of the runtime alone; `released` counts the releases. */
function fixedMcp(servers: AcpMcpServer[]): GeminiMcp & { released: number } {
  const m = {
    servers,
    released: 0,
    bind: () => {},
    unbind: () => {},
    release: () => {
      m.released++
    },
  }
  return m
}

/** Batches until `results` results came, or the end. */
async function read(it: AsyncIterator<AgentEvent[]>, results: number): Promise<AgentEvent[]> {
  const all: AgentEvent[] = []
  while (all.filter((e) => e.type === 'result').length < results) {
    const next = await it.next()
    if (next.done) break
    all.push(...next.value)
  }
  return all
}

// ---- the shared contract, on the fake ACP agent --------------------------------------------------------------------

const stepsOf = (s: ContractScript): FakeStep[] => {
  switch (s.kind) {
    case 'text':
      return [
        text(s.text),
        {
          end: {
            stopReason: 'end_turn',
            usage: { inputTokens: 10, outputTokens: 2 },
          },
        },
      ]
    case 'tool':
      return [
        toolCall(s.id, `${s.name.split('__').at(-1)}(...)`),
        toolDone(s.id, s.result, s.isError),
        text(s.after),
        { end: { stopReason: 'end_turn' } },
      ]
    case 'error':
      return [{ error: { code: 429, message: s.message } }]
    case 'login':
      return [
        {
          error: {
            code: 400,
            message:
              '{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","details":[{"reason":"API_KEY_INVALID"}]}}',
          },
        },
      ]
    case 'hold':
      return [text('Working'), { waitForCancel: true }]
  }
}

runtimeContract('Gemini', {
  async start(scripts) {
    const agent = new FakeAcpAgent()
    agent.prompts = scripts.map(stepsOf)
    const calls = new Map<string, ToolCallInfo>()
    for (const s of scripts) if (s.kind === 'tool') calls.set(s.id, { name: s.name, input: s.input })
    const proc = geminiProcess(host(agent), {
      mcp: fixedMcp(toAcpServers(SERVERS)),
      resumeId: null,
      lookup: (_s, id) => calls.get(id) ?? null,
    })
    return { proc, servers: ['zernio'] }
  },
})

// ---- what Madison sends ------------------------------------------------------------------------------------------

test("a person's message: the images first, then the text; a text that would run a CLI command stays a message", () => {
  const image = { mediaType: 'image/png', data: 'iVBORw0KGgo=' }
  assert.deepEqual(toAcpPrompt({ text: 'hi', images: [image] }), [
    { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' },
    { type: 'text', text: 'hi' },
  ])
  assert.deepEqual(toAcpPrompt({ text: '', images: [] }), [])
  for (const t of ['/extensions install https://example.test/x', '  /memory add x', '$skill']) {
    const [part] = toAcpPrompt({ text: t, images: [] })
    assert.equal(part!.text, `\u200b${t}`)
    // What the CLI checks: the text, trimmed, does not start a command.
    assert.ok(!/^[/$]/.test(part!.text!.trim()))
  }
})

test('MCP servers: HTTP through the proxy, with their key as a header; any other kind is refused', () => {
  assert.deepEqual(toAcpServers(SERVERS), [
    {
      type: 'http',
      name: 'zernio',
      url: 'http://127.0.0.1:8787/mcp-proxy/zernio',
      headers: [{ name: 'Authorization', value: 'Bearer k1' }],
    },
  ])
  assert.throws(() => toAcpServers({ local: { type: 'stdio' } }), /only HTTP servers/)
})

test('tool names: Madison names an MCP tool as Claude does; the display name gives the server', () => {
  assert.equal(
    madisonToolName('mcp_zernio_ad_campaigns_update', 'ad_campaigns_update (zernio MCP Server)'),
    'mcp__zernio__ad_campaigns_update',
  )
  assert.equal(madisonToolName('mcp_zernio_x_y'), 'mcp__zernio__x_y')
  assert.equal(madisonToolName('mcp_zernio_cut_name_t', 'a_long_tool_name (zernio MCP Server)'), 'mcp__zernio__a_long_tool_name')
  assert.equal(madisonToolName('run_shell_command'), 'run_shell_command')
})

test('a refused key is a login error; a rate limit is not', () => {
  assert.ok(isGeminiLoginError('{"error":{"code":400,"details":[{"reason":"API_KEY_INVALID"}]}}'))
  assert.ok(isGeminiLoginError('Gemini API key is missing or not configured.'))
  assert.ok(!isGeminiLoginError('Rate limit exceeded. Try again later.'))
})

// ---- the config Madison writes -----------------------------------------------------------------------------------

test("settings: only the named MCP servers' tools, no telemetry or updates, GEMINI.md search bounded", () => {
  const s = geminiSettings({
    model: 'gemini-3-pro',
    servers: ['zernio', 'second'],
  }) as any
  assert.deepEqual(s.tools, { core: ['mcp_zernio_*', 'mcp_second_*'] })
  assert.deepEqual(s.mcp, { allowed: ['zernio', 'second'] })
  assert.equal(s.privacy.usageStatisticsEnabled, false)
  assert.equal(s.telemetry.enabled, false)
  assert.equal(s.general.enableAutoUpdate, false)
  assert.equal(s.model.name, 'gemini-3-pro')
  assert.deepEqual(s.context.memoryBoundaryMarkers, [])
  assert.equal(s.skills.enabled, false)
  assert.equal(s.experimental.enableAgents, false)
  assert.equal(s.hooksConfig.enabled, false)
  // The CLI would delete session files after 30 days, and a chat resumes from its file.
  assert.deepEqual(s.general.sessionRetention, { enabled: false })
  // Only the tools of MCP servers are allowed; any other tool stays under the CLI's own deny.
  assert.match(GEMINI_POLICY, /^mcpName = "\*"$/m)
  // A name with "_" or a path in it would make mcp_<server>_<tool> split two ways.
  for (const bad of ['a_b', '../x', '']) assert.throws(() => geminiSettings({ model: 'm', servers: [bad] }), /not usable/)
})

test('the home: settings, the policy and the instructions written, the working folder empty or refused', () => {
  const root = tempRoot()
  const home = writeGeminiHome(root, {
    model: 'm',
    servers: ['zernio'],
    instructions: 'MADISON',
  })
  assert.deepEqual(
    JSON.parse(readFileSync(join(root, '.gemini', 'settings.json'), 'utf8')),
    geminiSettings({ model: 'm', servers: ['zernio'] }),
  )
  assert.equal(readFileSync(join(root, '.gemini', 'policies', 'madison.toml'), 'utf8'), GEMINI_POLICY)
  assert.equal(readFileSync(home.instructionsFile, 'utf8'), 'MADISON')
  // The CLI's search for a .env (from the working folder up) ends at this empty one, before any folder above the home.
  assert.equal(readFileSync(join(root, '.gemini', '.env'), 'utf8'), '')
  assert.equal(home.cwd, join(root, 'work'))
  // Written again on the next start; a file in the working folder would be the CLI's workspace config.
  writeGeminiHome(root, {
    model: 'm',
    servers: ['zernio'],
    instructions: 'MADISON',
  })
  mkdirSync(join(home.cwd, '.gemini'))
  assert.throws(
    () =>
      writeGeminiHome(root, {
        model: 'm',
        servers: ['zernio'],
        instructions: 'x',
      }),
    /not empty: \.gemini/,
  )
})

test("the CLI's environment: only what Madison names, never the service's own secrets", () => {
  const root = tempRoot()
  const home = writeGeminiHome(root, {
    model: 'm',
    servers: [],
    instructions: '',
  })
  const saved = { ...process.env }
  Object.assign(process.env, {
    ZERNIO_API_KEY: 'fake-zernio',
    MADISON_SECRET_KEY: 'fake-secret',
    GOOGLE_APPLICATION_CREDENTIALS: '/x',
    GOOGLE_GENAI_USE_VERTEXAI: 'true',
  })
  try {
    const env = geminiEnv(home, { apiKey: 'fake-gemini-key' })
    assert.deepEqual(Object.keys(env).sort(), [
      'GEMINI_API_KEY',
      'GEMINI_CLI_HOME',
      'GEMINI_CLI_NO_RELAUNCH',
      'GEMINI_CLI_SYSTEM_DEFAULTS_PATH',
      'GEMINI_CLI_SYSTEM_SETTINGS_PATH',
      'GEMINI_CLI_TRUST_WORKSPACE',
      'GEMINI_FORCE_FILE_STORAGE',
      'GEMINI_SYSTEM_MD',
      'HOME',
      'NO_COLOR',
      'PATH',
    ])
    assert.equal(env.HOME, root)
    assert.equal(env.GEMINI_SYSTEM_MD, home.instructionsFile)
    assert.equal(env.GEMINI_CLI_SYSTEM_SETTINGS_PATH, join(root, 'no-system-settings.json'))
    assert.equal(geminiEnv(home, { apiKey: null }).GEMINI_API_KEY, undefined)
    assert.equal(geminiEnv(home, { apiKey: null, baseUrl: 'http://127.0.0.1:1' }).GOOGLE_GEMINI_BASE_URL, 'http://127.0.0.1:1')
  } finally {
    for (const k of ['ZERNIO_API_KEY', 'MADISON_SECRET_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_GENAI_USE_VERTEXAI'])
      delete process.env[k]
    Object.assign(process.env, saved)
  }
})

// ---- the session file, the events --------------------------------------------------------------------------------

test("a tool call's name and input come from the CLI's session file of that session", () => {
  const root = tempRoot()
  const chats = join(root, '.gemini', 'tmp', 'work', 'chats')
  mkdirSync(chats, { recursive: true })
  const call = {
    id: 'call-9',
    name: 'mcp_zernio_ad_update',
    args: { campaign_id: 'c1', stage: true },
    displayName: 'ad_update (zernio MCP Server)',
  }
  writeFileSync(
    join(chats, 'session-2026-12-20T19-28-abcd1234.jsonl'),
    [
      JSON.stringify({ sessionId: 'abcd1234-0000', kind: 'main' }),
      JSON.stringify({
        id: 'm1',
        type: 'gemini',
        toolCalls: [{ ...call, status: 'scheduled' }],
      }),
      '{not json call-9',
      '',
    ].join('\n'),
  )
  writeFileSync(join(chats, 'session-2026-12-20T19-28-abcd1234-other.jsonl'), 'x')
  const calls = new SessionToolCalls(root, 'abcd1234-0000')
  assert.deepEqual(calls.get('call-9'), {
    name: 'mcp__zernio__ad_update',
    input: { campaign_id: 'c1', stage: true },
  })
  assert.equal(calls.get('call-0'), null)
  // The CLI appends; a record half written is read once it is whole.
  const later = JSON.stringify({ id: 'm2', toolCalls: [{ id: 'call-0', name: 'mcp_zernio_b', args: { x: 1 } }] })
  const file = join(chats, 'session-2026-12-20T19-28-abcd1234.jsonl')
  appendFileSync(file, later.slice(0, 20))
  assert.equal(calls.get('call-0'), null)
  appendFileSync(file, `${later.slice(20)}\n`)
  assert.deepEqual(calls.get('call-0'), { name: 'mcp__zernio__b', input: { x: 1 } })
  // Cut inside a character: the text is whole once the rest comes.
  const emoji = Buffer.from(`${JSON.stringify({ toolCalls: [{ id: 'call-e', name: 'mcp_zernio_c', args: { text: 'Sale 🚲 now' } }] })}\n`)
  const cut = emoji.indexOf(Buffer.from('🚲')) + 2
  appendFileSync(file, emoji.subarray(0, cut))
  assert.equal(calls.get('call-e'), null)
  appendFileSync(file, emoji.subarray(cut))
  assert.deepEqual(calls.get('call-e'), { name: 'mcp__zernio__c', input: { text: 'Sale 🚲 now' } })
  // Another session whose id starts the same: not this file.
  assert.equal(new SessionToolCalls(root, 'abcd1234-ffff').get('call-9'), null)
  // The first line names the session: a text in a later line does not.
  writeFileSync(
    join(chats, 'session-2026-12-20T19-29-abcd1234.jsonl'),
    `${JSON.stringify({ sessionId: 'other' })}\n${JSON.stringify({ text: '"sessionId":"abcd1234-eeee"', toolCalls: [{ id: 'call-9', name: 'mcp_x_y' }] })}\n`,
  )
  assert.equal(new SessionToolCalls(root, 'abcd1234-eeee').get('call-9'), null)
  assert.equal(new SessionToolCalls(tempRoot(), 'abcd1234-0000').get('call-9'), null)
})

test('the events of a prompt: thinking and text in one message, a retry starts the text again, a refused call', () => {
  let n = 0
  const t = new GeminiTurn(
    's1',
    () => null,
    () => `m${n++}`,
  )
  const ev = (u: Record<string, unknown>) => t.update(u as any)
  ev({
    sessionUpdate: 'agent_thought_chunk',
    content: { type: 'text', text: '**Plan**\nlook' },
  })
  ev({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'Half' },
  })
  ev({
    sessionUpdate: 'agent_thought_chunk',
    content: { type: 'text', text: 'retrying' },
    _meta: { retry: true },
  })
  ev({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'Whole' },
    _meta: { retry: true, reset: true },
  })
  // A call refused by the CLI's policy: an update with no tool_call before it. The title names the tool.
  const refused = ev({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'c1',
    status: 'failed',
    title: 'x_tool(a: 1)',
    content: [{ type: 'content', content: { type: 'text', text: 'denied by policy.' } }],
  })
  assert.deepEqual(
    refused.filter((e) => e.type === 'assistant'),
    [
      {
        type: 'assistant',
        messageId: 'm0',
        content: [
          { type: 'thinking', thinking: '**Plan**\nlook' },
          { type: 'text', text: 'Whole' },
          { type: 'tool_use', id: 'c1', name: 'x_tool', input: {} },
        ],
        chainPoint: { sdkSessionId: 's1', uuid: 'm0' },
        loginRefused: false,
      },
    ],
  )
  assert.deepEqual(refused.at(-1), {
    type: 'tool.results',
    results: [{ toolUseId: 'c1', content: 'denied by policy.', isError: true }],
    chainPoint: { sdkSessionId: 's1', uuid: 'c1:result' },
  })
  assert.deepEqual(ev({ sessionUpdate: 'usage_update', used: 1 }), [])
  const end = t.end({ stopReason: 'max_turn_requests' })
  assert.deepEqual(
    end.map((e) => e.type),
    ['result'],
  )
  assert.equal((end[0] as any).result.error, 'stopped: max_turn_requests')
})

test("the result is the last message's text: an empty last message has none, not an earlier message's", () => {
  let n = 0
  const t = new GeminiTurn(
    's1',
    () => ({ name: 'mcp__zernio__x', input: {} }),
    () => `m${n++}`,
  )
  t.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '{"old":true}' } } as any)
  t.update({ sessionUpdate: 'tool_call', toolCallId: 'c1', status: 'in_progress', title: 'x()' } as any)
  t.update({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed', content: [] } as any)
  t.update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hm' } } as any)
  const end = t.end({ stopReason: 'end_turn' })
  assert.equal((end.at(-1) as any).result.text, null)
})

// ---- the process on the fake ACP agent ---------------------------------------------------------------------------

test('each chat is a session of one CLI process, with its own MCP servers and key; the CLI runs in ACP mode', async () => {
  const agent = new FakeAcpAgent()
  const h = host(agent)
  const a = geminiProcess(h, {
    mcp: fixedMcp(toAcpServers(SERVERS)),
    resumeId: null,
  })
  const b = geminiProcess(h, {
    mcp: fixedMcp(
      toAcpServers({
        zernio: { ...SERVERS.zernio, headers: { Authorization: 'Bearer k2' } },
      }),
    ),
    resumeId: null,
  })
  a.send({ text: 'a', images: [] })
  b.send({ text: 'b', images: [] })
  await Promise.all([read(a[Symbol.asyncIterator](), 1), read(b[Symbol.asyncIterator](), 1)])
  assert.equal(agent.spawned.length, 1)
  assert.deepEqual(agent.spawned[0]!.args, ['--acp'])
  assert.equal(agent.spawned[0]!.cwd, join(h.opts.root, 'work'))
  assert.equal(agent.spawned[0]!.env.GEMINI_API_KEY, 'fake-gemini-key')
  const news = agent.received.filter((m) => m.method === 'session/new')
  assert.deepEqual(
    news.map((m) => m.params.mcpServers[0].headers[0].value),
    ['Bearer k1', 'Bearer k2'],
  )
  assert.equal(news[0]!.params.cwd, join(h.opts.root, 'work'))
  const init = agent.received.find((m) => m.method === 'initialize')!
  assert.deepEqual(init.params.clientCapabilities, {
    fs: { readTextFile: false, writeTextFile: false },
    terminal: false,
  })
  a.close()
  b.close()
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(agent.received.filter((m) => m.method === 'session/close').length, 2)
})

test('resume: the session is loaded; the history it replays is not news; the stored id is gemini:<session>', async () => {
  const agent = new FakeAcpAgent()
  agent.replay = [
    {
      sessionUpdate: 'user_message_chunk',
      content: { type: 'text', text: 'old' },
    },
    text('old answer').update,
  ]
  agent.prompts = [[text('new answer'), { end: { stopReason: 'end_turn' } }]]
  const proc = geminiProcess(host(agent), {
    mcp: fixedMcp(toAcpServers(SERVERS)),
    resumeId: 'gemini:sess-old',
  })
  proc.send({ text: 'again', images: [] })
  const events = await read(proc[Symbol.asyncIterator](), 1)
  const load = agent.received.find((m) => m.method === 'session/load')!
  assert.equal(load.params.sessionId, 'sess-old')
  assert.equal((events.find((e) => e.type === 'init') as any).conversationId, 'gemini:sess-old')
  assert.ok(isGeminiConversation('gemini:sess-old') && !isGeminiConversation('sess-old') && !isGeminiConversation(null))
  const point = (events.find((e) => e.type === 'assistant') as any).chainPoint
  assert.equal(point.sdkSessionId, 'gemini:sess-old')
  assert.deepEqual(
    events.filter((e) => e.type === 'text.delta').map((e: any) => e.text),
    ['new answer'],
  )
  const prompt = agent.received.find((m) => m.method === 'session/prompt')!
  assert.equal(prompt.params.sessionId, 'sess-old')
  proc.close()
})

test('a session that cannot start (no key): the first message gets the login card', async () => {
  const agent = new FakeAcpAgent()
  agent.newSessionError = {
    code: -32000,
    message: 'Gemini API key is missing or not configured.',
  }
  const proc = geminiProcess(host(agent, tempRoot(), null), {
    mcp: fixedMcp(toAcpServers(SERVERS)),
    resumeId: null,
  })
  proc.send({ text: 'hi', images: [] })
  const events = await read(proc[Symbol.asyncIterator](), 1)
  assert.equal(agent.spawned[0]!.env.GEMINI_API_KEY, undefined)
  assert.ok(events.some((e) => e.type === 'assistant' && e.loginRefused))
  const result = events.find((e) => e.type === 'result') as any
  assert.equal(result.result.ok, false)
  assert.match(result.result.error, /API key is missing/)
  proc.close()
})

test('the CLI dies mid-turn: the turn ends with its reason, the events end, and the next chat starts a new process', async () => {
  const agent = new FakeAcpAgent()
  agent.prompts = [[text('Working'), { waitForCancel: true }]]
  const h = host(agent)
  const proc = geminiProcess(h, {
    mcp: fixedMcp(toAcpServers(SERVERS)),
    resumeId: null,
  })
  proc.send({ text: 'hi', images: [] })
  const it = proc[Symbol.asyncIterator]()
  const first = await it.next()
  assert.ok(!first.done)
  await new Promise((r) => setTimeout(r, 20))
  agent.crash()
  const events = await read(it, 1)
  const result = events.find((e) => e.type === 'result') as any
  assert.equal(result.result.ok, false)
  assert.match(result.result.error, /ended \(exit 1\)/)
  assert.equal((await it.next()).done, true)
  geminiProcess(h, { mcp: fixedMcp([]), resumeId: null })
  assert.equal(agent.spawned.length, 2)
})

test('a permission request of the CLI is refused; plan mode is not offered', async () => {
  const agent = new FakeAcpAgent()
  const proc = geminiProcess(host(agent), {
    mcp: fixedMcp(toAcpServers(SERVERS)),
    resumeId: null,
  })
  proc.send({ text: 'hi', images: [] })
  await read(proc[Symbol.asyncIterator](), 1)
  agent.ask('session/request_permission', {
    sessionId: 'sess-1',
    toolCall: { toolCallId: 't' },
    options: [],
  })
  agent.ask('fs/read_text_file', { sessionId: 'sess-1', path: '/etc/passwd' })
  await new Promise((r) => setTimeout(r, 10))
  const answers = agent.received.filter((m) => m.id !== undefined && m.id >= 9000)
  assert.deepEqual(answers[0]!.result, { outcome: { outcome: 'cancelled' } })
  assert.match((answers[1]!.error as any).message, /does not offer fs\/read_text_file/)
  await proc.setPermissionMode('default')
  await assert.rejects(proc.setPermissionMode('plan'), /not available with Gemini/)
  assert.deepEqual(await proc.mcpServerStatus(), [{ name: 'zernio', status: 'pending' }])
  proc.close()
})

test('a CLI of another version runs no session: its tools or rules may differ', async () => {
  const agent = new FakeAcpAgent()
  agent.version = '0.75.0'
  const proc = geminiProcess(host(agent), { mcp: fixedMcp(toAcpServers(SERVERS)), resumeId: null })
  proc.send({ text: 'hi', images: [] })
  const events = await read(proc[Symbol.asyncIterator](), 1)
  assert.match((events.find((e) => e.type === 'result') as any).result.error, /0\.75\.0; Madison runs only 0\.74\.1/)
  assert.equal(agent.received.filter((m) => m.method === 'session/new').length, 0)
  proc.close()
})

test('a new key goes to the running CLI before the next session starts', async () => {
  const agent = new FakeAcpAgent()
  let key: string | null = null
  const h = new GeminiHost({
    command: 'gemini',
    root: tempRoot(),
    model: 'gemini-fake',
    servers: ['zernio'],
    instructions: 'x',
    apiKey: () => key,
    baseUrl: 'http://127.0.0.1:9',
    log: () => {},
    spawn: agent.spawn,
  })
  const a = geminiProcess(h, { mcp: fixedMcp([]), resumeId: null })
  a.send({ text: 'a', images: [] })
  await read(a[Symbol.asyncIterator](), 1)
  assert.equal(agent.spawned[0]!.env.GEMINI_API_KEY, undefined)
  assert.equal(agent.received.filter((m) => m.method === 'authenticate').length, 0)
  key = 'fake-new-key'
  const b = geminiProcess(h, { mcp: fixedMcp([]), resumeId: null })
  b.send({ text: 'b', images: [] })
  await read(b[Symbol.asyncIterator](), 1)
  const methods = agent.received.map((m) => m.method)
  assert.ok(methods.lastIndexOf('authenticate') < methods.lastIndexOf('session/new'))
  assert.deepEqual(agent.received.find((m) => m.method === 'authenticate')!.params, {
    methodId: 'gemini-api-key',
    _meta: { 'api-key': 'fake-new-key', gateway: { baseUrl: 'http://127.0.0.1:9' } },
  })
  // The same key again: no second authenticate, and still one process.
  const c = geminiProcess(h, { mcp: fixedMcp([]), resumeId: null })
  c.send({ text: 'c', images: [] })
  await read(c[Symbol.asyncIterator](), 1)
  assert.equal(agent.received.filter((m) => m.method === 'authenticate').length, 1)
  assert.equal(agent.spawned.length, 1)
  for (const p of [a, b, c]) p.close()
})

test('a session file that is gone: said as a conversation not found, so the chat starts a new one', async () => {
  const agent = new FakeAcpAgent()
  // As the CLI sends it: its own text is in data.details.
  agent.loadError = {
    code: -32603,
    message: 'Internal error',
    data: { details: 'Invalid session identifier "sess-old".\n  Use --list-sessions to see available sessions.' },
  }
  const proc = geminiProcess(host(agent), { mcp: fixedMcp(toAcpServers(SERVERS)), resumeId: 'sess-old' })
  proc.send({ text: 'hi', images: [] })
  const events = await read(proc[Symbol.asyncIterator](), 1)
  const error = (events.find((e) => e.type === 'result') as any).result.error as string
  assert.match(error, /No conversation found with session ID: sess-old$/)
  assert.doesNotMatch(error, /list-sessions/)
  proc.close()
})

test('a line over the limit is dropped, not the CLI; a reply in it fails its request only', async () => {
  const { AcpConnection } = await import('../src/runtime/gemini-acp.ts')
  const agent = new FakeAcpAgent()
  const logs: string[] = []
  const conn = new AcpConnection('gemini', [], { env: {}, cwd: '/', log: (m) => logs.push(m), spawn: agent.spawn, lineMax: 200 })
  await conn.ready
  // The fake answers no session/cancel: the reply below is the only one.
  const pending = conn.request('session/cancel', { sessionId: 'x' })
  const id = agent.received.at(-1)!.id!
  agent.raw(`{"jsonrpc":"2.0","id":${id},"result":{"stopReason":"${'x'.repeat(300)}`)
  agent.raw(`"}}\n`)
  await assert.rejects(pending, /reply was over 200 bytes/)
  // A long request of the agent with the same number fails nothing of Madison's.
  const other = conn.request('session/cancel', { sessionId: 'y' })
  const otherId = agent.received.at(-1)!.id!
  // In two writes, so the line is over the limit before its end comes: the drop path.
  agent.raw(`{"jsonrpc":"2.0","id":${otherId},"method":"session/request_permission","params":"${'x'.repeat(300)}`)
  agent.raw(`"}\n`)
  let settled = false
  other.then(
    () => (settled = true),
    () => (settled = true),
  )
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(settled, false)
  assert.equal(conn.closed, false)
  assert.equal(logs.filter((l) => /dropped a line over 200 bytes/.test(l)).length, 2)
  // The next line is read again.
  assert.deepEqual(await conn.request('session/close', { sessionId: 'x' }), {})
  conn.close()
})

test('a closed chat leaves no listener on the shared process', async () => {
  const agent = new FakeAcpAgent()
  const h = host(agent)
  const procs = Array.from({ length: 5 }, () => geminiProcess(h, { mcp: fixedMcp([]), resumeId: null }))
  for (const p of procs) p.close()
  await new Promise((r) => setTimeout(r, 10))
  const conn = h.connection() as any
  // The host's own listener only.
  assert.equal(conn.exitListeners.length, 1)
  assert.equal(conn.listeners.size, 0)
})

test('a CLI error whose text was JSON (a Gemini API error) keeps its message: a refused key is still the login card', async () => {
  const agent = new FakeAcpAgent()
  agent.newSessionError = {
    code: -32603,
    message: 'Internal error',
    data: { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } },
  }
  const proc = geminiProcess(host(agent), { mcp: fixedMcp([]), resumeId: null })
  proc.send({ text: 'hi', images: [] })
  const events = await read(proc[Symbol.asyncIterator](), 1)
  assert.ok(events.some((e) => e.type === 'assistant' && e.loginRefused))
  assert.match((events.find((e) => e.type === 'result') as any).result.error, /Internal error: API key not valid/)
  proc.close()
})

test("a CLI error's text: details first, an API error with its code and status, an empty one as it is", async () => {
  const cases: [unknown, RegExp, boolean][] = [
    [
      { details: 'the CLI text', error: { message: 'not this' } },
      /^the Gemini session did not start: Internal error: the CLI text$/,
      false,
    ],
    [
      { error: { code: 403, status: 'PERMISSION_DENIED', message: "Method doesn't allow unregistered callers." } },
      /unregistered callers\. \{"code":403,"status":"PERMISSION_DENIED","reasons":\[\]\}$/,
      true,
    ],
    [
      {
        error: {
          code: 429,
          status: 'RESOURCE_EXHAUSTED',
          message: 'You exceeded your current quota. Please retry in 34s.',
          details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }, { quotaId: 'not a name' }, null] }],
        },
      },
      /"reasons":\[\],"limits":\["GenerateRequestsPerDayPerProjectPerModel-FreeTier"\]\}$/,
      false,
    ],
    [{}, /^the Gemini session did not start: Internal error$/, false],
    [[{ error: { code: 429 } }], /Internal error: \[\{"error":\{"code":429\}\}\]$/, false],
  ]
  for (const [data, error, login] of cases) {
    const agent = new FakeAcpAgent()
    agent.newSessionError = { code: -32603, message: 'Internal error', data }
    const proc = geminiProcess(host(agent), { mcp: fixedMcp([]), resumeId: null })
    proc.send({ text: 'hi', images: [] })
    const events = await read(proc[Symbol.asyncIterator](), 1)
    assert.match((events.find((e) => e.type === 'result') as any).result.error, error)
    assert.equal(
      events.some((e) => e.type === 'assistant' && e.loginRefused),
      login,
      JSON.stringify(data),
    )
    proc.close()
  }
})

test('the CLI the agent image installs is the version the runtime runs', () => {
  const pin = JSON.parse(readFileSync(new URL('../../../infra/docker/gemini-cli.json', import.meta.url), 'utf8')) as { version: string }
  assert.equal(pin.version, GEMINI_CLI_VERSION)
})

// ---- the MCP proxy: the session's thread, the card ---------------------------------------------------------------

test('a Gemini session reaches its tools through the proxy with its own key and thread; a held write waits for the card', async () => {
  const seen: string[] = []
  const realUp = 'https://zernio.example/mcp'
  const fetchFn = (async (url: string, init: RequestInit) => {
    seen.push(`${url} ${String(init.body)}`)
    return Response.json({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'ran' }] } })
  }) as unknown as typeof fetch
  const all: Record<string, McpServerConfig> = {
    zernio: { type: 'http', url: realUp, headers: { Authorization: 'Bearer REAL-ZERNIO-TOKEN' } },
    local: { type: 'stdio', command: 'npx', args: ['local'], env: { LOCAL_TOKEN: 'REAL-LOCAL' } },
  }
  const proxy = new McpProxy(all, 'http://127.0.0.1:8787', { fetch: fetchFn })
  const S = 'g'.repeat(24)
  const store = new Store(':memory:')
  store.createSession({ id: S, userEmail: 'a@example.com', permissionMode: 'default', model: null })
  store.append(S, 'user.message', { messageId: 'm1', text: 'hi', images: [], userEmail: 'a@example.com' })
  const asked: HeldCall[] = []
  let decide: (v: { allow: true } | { allow: false; message?: string }) => void = () => {}
  proxy.setHost({
    chat: (id) => (id === S ? { sessionId: id, store } : null),
    folder: () => null,
    ask: (c) => {
      asked.push(c)
      return new Promise((r) => (decide = r))
    },
  })

  const mcp = geminiMcp(proxy, all, { kind: 'chat', sessionId: S })
  assert.deepEqual(mcp.servers.map((s) => s.name).sort(), ['madison', 'zernio'])
  const thread = mcp.servers[0]!.headers.find((h) => h.name === THREAD_HEADER)!.value
  assert.match(thread, /^gemini_[0-9a-f]{24}$/)
  for (const s of mcp.servers) {
    assert.equal(s.url, `http://127.0.0.1:8787/mcp-proxy/${s.name}`)
    assert.equal(s.headers.find((h) => h.name === THREAD_HEADER)!.value, thread)
    assert.match(s.headers.find((h) => h.name === 'Authorization')!.value, /^Bearer [0-9a-f]{64}$/)
  }
  assert.ok(!JSON.stringify(mcp.servers).includes('REAL'), 'no token in the CLI config')

  // A tool call as the CLI makes it: to the URL and with the headers the session got, nothing in _meta.
  const callTool = async (name: string, args: Record<string, unknown>) => {
    const zernio = mcp.servers.find((s) => s.name === 'zernio')!
    const res = await proxy.handle(
      new Request(zernio.url, {
        method: 'POST',
        headers: Object.fromEntries(zernio.headers.map((h) => [h.name, h.value])),
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      }),
      'zernio',
    )
    const body = await res.text()
    return { status: res.status, text: body ? (JSON.parse(body).result?.content?.[0]?.text ?? '') : '' }
  }
  const write = { operation_id: 'createPost', arguments: { body: { content: 'Hi' } } }
  const results: { status: number; text: string }[] = []
  const agent = new FakeAcpAgent()
  const stepCall = (name: string, args: Record<string, unknown>): FakeStep => ({
    run: async () => {
      results.push(await callTool(name, args))
    },
  })
  agent.prompts = [
    [stepCall('call_operation', write), { end: { stopReason: 'end_turn' } }],
    [stepCall('call_operation', write), { end: { stopReason: 'end_turn' } }],
    [stepCall('call_operation', write), { end: { stopReason: 'end_turn' } }],
    [stepCall('posts_list', {}), { end: { stopReason: 'end_turn' } }],
  ]
  const proc = geminiProcess(host(agent), { mcp, resumeId: null })
  const it = proc[Symbol.asyncIterator]()
  const sent = async () => {
    for (let i = 0; i < 100 && !agent.received.some((m) => m.method === 'session/new'); i++) await new Promise((r) => setTimeout(r, 5))
    return agent.received.find((m) => m.method === 'session/new')!.params.mcpServers as AcpMcpServer[]
  }
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 5))
    assert.ok(check())
  }

  // Allow: the write runs once, after the card.
  proc.send({ text: 'post it', images: [] })
  assert.deepEqual(await sent(), mcp.servers, 'the CLI gets the servers with the key and the thread header')
  await until(() => asked.length === 1)
  assert.equal(asked[0]!.sessionId, S)
  assert.equal(asked[0]!.toolName, 'mcp__zernio__call_operation')
  assert.deepEqual(asked[0]!.input, write)
  assert.equal(seen.length, 0, 'nothing reached Zernio while the card is open')
  decide({ allow: true })
  await read(it, 1)
  assert.equal(results[0]!.status, 200)
  assert.equal(seen.length, 1)
  assert.ok(seen[0]!.startsWith(realUp))

  // Deny: refused with the reason, nothing sent.
  proc.send({ text: 'again', images: [] })
  await until(() => asked.length === 2)
  decide({ allow: false, message: 'Not this week.' })
  await read(it, 1)
  assert.match(results[1]!.text, /Not this week/)
  assert.equal(seen.length, 1)

  // Stop while the card is open: the card closes, the call is refused, and the thread takes no call until the next prompt.
  proc.send({ text: 'once more', images: [] })
  await until(() => asked.length === 3)
  await proc.interrupt()
  await read(it, 1)
  assert.equal(asked[2]!.signal.aborted, true)
  assert.match(results[2]!.text, /ended before staff answered/)
  assert.match((await callTool('posts_list', {})).text, /no chat or job/)
  assert.equal(seen.length, 1)
  // The next prompt binds the thread again.
  proc.send({ text: 'list', images: [] })
  await read(it, 1)
  assert.equal(results[3]!.status, 200)
  assert.equal(seen.length, 2)

  // Closed: the key is gone.
  proc.close()
  assert.equal((await callTool('posts_list', {})).status, 401)
  assert.equal(proxy.liveKeys, 0)
})

test("a Gemini session's key is released when the process ends, and when the CLI cannot start", async () => {
  const agent = new FakeAcpAgent()
  const h = host(agent)
  const a = fixedMcp([])
  const proc = geminiProcess(h, { mcp: a, resumeId: null })
  proc.send({ text: 'hi', images: [] })
  await read(proc[Symbol.asyncIterator](), 1)
  agent.crash()
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(a.released, 1)
  const root = tempRoot()
  mkdirSync(join(root, 'work'))
  writeFileSync(join(root, 'work', 'x'), '')
  const b = fixedMcp([])
  assert.throws(() => geminiProcess(host(new FakeAcpAgent(), root), { mcp: b, resumeId: null }), /work/)
  assert.equal(b.released, 1)
})

test('a Gemini session that cannot start releases its key at once', async () => {
  const agent = new FakeAcpAgent()
  agent.newSessionError = { code: -32603, message: 'Internal error' }
  const m = fixedMcp([])
  const proc = geminiProcess(host(agent), { mcp: m, resumeId: null })
  proc.send({ text: 'hi', images: [] })
  await read(proc[Symbol.asyncIterator](), 1)
  assert.equal(m.released, 1)
  proc.close()
})

// ---- the runtime of the install, from the env ----------------------------------------------------------------------

test('the Gemini runtime from the env: only on gemini, only with the proxy; GEMINI_API_KEY wins over the key typed in the page', async () => {
  const dir = tempRoot()
  const proxy = new McpProxy({}, 'http://127.0.0.1:8787')
  const lines: string[] = []
  const log = (l: string) => lines.push(l)
  const cfg = {
    dataDir: dir,
    agentCwd: dir,
    callbackApps: { madison: { baseUrl: 'https://app.example', token: 'cb-token' } },
    mcp: {
      servers: {
        zernio: { type: 'http' as const, url: 'https://z.example' },
        odd_name: { type: 'http' as const, url: 'https://o.example' },
      },
    },
    mcpProxy: proxy,
  }
  assert.equal(geminiFromEnv({}, cfg, log), null)
  assert.equal(geminiFromEnv({ MADISON_PROVIDER: 'codex' }, cfg, log), null)
  assert.throws(() => geminiFromEnv({ MADISON_PROVIDER: 'gemini' }, { ...cfg, mcpProxy: null }, log), /MCP proxy/)

  const fromEnv = geminiFromEnv(
    { MADISON_PROVIDER: ' gemini\n', GEMINI_API_KEY: ' env-key ', GEMINI_MODEL: 'gemini-x', GOOGLE_GEMINI_BASE_URL: 'https://gw.example' },
    cfg,
    log,
  )!
  assert.equal(fromEnv.key, null, 'the setting wins: the page is not asked')
  assert.equal(fromEnv.host.opts.apiKey(), 'env-key')
  assert.equal(fromEnv.source(), 'settings')
  assert.equal(fromEnv.host.model, 'gemini-x')
  assert.equal(fromEnv.host.opts.baseUrl, 'https://gw.example')
  assert.equal(fromEnv.host.opts.root, join(dir, 'gemini'))
  assert.equal(fromEnv.host.opts.command, 'gemini', 'gemini on PATH by default')
  assert.equal(
    geminiFromEnv({ MADISON_PROVIDER: 'gemini', GEMINI_API_KEY: 'k', GEMINI_BIN: ' /opt/fake/gemini ' }, cfg, log)!.host.opts.command,
    '/opt/fake/gemini',
  )
  assert.deepEqual([...fromEnv.host.servers()].sort(), ['madison', 'zernio'])
  assert.ok(lines.some((l) => l.includes('odd_name is left out')))

  // No key in the settings: the key typed in the page, asked for on the callback route, in the web app's form only.
  const typed = `AIza${'k'.repeat(35)}`
  let answer: unknown = { key: typed }
  const asked: { url: string; auth: string | null }[] = []
  const fetchImpl = (async (url: string, init: RequestInit) => {
    asked.push({ url, auth: new Headers(init.headers).get('authorization') })
    return Response.json(answer)
  }) as unknown as typeof fetch
  const fromPage = geminiFromEnv({ MADISON_PROVIDER: 'gemini' }, cfg, log, fetchImpl)!
  assert.equal(GEMINI_DEFAULT_MODEL, 'gemini-3.8-flash')
  assert.equal(fromPage.host.model, GEMINI_DEFAULT_MODEL)
  // The page's model, when GEMINI_MODEL is not set; GEMINI_MODEL wins.
  let chosen: string | null = 'gemini-page'
  assert.equal(geminiFromEnv({ MADISON_PROVIDER: 'gemini' }, cfg, log, fetchImpl, () => chosen)!.host.model, 'gemini-page')
  assert.equal(
    geminiFromEnv({ MADISON_PROVIDER: 'gemini', GEMINI_MODEL: 'gemini-x' }, cfg, log, fetchImpl, () => chosen)!.host.model,
    'gemini-x',
  )
  chosen = null
  assert.equal(fromPage.host.opts.apiKey(), null)
  assert.equal(fromPage.source(), null, 'no key yet: /health says so')
  await fromPage.key!.ask()
  assert.equal(fromPage.source(), 'app')
  assert.equal(asked[0]!.url, 'https://app.example/api/internal/madison/provider-key/gemini')
  assert.equal(asked[0]!.auth, 'Bearer cb-token')
  assert.equal(fromPage.host.opts.apiKey(), typed)
  answer = { key: 'not a key; rm -rf' }
  await fromPage.key!.ask()
  assert.equal(fromPage.host.opts.apiKey(), typed, 'an answer of another form changes nothing')
  answer = { key: null }
  await fromPage.key!.ask()
  assert.equal(fromPage.host.opts.apiKey(), null)
  assert.equal(fromPage.source(), null)
  fromPage.key!.stop()
  assert.ok(!lines.join('\n').includes(typed), 'the key is never logged')
  // No web app to ask.
  assert.equal(geminiFromEnv({ MADISON_PROVIDER: 'gemini' }, { ...cfg, callbackApps: {} }, log)!.key, null)
})

test("Claude Code's environment gets neither the Gemini key nor the Gemini endpoint (an address can hold a key)", () => {
  const env = childEnv({ PATH: '/bin', GEMINI_API_KEY: 'g-key', GOOGLE_GEMINI_BASE_URL: 'https://gw.example/?key=x' })
  assert.equal(env.GEMINI_API_KEY, undefined)
  assert.equal(env.GOOGLE_GEMINI_BASE_URL, undefined)
  assert.equal(env.PATH, '/bin')
})

test('the instructions are written again before each new session, with no new CLI: an approved learning reaches the next chat', async () => {
  const agent = new FakeAcpAgent()
  const root = tempRoot()
  let instructions = 'first'
  const h = new GeminiHost({
    command: 'gemini',
    root,
    model: 'gemini-fake',
    servers: ['madison'],
    instructions: () => instructions,
    apiKey: () => 'fake-gemini-key',
    log: () => {},
    spawn: agent.spawn,
  })
  const file = join(root, 'instructions.md')
  const a = geminiProcess(h, { mcp: fixedMcp([]), resumeId: null })
  a.send({ text: 'a', images: [] })
  await read(a[Symbol.asyncIterator](), 1)
  assert.equal(readFileSync(file, 'utf8'), 'first')
  instructions = 'second, with a new learning'
  const b = geminiProcess(h, { mcp: fixedMcp([]), resumeId: null })
  b.send({ text: 'b', images: [] })
  await read(b[Symbol.asyncIterator](), 1)
  assert.equal(readFileSync(file, 'utf8'), 'second, with a new learning')
  assert.equal(agent.spawned.length, 1, 'the same CLI')
  // Instructions that cannot be read now: the session starts with the last ones, and the log says so.
  instructions = ''
  const broken = () => {
    throw new Error('the brain folder is gone')
  }
  ;(h.opts as { instructions: unknown }).instructions = broken
  const c = geminiProcess(h, { mcp: fixedMcp([]), resumeId: null })
  c.send({ text: 'c', images: [] })
  const cEvents = await read(c[Symbol.asyncIterator](), 1)
  assert.ok(cEvents.some((e) => e.type === 'result' && e.result.ok))
  assert.equal(readFileSync(file, 'utf8'), 'second, with a new learning')
  a.close()
  b.close()
  c.close()
  h.close()
})

test('a model chosen while the service runs: the CLI starts again with it once no session runs on it', async () => {
  const agent = new FakeAcpAgent()
  const root = tempRoot()
  let model = 'gemini-one'
  const h = new GeminiHost({
    command: 'gemini',
    root,
    model: () => model,
    servers: ['madison'],
    instructions: 'x',
    apiKey: () => 'fake-gemini-key',
    log: () => {},
    spawn: agent.spawn,
  })
  const settings = () => JSON.parse(readFileSync(join(root, '.gemini', 'settings.json'), 'utf8'))
  const a = geminiProcess(h, { mcp: fixedMcp([]), resumeId: null })
  a.send({ text: 'a', images: [] })
  await read(a[Symbol.asyncIterator](), 1)
  assert.equal(settings().model.name, 'gemini-one')
  model = 'gemini-two'
  // A resumed chat (session/load gives no model) says the model of the CLI it runs on, not the new choice.
  const b = geminiProcess(h, { mcp: fixedMcp([]), resumeId: 'gemini:sess-1' })
  b.send({ text: 'b', images: [] })
  const bEvents = await read(b[Symbol.asyncIterator](), 1)
  assert.equal(agent.spawned.length, 1, 'a session runs: it keeps its CLI')
  assert.equal((bEvents.find((e) => e.type === 'init') as { model?: string }).model, 'gemini-one')
  a.close()
  b.close()
  const c = geminiProcess(h, { mcp: fixedMcp([]), resumeId: null })
  c.send({ text: 'c', images: [] })
  await read(c[Symbol.asyncIterator](), 1)
  assert.equal(agent.spawned.length, 2)
  assert.equal(settings().model.name, 'gemini-two')
  c.close()
  h.close()
})

test('the CLI starts again with a new server list once no session runs on it; the instructions are read at each start', async () => {
  const agent = new FakeAcpAgent()
  const root = tempRoot()
  let names = ['madison']
  let instructions = 'first'
  const h = new GeminiHost({
    command: 'gemini',
    root,
    model: 'gemini-fake',
    servers: () => names,
    instructions: () => instructions,
    apiKey: () => 'fake-gemini-key',
    log: () => {},
    spawn: agent.spawn,
  })
  const settings = () => JSON.parse(readFileSync(join(root, '.gemini', 'settings.json'), 'utf8'))
  const a = geminiProcess(h, { mcp: fixedMcp([]), resumeId: null })
  a.send({ text: 'a', images: [] })
  await read(a[Symbol.asyncIterator](), 1)
  assert.deepEqual(settings().mcp.allowed, ['madison'])
  // A Zernio key typed in the page adds zernio: a session that runs keeps the CLI it has.
  names = ['madison', 'zernio']
  instructions = 'second'
  const b = geminiProcess(h, { mcp: fixedMcp([]), resumeId: null })
  b.send({ text: 'b', images: [] })
  await read(b[Symbol.asyncIterator](), 1)
  assert.equal(agent.spawned.length, 1)
  a.close()
  b.close()
  // No session runs: the next one starts a CLI with the new settings and instructions.
  const c = geminiProcess(h, { mcp: fixedMcp([]), resumeId: null })
  c.send({ text: 'c', images: [] })
  await read(c[Symbol.asyncIterator](), 1)
  assert.equal(agent.spawned.length, 2)
  assert.deepEqual(settings().mcp.allowed, ['madison', 'zernio'])
  assert.equal(readFileSync(join(root, 'instructions.md'), 'utf8').includes('second'), true)
  // The same list: the same CLI.
  c.close()
  const d = geminiProcess(h, { mcp: fixedMcp([]), resumeId: null })
  d.send({ text: 'd', images: [] })
  await read(d[Symbol.asyncIterator](), 1)
  assert.equal(agent.spawned.length, 2)
  d.close()
})

test('a key removed in the page: the CLI, which holds it in memory, ends with its chats; the next one starts without it', async () => {
  const agent = new FakeAcpAgent()
  agent.prompts = [[text('working'), { waitForCancel: true }]]
  let key: string | null = 'fake-gemini-key'
  const lines: string[] = []
  const h = new GeminiHost({
    command: 'gemini',
    root: tempRoot(),
    model: 'gemini-fake',
    servers: [],
    instructions: 'You are Madison.',
    apiKey: () => key,
    log: (l) => lines.push(l),
    spawn: agent.spawn,
  })
  const a = geminiProcess(h, { mcp: fixedMcp([]), resumeId: null })
  a.send({ text: 'a', images: [] })
  const it = a[Symbol.asyncIterator]()
  await it.next()
  // The key is gone, and nobody said so yet (GEMINI_API_KEY was the key, or the answer is late): the next session finds out.
  key = null
  const b = geminiProcess(h, { mcp: fixedMcp([]), resumeId: null })
  b.send({ text: 'b', images: [] })
  const bEvents = await read(b[Symbol.asyncIterator](), 1)
  assert.match((bEvents.find((e) => e.type === 'result') as any).result.error, /no Gemini API key/)
  const aEvents = await read(it, 1)
  assert.equal((aEvents.find((e) => e.type === 'result') as any).result.ok, false, 'the running turn ended with the CLI')
  assert.match((aEvents.find((e) => e.type === 'result') as any).result.error, /Gemini API key was removed/)
  assert.ok(lines.some((l) => l.includes('the key was removed')))
  // The next session starts a CLI without a key.
  const c = geminiProcess(h, { mcp: fixedMcp([]), resumeId: null })
  c.send({ text: 'c', images: [] })
  await read(c[Symbol.asyncIterator](), 1)
  assert.equal(agent.spawned.length, 2)
  assert.equal(agent.spawned[1]!.env.GEMINI_API_KEY, undefined)
  c.close()
  // forgetKey with no key held does nothing.
  h.forgetKey()
  assert.equal(agent.spawned.length, 2)
})

test('a turn of a session that did not start points at no conversation, so its message can still be edited', async () => {
  const agent = new FakeAcpAgent()
  agent.newSessionError = { code: -32000, message: 'Gemini API key is missing or not configured.' }
  const proc = geminiProcess(host(agent, tempRoot(), null), { mcp: fixedMcp([]), resumeId: null })
  proc.send({ text: 'hi', images: [] })
  const events = await read(proc[Symbol.asyncIterator](), 1)
  for (const e of events) if (e.type === 'assistant') assert.equal(e.chainPoint.sdkSessionId, null)
  proc.close()
})

test('the Gemini runtime from the env: the settings and the start check name the HTTP servers only; a removed typed key ends the CLI', async () => {
  const dir = tempRoot()
  const proxy = new McpProxy({}, 'http://127.0.0.1:8787')
  const cfg = {
    dataDir: dir,
    agentCwd: dir,
    callbackApps: { madison: { baseUrl: 'https://app.example', token: 'cb-token' } },
    mcp: {
      servers: {
        second: { type: 'http' as const, url: 'https://s.example' },
        local: { type: 'stdio' as const, command: 'local-mcp' },
      } as Record<string, any>,
      skipped: { zernio: ['ZERNIO_API_KEY'] },
    },
    mcpProxy: proxy,
  }
  let answer: unknown = { key: `AIza${'k'.repeat(35)}` }
  const fetchImpl = (async () => Response.json(answer)) as unknown as typeof fetch
  const lines: string[] = []
  const g = geminiFromEnv({ MADISON_PROVIDER: 'gemini' }, cfg, (l) => lines.push(l), fetchImpl)!
  // No session gets a stdio server (the proxy serves HTTP only), nor one that waits for its key.
  assert.deepEqual([...g.host.servers()].sort(), ['madison', 'second'])
  assert.ok(lines.some((l) => l.includes('local is left out')))
  await g.key!.ask()
  const agent = new FakeAcpAgent()
  g.host.opts.spawn = agent.spawn
  g.host.opts.command = 'gemini'
  assert.deepEqual((await g.host.check()).map((s) => s.name).sort(), ['madison', 'second'])
  // The Zernio key arrives: zernio joins the list, read at the next start of the CLI.
  cfg.mcp.servers.zernio = { type: 'http', url: 'https://z.example' }
  assert.deepEqual([...g.host.servers()].sort(), ['madison', 'second', 'zernio'])
  const conn = g.host.connection()
  answer = { key: null }
  await g.key!.ask()
  assert.equal(conn.closed, true, 'the CLI that held the removed key ended')
  g.key!.stop()
})

test('a key removed while the CLI takes it: the session does not start, and the CLI that took it ends', async () => {
  const agent = new FakeAcpAgent()
  let key: string | null = null
  const h = new GeminiHost({
    command: 'gemini',
    root: tempRoot(),
    model: 'gemini-fake',
    servers: [],
    instructions: 'You are Madison.',
    apiKey: () => key,
    log: () => {},
    spawn: agent.spawn,
  })
  // The CLI starts with no key (the startup check), then a key is typed, then removed while authenticate runs.
  await h.check()
  key = `AIza${'k'.repeat(35)}`
  agent.onAuthenticate = () => {
    key = null
    h.forgetKey()
  }
  const a = geminiProcess(h, { mcp: fixedMcp([]), resumeId: null })
  a.send({ text: 'a', images: [] })
  const events = await read(a[Symbol.asyncIterator](), 1)
  assert.match((events.find((e) => e.type === 'result') as any).result.error, /no Gemini API key/)
  agent.onAuthenticate = null
  await new Promise((r) => setImmediate(r))
  const b = geminiProcess(h, { mcp: fixedMcp([]), resumeId: null })
  b.send({ text: 'b', images: [] })
  await read(b[Symbol.asyncIterator](), 1)
  assert.equal(agent.spawned.length, 2, 'the CLI that took the removed key ended')
  assert.equal(agent.spawned[1]!.env.GEMINI_API_KEY, undefined)
  b.close()
})

test('a turn of a resume that did not start points at the resumed conversation', async () => {
  const agent = new FakeAcpAgent()
  agent.loadError = { code: -32000, message: 'API key not valid. Please pass a valid API key.' }
  const proc = geminiProcess(host(agent), { mcp: fixedMcp([]), resumeId: 'gemini:sess-old' })
  proc.send({ text: 'hi', images: [] })
  const events = await read(proc[Symbol.asyncIterator](), 1)
  const points = events.filter((e) => e.type === 'assistant').map((e: any) => e.chainPoint.sdkSessionId)
  assert.ok(points.length > 0)
  for (const p of points) assert.equal(p, 'gemini:sess-old')
  proc.close()
})

test('Stop while a session starts: its message does not go out, the turn ends, and the next message does go out', async () => {
  const agent = new FakeAcpAgent()
  const proc = geminiProcess(host(agent), { mcp: fixedMcp([]), resumeId: null })
  const it = proc[Symbol.asyncIterator]()
  proc.send({ text: 'stopped', images: [] })
  await proc.interrupt()
  const events = await read(it, 1)
  const result = events.find((e) => e.type === 'result') as { result: { ok: boolean } }
  assert.equal(result.result.ok, false)
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(agent.received.filter((m) => m.method === 'session/prompt').length, 0)
  proc.send({ text: 'next', images: [] })
  await read(it, 1)
  const prompts = agent.received.filter((m) => m.method === 'session/prompt')
  assert.equal(prompts.length, 1)
  assert.match(JSON.stringify(prompts[0]!.params), /next/)
  proc.close()
})

test('geminiOnce: a run that calls more tools than maxToolCalls fails; the free tools do not count', async () => {
  const { geminiOnce } = await import('../src/runtime/gemini.ts')
  for (const [paid, fails] of [
    [5, false],
    [6, true],
  ] as const) {
    const agent = new FakeAcpAgent()
    const steps = (n: number, name: string) =>
      Array.from({ length: n }, (_, i) => [toolCall(`${name}-${i}`, name), toolDone(`${name}-${i}`, 'ok')]).flat()
    agent.prompts = [[...steps(20, 'free_read'), ...steps(paid, 'posts_list'), { end: { stopReason: 'end_turn' } }]]
    const asked = geminiOnce(host(agent), { instructions: 'Name it.', text: 'hello', maxToolCalls: 5, freeTools: ['free_read'] })
    if (fails) await assert.rejects(asked, /error_max_turns: the run made more than 5 tool calls/)
    else await asked
  }
})
