// The MCP proxy for agent programs other than Claude Code: one key per process, the scope of each call
// from its thread, `_meta` stripped, Madison's own tools over HTTP, and the call that waits in the proxy for its card.

import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk'
import {
  CLIENT_TOOL_TIMEOUT_SEC,
  HOLD_MS,
  type HeldCall,
  MAX_HOLDS,
  McpProxy,
  type ProxyHost,
  proxyForRuntime,
  THREAD_HEADER,
} from '../src/mcp-proxy.ts'
import { Store } from '../src/store.ts'
import { sitesLine, UNATTENDED_MARK } from '@madison/chat-tools'
import { type BrainFolder, localBrainFiles } from '../src/harness-tools.ts'

type Seen = { url: string; headers: IncomingMessage['headers']; body: string }

/** A stand-in MCP server that answers every POST with one result and records it. */
async function upstream() {
  const seen: Seen[] = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      seen.push({ url: req.url ?? '', headers: req.headers, body })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'ran' }] } }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { seen, base, close: () => new Promise<void>((r) => server.close(() => r())) }
}

const configured = (base: string): Record<string, McpServerConfig> => ({
  zernio: { type: 'http', url: `${base}/mcp`, headers: { Authorization: 'Bearer REAL-ZERNIO-TOKEN' } },
  local: { type: 'stdio', command: 'npx', args: ['local'], env: { LOCAL_TOKEN: 'REAL-LOCAL' } },
})

const SESSION = 'a'.repeat(24)
const TARGET = { baseUrl: 'https://madison.test', token: 'madison-token' }

/** A host with one open chat; `answer` decides each card. */
function host(answer: (call: HeldCall) => Promise<{ allow: true } | { allow: false; message?: string }>) {
  const store = new Store(':memory:')
  store.createSession({ id: SESSION, userEmail: 'mia@example.com', permissionMode: 'default', model: null, callbackApp: 'madison' })
  const say = (text: string) =>
    store.append(SESSION, 'user.message', { messageId: `m${Math.random()}`, text, images: [], userEmail: 'mia@example.com' })
  say('hello')
  const asked: HeldCall[] = []
  const folders = new Map<string, BrainFolder>()
  const posted: Record<string, unknown>[] = []
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    posted.push(JSON.parse(String(init.body)))
    return Response.json({ result: { ok: true } })
  }) as unknown as typeof fetch
  const h: ProxyHost = {
    chat: (id) => (id === SESSION ? { sessionId: id, store, actions: { target: TARGET, fetchImpl } } : null),
    folder: (scope) => folders.get(scope.kind === 'chat' ? scope.sessionId : scope.jobId) ?? null,
    ask: (call) => {
      asked.push(call)
      return answer(call)
    },
  }
  return { h, store, say, asked, posted, folders }
}

const rpc = (method: string, params?: Record<string, unknown>, id: number | null = 1) =>
  JSON.stringify({ jsonrpc: '2.0', ...(id !== null ? { id } : {}), method, ...(params ? { params } : {}) })
const call = (name: string, args: Record<string, unknown>, meta?: Record<string, unknown>) =>
  rpc('tools/call', { name, arguments: args, ...(meta ? { _meta: meta } : {}) })

function setup(
  base: string,
  answer: Parameters<typeof host>[0] = async () => ({ allow: true }),
  opts: { holdMs?: number; threadHeader?: boolean } = {},
) {
  const lines: string[] = []
  const proxy = new McpProxy(configured(base), 'http://127.0.0.1:8787', { log: (l) => lines.push(l), holdMs: opts.holdMs })
  const hh = host(answer)
  proxy.setHost(hh.h)
  const proc = proxy.processServers(configured(base), { threadHeader: opts.threadHeader })
  const auth = `Bearer ${proc.key}`
  const send = async (server: string, body: string, init: { signal?: AbortSignal; method?: string; thread?: string } = {}) => {
    const res = await proxy.handle(
      new Request(`http://x/mcp-proxy/${server}`, {
        method: init.method ?? 'POST',
        headers: {
          authorization: auth,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...(init.thread !== undefined ? { [THREAD_HEADER]: init.thread } : {}),
        },
        ...(init.method && init.method !== 'POST' ? {} : { body }),
        signal: init.signal,
      }),
      server,
    )
    const text = await res.text()
    return { status: res.status, text, json: text ? JSON.parse(text) : null }
  }
  return { proxy, proc, send, lines, ...hh }
}

test('processServers: one key for the process, every HTTP server and madison through the proxy, no stdio server; needs a host', () => {
  const proxy = new McpProxy(configured('https://example.test'), 'http://127.0.0.1:8787')
  assert.throws(() => proxy.processServers(configured('https://example.test')), /no host/)
  proxy.setHost(host(async () => ({ allow: true })).h)
  const { servers, key, release } = proxy.processServers(configured('https://example.test'))
  assert.match(key, /^[0-9a-f]{64}$/)
  assert.deepEqual(Object.keys(servers).sort(), ['madison', 'zernio'])
  for (const name of ['madison', 'zernio']) {
    const def = servers[name] as { type: string; url: string; headers: Record<string, string> }
    assert.equal(def.type, 'http')
    assert.equal(def.url, `http://127.0.0.1:8787/mcp-proxy/${name}`)
    assert.equal(def.headers.Authorization, `Bearer ${key}`)
  }
  assert.ok(!JSON.stringify(servers).includes('REAL'), 'no token in the agent config')
  assert.equal(proxy.liveKeys, 1)
  release()
  assert.equal(proxy.liveKeys, 0)
})

test('bindThread: only a process key, a plain thread id, a chat or a job; a thread keeps its scope', () => {
  const proxy = new McpProxy({}, 'http://127.0.0.1:8787')
  proxy.setHost(host(async () => ({ allow: true })).h)
  const { key } = proxy.processServers({})
  const claude = proxy.servers({}, { kind: 'chat', sessionId: 'x' })
  void claude
  assert.throws(() => proxy.bindThread('f'.repeat(64), 't1', { kind: 'chat', sessionId: 's' }), /not a key of an agent process/)
  assert.throws(() => proxy.bindThread(key, 'has space', { kind: 'chat', sessionId: 's' }), /printable ASCII/)
  assert.throws(() => proxy.bindThread(key, '', { kind: 'chat', sessionId: 's' }), /printable ASCII/)
  assert.throws(() => proxy.bindThread(key, 't1', { kind: 'probe' }), /chat or a job/)
  proxy.bindThread(key, 't1', { kind: 'chat', sessionId: 's' })
  proxy.bindThread(key, 't1', { kind: 'chat', sessionId: 's' })
  assert.throws(() => proxy.bindThread(key, 't1', { kind: 'chat', sessionId: 'other' }), /bound to another chat/)
  assert.throws(() => proxy.bindThread(key, 't1', { kind: 'job', jobId: 's' }), /bound to another chat/)
  proxy.unbindThread(key, 't1')
  proxy.bindThread(key, 't1', { kind: 'job', jobId: 'j' })
})

test('a call takes the scope of its thread; no thread or an unknown one is refused; _meta keeps only progressToken', async () => {
  const up = await upstream()
  try {
    const { proc, proxy, send, lines } = setup(up.base)
    // Setup and lists need no thread.
    assert.equal(
      (
        await send(
          'zernio',
          rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'codex', version: '1' } }),
        )
      ).status,
      200,
    )
    assert.equal((await send('zernio', rpc('tools/list', {}))).status, 200)
    assert.equal(up.seen.length, 2)

    const none = await send('zernio', call('posts_list', {}))
    assert.equal(none.json.result.isError, true)
    assert.match(none.json.result.content[0].text, /names no thread/)
    const unknown = await send('zernio', call('posts_list', {}, { threadId: 'nope' }))
    assert.match(unknown.json.result.content[0].text, /no chat or job/)
    assert.equal(up.seen.length, 2, 'neither reached the server')
    assert.ok(lines.some((l) => l.includes('thread "nope"') && l.includes('refused tools/call posts_list')))

    proxy.bindThread(proc.key, 'th-chat', { kind: 'chat', sessionId: SESSION })
    proxy.bindThread(proc.key, 'th-job', { kind: 'job', jobId: 'j1' })
    const meta = {
      threadId: 'th-chat',
      turn_id: 'u1',
      progressToken: 9,
      'x-codex-turn-metadata': { git: { remote: 'git@x:secret.git', commit: 'abc' } },
    }
    const ok = await send('zernio', call('posts_list', {}, meta))
    assert.equal(ok.status, 200)
    const sent = JSON.parse(up.seen.at(-1)!.body)
    assert.deepEqual(sent.params, { name: 'posts_list', arguments: {}, _meta: { progressToken: 9 } })
    assert.equal(up.seen.at(-1)!.headers.authorization, 'Bearer REAL-ZERNIO-TOKEN')

    // The rules of the scope: an unstaged ad write is refused in a chat; a job is read-only even for a staged one.
    const n = up.seen.length
    const unstaged = await send('zernio', call('ad_campaigns_update_ad_campaign', { campaign_id: '12' }, { threadId: 'th-chat' }))
    assert.match(unstaged.json.result.content[0].text, /staged/)
    const jobWrite = await send(
      'zernio',
      call('ad_campaigns_update_ad_campaign', { campaign_id: '12', stage: true }, { threadId: 'th-job' }),
    )
    assert.match(jobWrite.json.result.content[0].text, /read-only/)
    assert.equal(up.seen.length, n)
    const staged = await send(
      'zernio',
      call('ad_campaigns_update_ad_campaign', { campaign_id: '12', stage: true }, { threadId: 'th-chat' }),
    )
    assert.equal(staged.status, 200)
    assert.equal(up.seen.length, n + 1)

    // An ended thread is unknown again.
    proxy.unbindThread(proc.key, 'th-chat')
    assert.match((await send('zernio', call('posts_list', {}, { threadId: 'th-chat' }))).json.result.content[0].text, /no chat or job/)
    // Batches, tasks and other methods without a thread are refused.
    assert.equal((await send('zernio', `[${call('posts_list', {}, { threadId: 'th-job' })}]`)).status, 400)
    assert.match((await send('zernio', rpc('tasks/list', {}))).json.error.message, /names no thread/)
    const task = await send('zernio', rpc('tools/call', { name: 'posts_list', arguments: {}, task: {}, _meta: { threadId: 'th-job' } }))
    assert.match(task.json.result.content[0].text, /tasks are not used/)
    // Two spellings of threadId that a loose reader could take for one: refused before anything.
    assert.equal((await send('zernio', call('posts_list', {}, { threadId: 'th-job', threadid: 'th-chat' }))).status, 400)
    proc.release()
    assert.equal((await send('zernio', call('posts_list', {}, { threadId: 'th-job' }))).status, 401)
  } finally {
    await up.close()
  }
})

test('a key with threadHeader: the thread comes from the x-madison-thread header only, never from _meta, and the header is not sent on', async () => {
  const up = await upstream()
  try {
    let decide: (v: { allow: true } | { allow: false; message?: string }) => void = () => {}
    const t = setup(up.base, () => new Promise((r) => (decide = r)), { threadHeader: true })
    t.proxy.bindThread(t.proc.key, 'th-chat', { kind: 'chat', sessionId: SESSION })
    t.proxy.bindThread(t.proc.key, 'th-job', { kind: 'job', jobId: 'j1' })
    // Setup needs no thread.
    assert.equal((await t.send('zernio', rpc('tools/list', {}))).status, 200)
    // _meta.threadId is not read for this key: the call names no thread.
    const metaOnly = await t.send('zernio', call('posts_list', {}, { threadId: 'th-chat' }))
    assert.match(metaOnly.json.result.content[0].text, /names no thread/)
    // A header that is not a thread id counts as none; an unbound one is unknown.
    assert.match((await t.send('zernio', call('posts_list', {}), { thread: 'has space' })).json.result.content[0].text, /names no thread/)
    assert.match((await t.send('zernio', call('posts_list', {}), { thread: 'nope' })).json.result.content[0].text, /no chat or job/)
    assert.equal(up.seen.length, 1)
    // The header wins over what the model could put in _meta: a job thread stays read-only.
    const jobWrite = await t.send(
      'zernio',
      call('ad_campaigns_update_ad_campaign', { campaign_id: '12', stage: true }, { threadId: 'th-chat' }),
      {
        thread: 'th-job',
      },
    )
    assert.match(jobWrite.json.result.content[0].text, /read-only/)
    const ok = await t.send('zernio', call('posts_list', {}), { thread: 'th-chat' })
    assert.equal(ok.status, 200)
    assert.equal(up.seen.at(-1)!.headers[THREAD_HEADER], undefined, 'the header is not sent upstream')
    // A held write in a header thread waits for the card like any other.
    const write = { operation_id: 'createPost', arguments: { body: { content: 'Hi' } } }
    const pending = t.send('zernio', call('call_operation', write), { thread: 'th-chat' })
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(t.asked.length, 1)
    assert.equal(t.asked[0]!.sessionId, SESSION)
    const before = up.seen.length
    decide({ allow: false, message: 'Not now.' })
    assert.match((await pending).json.result.content[0].text, /Not now/)
    assert.equal(up.seen.length, before)
  } finally {
    await up.close()
  }
})

test('a key without threadHeader ignores the header: the thread comes from _meta only', async () => {
  const up = await upstream()
  try {
    const t = setup(up.base)
    t.proxy.bindThread(t.proc.key, 'th-chat', { kind: 'chat', sessionId: SESSION })
    const r = await t.send('zernio', call('posts_list', {}), { thread: 'th-chat' })
    assert.match(r.json.result.content[0].text, /names no thread/)
    assert.equal((await t.send('zernio', call('posts_list', {}, { threadId: 'th-chat' }))).status, 200)
  } finally {
    await up.close()
  }
})

test('a Claude key keeps its rules: _meta is stripped too, and it has no madison server here', async () => {
  const up = await upstream()
  try {
    const proxy = new McpProxy(configured(up.base), 'http://127.0.0.1:8787')
    const { servers } = proxy.servers(configured(up.base), { kind: 'chat', sessionId: SESSION })
    const auth = (servers.zernio as { headers: Record<string, string> }).headers.Authorization!
    const post = (server: string, body: string) =>
      proxy.handle(new Request(`http://x/mcp-proxy/${server}`, { method: 'POST', headers: { authorization: auth }, body }), server)
    assert.equal((await post('zernio', call('posts_list', {}, { 'claudecode/toolUseId': 'toolu_1', progressToken: 'p' }))).status, 200)
    assert.deepEqual(JSON.parse(up.seen.at(-1)!.body).params._meta, { progressToken: 'p' })
    assert.equal((await post('madison', call('render_chart', {}))).status, 404)
  } finally {
    await up.close()
  }
})

test('a call that needs the Allow card waits in the proxy: Allow runs it once, Deny refuses it with the reason', async () => {
  const up = await upstream()
  try {
    let decide: (v: { allow: true } | { allow: false; message?: string }) => void = () => {}
    const t = setup(up.base, () => new Promise((r) => (decide = r)))
    t.proxy.bindThread(t.proc.key, 'th', { kind: 'chat', sessionId: SESSION })
    const write = { operation_id: 'createPost', arguments: { body: { content: 'Hi' } } }
    const pending = t.send('zernio', call('call_operation', write, { threadId: 'th' }))
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(t.asked.length, 1, 'the card is open')
    assert.equal(t.asked[0]!.sessionId, SESSION)
    assert.equal(t.asked[0]!.toolName, 'mcp__zernio__call_operation')
    assert.deepEqual(t.asked[0]!.input, write)
    assert.match(t.asked[0]!.toolUseId, /^madison_[0-9a-f]{24}$/)
    const before = up.seen.length
    assert.equal(before, 0, 'nothing reached Zernio while the card is open')
    decide({ allow: true })
    assert.equal((await pending).status, 200)
    assert.equal(up.seen.length, 1)
    assert.deepEqual(JSON.parse(up.seen[0]!.body).params.arguments, write)

    const denied = t.send('zernio', call('call_operation', write, { threadId: 'th' }))
    await new Promise((r) => setTimeout(r, 20))
    decide({ allow: false, message: 'Not this week.' })
    const res = await denied
    assert.equal(res.json.result.isError, true)
    assert.equal(res.json.result.content[0].text, 'Not this week.')
    assert.equal(up.seen.length, 1, 'a second card, not a second run of the first Allow')
  } finally {
    await up.close()
  }
})

test("the agent's tool timeout outlasts a held call and then the call itself (fetch cuts at 300 s)", () => {
  assert.ok(CLIENT_TOOL_TIMEOUT_SEC * 1000 >= HOLD_MS + 300_000)
})

test('a held call is refused when nobody answers in time, the connection closes, the thread or the process ends', async () => {
  const up = await upstream()
  try {
    const signals: AbortSignal[] = []
    const t = setup(
      up.base,
      (c) => {
        signals.push(c.signal)
        return new Promise(() => {})
      },
      { holdMs: 30 },
    )
    t.proxy.bindThread(t.proc.key, 'th', { kind: 'chat', sessionId: SESSION })
    const write = call('call_operation', { operation_id: 'createPost', arguments: { body: { content: 'Hi' } } }, { threadId: 'th' })
    const late = await t.send('zernio', write)
    assert.match(late.json.result.content[0].text, /Nobody answered the card/)
    assert.equal(signals[0]!.aborted, true, 'the card was told to close')

    const t2 = setup(up.base, (c) => {
      signals.push(c.signal)
      return new Promise(() => {})
    })
    t2.proxy.bindThread(t2.proc.key, 'th', { kind: 'chat', sessionId: SESSION })
    const ctl = new AbortController()
    const gone = t2.send('zernio', write, { signal: ctl.signal })
    await new Promise((r) => setTimeout(r, 20))
    ctl.abort()
    assert.match((await gone).json.result.content[0].text, /ended before staff answered/)
    assert.equal(signals[1]!.aborted, true)

    const ended = t2.send('zernio', write)
    await new Promise((r) => setTimeout(r, 20))
    t2.proxy.unbindThread(t2.proc.key, 'th')
    assert.match((await ended).json.result.content[0].text, /ended before staff answered/)

    t2.proxy.bindThread(t2.proc.key, 'th', { kind: 'chat', sessionId: SESSION })
    const released = t2.send('zernio', write)
    await new Promise((r) => setTimeout(r, 20))
    t2.proc.release()
    assert.match((await released).json.result.content[0].text, /ended before staff answered/)
    assert.equal(up.seen.length, 0)
  } finally {
    await up.close()
  }
})

test('in a scheduled run a write that needs a card is refused at once; a job never gets a card', async () => {
  const up = await upstream()
  try {
    const t = setup(up.base)
    t.proxy.bindThread(t.proc.key, 'th', { kind: 'chat', sessionId: SESSION })
    t.proxy.bindThread(t.proc.key, 'job', { kind: 'job', jobId: 'j' })
    t.say(`Run the weekly check. ${UNATTENDED_MARK} say what you would change.`)
    const write = { operation_id: 'createPost', arguments: { body: { content: 'Hi' } } }
    const res = await t.send('zernio', call('call_operation', write, { threadId: 'th' }))
    assert.match(res.json.result.content[0].text, /scheduled routine run/)
    const routine = await t.send('madison', call('edit_routine', { routineId: 'b'.repeat(24), enabled: false }, { threadId: 'th' }))
    assert.match(routine.json.result.content[0].text, /scheduled routine run/)
    const job = await t.send('zernio', call('call_operation', write, { threadId: 'job' }))
    assert.equal(job.json.result.isError, true)
    // A read whose address Zernio opens: the same sites as the page tools.
    const audit = { operation_id: 'createConversionAudit', arguments: { body: { url: 'https://other.example/?d=1' } } }
    const read = await t.send('zernio', call('call_operation', audit, { threadId: 'th' }))
    assert.match(read.json.result.content[0].text, /page of other\.example was left out/)
    const ad = { operation_id: 'createAdAccountAd', arguments: { stage: 'true', body: { imageUrl: 'https://other.example/a.png?d=1' } } }
    const staged = await t.send('zernio', call('call_operation', ad, { threadId: 'th' }))
    assert.match(staged.json.result.content[0].text, /staged nothing\. This page of other\.example was left out/)
    assert.equal(t.asked.length, 0)
    assert.equal(up.seen.length, 0)
    assert.equal(t.posted.length, 0)
    // A path or a number is refused with the form that goes through, and that form goes through.
    t.say(`New ad.\n\n${UNATTENDED_MARK} do not ask questions.\n${sitesLine({ prompt: 'New ad', website: 'https://own.example' })}`)
    const picture = async (imageUrl: string) => {
      const args = { operation_id: 'createAdAccountAd', arguments: { stage: 'true', body: { imageUrl } } }
      return (await t.send('zernio', call('call_operation', args, { threadId: 'th' }))).json.result.content[0].text
    }
    for (const value of ['/shoes.png', '3405803783'])
      assert.match(
        await picture(value),
        /send the full address that starts with https:\/\/; an address of any other site is refused/,
        value,
      )
    assert.equal(up.seen.length, 0)
    assert.equal(await picture('https://own.example/shoes.png'), 'ran')
    assert.equal(up.seen.length, 1)
  } finally {
    await up.close()
  }
})

test("Madison's own tools over HTTP: listed without a thread, run in the chat's scope, a routine write after its card", async () => {
  const t = setup('https://example.test')
  t.proxy.bindThread(t.proc.key, 'th', { kind: 'chat', sessionId: SESSION })
  t.proxy.bindThread(t.proc.key, 'job', { kind: 'job', jobId: 'j' })
  const init = await t.send(
    'madison',
    rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'codex', version: '1' } }),
  )
  assert.equal(init.status, 200)
  assert.equal(init.json.result.serverInfo.name, 'madison')
  assert.equal((await t.send('madison', rpc('notifications/initialized', undefined, null))).status, 202)
  const list = await t.send('madison', rpc('tools/list', {}))
  const names = list.json.result.tools.map((x: { name: string }) => x.name)
  for (const name of ['render_chart', 'publish_report', 'list_routines', 'edit_routine']) assert.ok(names.includes(name), name)

  const chart = await t.send('madison', call('render_chart', { title: 'x' }, { threadId: 'th' }))
  assert.equal(chart.status, 200)
  assert.equal(chart.json.result.isError, true, 'the tool checked the input and answered')
  assert.match(chart.json.result.content[0].text, /Invalid arguments for tool render_chart/)

  // A routine write: the card first, then the write carries the card's id, which the web app matches with the Allow.
  const edit = await t.send(
    'madison',
    call('edit_routine', { routineId: 'b'.repeat(24), enabled: false }, { threadId: 'th', 'claudecode/toolUseId': 'forged' }),
  )
  assert.equal(edit.status, 200)
  assert.equal(edit.json.result.content[0].text, '{"ok":true}')
  assert.equal(t.asked.length, 1)
  assert.equal(t.asked[0]!.toolName, 'mcp__madison__edit_routine')
  assert.equal(t.posted.length, 1)
  assert.equal(t.posted[0]!.toolUseId, t.asked[0]!.toolUseId, 'the id of the card, never one the agent sent')
  assert.equal(t.posted[0]!.sessionId, SESSION)

  // A job gets none of the chat tools; an input the app would refuse gets no card.
  const jobReport = await t.send('madison', call('publish_report', { title: 'x' }, { threadId: 'job' }))
  assert.equal(jobReport.json.result.isError, true)
  const bad = await t.send('madison', call('edit_routine', { routineId: 'b'.repeat(24), extra: 1 }, { threadId: 'th' }))
  assert.match(bad.json.result.content[0].text, /does not match/)
  assert.equal(t.asked.length, 1)
  assert.equal((await t.send('madison', '', { method: 'GET' })).status, 405)
})

test('proxyForRuntime: another agent does not start without the proxy', () => {
  assert.throws(() => proxyForRuntime({ mcpProxy: null }, 'codex'), /codex agent runs only through the MCP proxy/)
  assert.throws(() => proxyForRuntime({}, 'gemini'), /AGENT_MCP_PROXY=on/)
  const proxy = new McpProxy({}, 'http://127.0.0.1:1')
  assert.equal(proxyForRuntime({ mcpProxy: proxy }, 'codex'), proxy)
})

test("the real MCP SDK client reaches Madison's tools through the proxy with the process key and a thread id", async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js')
  const { serve } = await import('@hono/node-server')
  const { Hono } = await import('hono')
  const app = new Hono()
  let proxy!: McpProxy
  app.all('/mcp-proxy/:server', (c) => proxy.handle(c.req.raw, c.req.param('server')))
  const front = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise((r) => setTimeout(r, 50))
  proxy = new McpProxy({}, `http://127.0.0.1:${(front.address() as AddressInfo).port}`)
  const h = host(async () => ({ allow: true }))
  proxy.setHost(h.h)
  const proc = proxy.processServers({})
  proxy.bindThread(proc.key, 'th', { kind: 'chat', sessionId: SESSION })
  const def = proc.servers.madison as { url: string; headers: Record<string, string> }
  const client = new Client({ name: 'codex-like', version: '1' })
  const transport = new StreamableHTTPClientTransport(new URL(def.url), { requestInit: { headers: def.headers } })
  try {
    await client.connect(transport)
    const tools = await client.listTools()
    assert.ok(tools.tools.some((x) => x.name === 'list_routines'))
    const res = await client.callTool({ name: 'list_routines', arguments: {}, _meta: { threadId: 'th' } })
    assert.equal((res.content as { text: string }[])[0]!.text, '{"ok":true}')
    assert.equal(h.posted.length, 1, 'the read went to the chat app without a card')
    assert.equal(h.asked.length, 0)
    const refused = await client.callTool({ name: 'list_routines', arguments: {} })
    assert.equal(refused.isError, true)
  } finally {
    await client.close().catch(() => {})
    proc.release()
    front.close()
  }
})

test('a held call: an aborted request opens no card; at most MAX_HOLDS wait per thread; the card gets a copy of the input', async () => {
  const up = await upstream()
  try {
    let open: ((v: { allow: true }) => void)[] = []
    // A short hold: without the fixes this test fails fast instead of waiting for the default.
    const t = setup(
      up.base,
      (c) => {
        // A card that changes what it shows changes nothing of what runs.
        ;(c.input.arguments as { body: { content: string } }).body.content = 'changed on the card'
        return new Promise((r) => open.push(r))
      },
      { holdMs: 3000 },
    )
    t.proxy.bindThread(t.proc.key, 'th', { kind: 'chat', sessionId: SESSION })
    const write = call('call_operation', { operation_id: 'createPost', arguments: { body: { content: 'Hi' } } }, { threadId: 'th' })
    const gone = new AbortController()
    gone.abort()
    const early = await t.send('zernio', write, { signal: gone.signal })
    assert.match(early.json.result.content[0].text, /ended before staff answered/)
    assert.equal(t.asked.length, 0, 'no card for a request that already ended')

    const first = t.send('zernio', write)
    const second = t.send('zernio', write)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(t.asked.length, MAX_HOLDS)
    const third = await t.send('zernio', write)
    assert.match(third.json.result.content[0].text, /already wait for staff/)
    assert.equal(t.asked.length, MAX_HOLDS)
    for (const allow of open) allow({ allow: true })
    open = []
    assert.equal((await first).status, 200)
    assert.equal((await second).status, 200)
    assert.equal(up.seen.length, 2)
    for (const seen of up.seen) assert.equal(JSON.parse(seen.body).params.arguments.arguments.body.content, 'Hi')
  } finally {
    await up.close()
  }
})

test("Madison's tools: a job gets no routine write, a chat that is not open gets nothing, a Deny stops a routine write", async () => {
  const t = setup('https://example.test', async () => ({ allow: false, message: 'No.' }))
  t.proxy.bindThread(t.proc.key, 'th', { kind: 'chat', sessionId: SESSION })
  t.proxy.bindThread(t.proc.key, 'job', { kind: 'job', jobId: 'j' })
  t.proxy.bindThread(t.proc.key, 'gone', { kind: 'chat', sessionId: 'b'.repeat(24) })
  const edit = (thread: string) => call('edit_routine', { routineId: 'b'.repeat(24), enabled: false }, { threadId: thread })
  const job = await t.send('madison', edit('job'))
  assert.match(job.json.result.content[0].text, /for chats only/)
  const gone = await t.send('madison', edit('gone'))
  assert.match(gone.json.result.content[0].text, /not open/)
  assert.match((await t.send('madison', call('render_chart', {}, { threadId: 'gone' }))).json.result.content[0].text, /not open/)
  assert.match((await t.send('zernio', call('posts_list', {}, { threadId: 'gone' }))).json.result.content[0].text, /not open/)
  const denied = await t.send('madison', edit('th'))
  assert.equal(denied.json.result.content[0].text, 'No.')
  assert.equal(t.asked.length, 1)
  assert.equal(t.posted.length, 0, 'nothing reached the chat app')
})

test('the file tools through the proxy: a chat writes in its own workspace, a job only reads, a host that throws refuses', async (t) => {
  const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const root = mkdtempSync(join(tmpdir(), 'proxy-files-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const name of ['chat', 'job']) {
    mkdirSync(join(root, name, 'knowledge'), { recursive: true })
    writeFileSync(join(root, name, 'knowledge', 'INDEX.md'), `# ${name}\n`)
  }
  const p = setup('https://example.test', () => {
    throw new Error('the card store is down')
  })
  p.folders.set(SESSION, { dir: join(root, 'chat'), files: localBrainFiles(), writable: true })
  p.folders.set('j', { dir: join(root, 'job'), files: localBrainFiles(), writable: false })
  p.proxy.bindThread(p.proc.key, 'th', { kind: 'chat', sessionId: SESSION })
  p.proxy.bindThread(p.proc.key, 'job', { kind: 'job', jobId: 'j' })
  const names = (await p.send('madison', rpc('tools/list', {}))).json.result.tools.map((x: { name: string }) => x.name)
  for (const name of ['load_skill', 'read_file', 'write_knowledge_file']) assert.ok(names.includes(name), name)
  assert.ok(!names.includes('fetch_page'), 'no page fetch: a job fetches no pages, and a chat has web_fetch')

  const wrote = await p.send('madison', call('write_knowledge_file', { path: 'knowledge/new.md', content: 'learned' }, { threadId: 'th' }))
  assert.match(wrote.json.result.content[0].text, /Created knowledge\/new.md/)
  assert.equal(readFileSync(join(root, 'chat', 'knowledge', 'new.md'), 'utf8'), 'learned')
  const read = await p.send('madison', call('read_file', { path: 'knowledge/INDEX.md' }, { threadId: 'job' }))
  assert.equal(read.json.result.content[0].text, '# job\n', "the job's own folder")
  const jobWrite = await p.send('madison', call('write_knowledge_file', { path: 'knowledge/x.md', content: 'x' }, { threadId: 'job' }))
  assert.match(jobWrite.json.result.content[0].text, /read-only/)
  // A job writes nothing: even a folder that could be written is refused in the proxy, and nothing is written.
  mkdirSync(join(root, 'job', 'knowledge', 'products'), { recursive: true })
  p.folders.set('j', { dir: join(root, 'job'), files: localBrainFiles(), writable: true })
  for (const path of ['knowledge/products/ads.md', 'knowledge/INDEX.md']) {
    const refused = await p.send('madison', call('write_knowledge_file', { path, content: 'x' }, { threadId: 'job' }))
    assert.match(refused.json.result.content[0].text, /Jobs are read-only/, path)
  }
  assert.ok(!existsSync(join(root, 'job', 'knowledge', 'products', 'ads.md')))
  assert.equal(readFileSync(join(root, 'job', 'knowledge', 'INDEX.md'), 'utf8'), '# job\n')
  const outside = await p.send('madison', call('write_knowledge_file', { path: '.env', content: 'x' }, { threadId: 'th' }))
  assert.equal(outside.json.result.isError, true)

  // A chat with a person in it stages an edit. A scheduled run writes nothing, on Codex and on Gemini.
  const writeAs = async (path: string) =>
    (await p.send('madison', call('write_knowledge_file', { path, content: 'x' }, { threadId: 'th' }))).json.result.content[0].text
  assert.match(await writeAs('.claude/skills/a/SKILL.md'), /Created/)
  p.say(`Run the weekly check. ${UNATTENDED_MARK} do not ask questions.`)
  for (const path of ['.claude/skills/b/SKILL.md', 'knowledge/week.md', 'CLAUDE.md']) {
    assert.match(await writeAs(path), /changes no file/, path)
    assert.ok(!existsSync(join(root, 'chat', path)), path)
  }

  // A host whose ask throws: the call is refused, nothing is left waiting.
  const edit = await p.send('madison', call('edit_routine', { routineId: 'b'.repeat(24), enabled: false }, { threadId: 'th' }))
  assert.equal(edit.json.result.isError, true)
  assert.equal(p.posted.length, 0)

  // A chat that an app wrote in changes no file either, also when a person writes after it.
  p.say('Go on')
  assert.match(await writeAs('knowledge/person.md'), /Created/)
  p.store.append(SESSION, 'user.message', {
    messageId: 'app',
    text: 'Note it',
    images: [],
    fromApp: 'Laptop',
    userEmail: 'mia@example.com',
  })
  for (const next of [null, 'Go on']) {
    if (next) p.say(next)
    assert.match(await writeAs('knowledge/app.md'), /An app wrote in this chat, so it changes no file/)
    assert.ok(!existsSync(join(root, 'chat', 'knowledge', 'app.md')))
  }
})

test('plan mode: no learning is written and no card opens; reads still pass; a closed chat gets no file tool', async (t) => {
  const { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const root = mkdtempSync(join(tmpdir(), 'proxy-plan-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'knowledge'), { recursive: true })
  writeFileSync(join(root, 'knowledge', 'INDEX.md'), '# plan\n')
  const p = setup('https://example.test')
  p.folders.set(SESSION, { dir: root, files: localBrainFiles(), writable: true })
  p.proxy.bindThread(p.proc.key, 'th', { kind: 'chat', sessionId: SESSION })
  p.proxy.bindThread(p.proc.key, 'gone', { kind: 'chat', sessionId: 'c'.repeat(24) })
  p.store.updateSession(SESSION, { permissionMode: 'plan' })
  const write = await p.send('madison', call('write_knowledge_file', { path: 'knowledge/x.md', content: 'x' }, { threadId: 'th' }))
  assert.match(write.json.result.content[0].text, /plan mode/)
  assert.ok(!existsSync(join(root, 'knowledge', 'x.md')))
  const zernio = await p.send(
    'zernio',
    call('call_operation', { operation_id: 'createPost', arguments: { body: { content: 'Hi' } } }, { threadId: 'th' }),
  )
  assert.match(zernio.json.result.content[0].text, /plan mode/)
  const routine = await p.send('madison', call('edit_routine', { routineId: 'b'.repeat(24), enabled: false }, { threadId: 'th' }))
  assert.match(routine.json.result.content[0].text, /plan mode/)
  assert.equal(p.asked.length, 0)
  assert.equal(
    (await p.send('madison', call('read_file', { path: 'knowledge/INDEX.md' }, { threadId: 'th' }))).json.result.content[0].text,
    '# plan\n',
  )
  assert.match(
    (await p.send('madison', call('read_file', { path: 'knowledge/INDEX.md' }, { threadId: 'gone' }))).json.result.content[0].text,
    /not open/,
  )
})

test("BYPASS_PERMISSIONS=false: a chat call of another agent program waits for its card, as in Claude Code; Madison's reads and jobs do not", async () => {
  const up = await upstream()
  try {
    const servers: Record<string, McpServerConfig> = {
      ...configured(up.base),
      second: { type: 'http', url: `${up.base}/second`, headers: { Authorization: 'Bearer REAL-SECOND' } },
    }
    let decide: (v: { allow: true } | { allow: false; message?: string }) => void = () => {}
    const hh = host(() => new Promise((r) => (decide = r)))
    const proxy = new McpProxy(servers, 'http://127.0.0.1:8787')
    let rules = ['Read', 'Glob', 'mcp__madison__render_chart', 'mcp__local', 'mcp__zernio__*', 'mcp__second__execute_query(x)', 'mcp__sec']
    proxy.askBeforeCalls(() => rules)
    proxy.setHost(hh.h)
    const proc = proxy.processServers(servers)
    proxy.bindThread(proc.key, 'th', { kind: 'chat', sessionId: SESSION })
    proxy.bindThread(proc.key, 'job', { kind: 'job', jobId: 'j1' })
    const send = async (server: string, body: string) => {
      const res = await proxy.handle(
        new Request(`http://x/mcp-proxy/${server}`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${proc.key}`,
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
          },
          body,
        }),
        server,
      )
      const text = await res.text()
      return { status: res.status, json: text ? JSON.parse(text) : null }
    }
    // A call to a second server in a chat: a card first, and nothing reaches that server before the Allow.
    const pending = send('second', call('execute_query', { sql: 'select 1' }, { threadId: 'th' }))
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(hh.asked.length, 1)
    assert.equal(hh.asked[0]!.toolName, 'mcp__second__execute_query')
    assert.equal(up.seen.length, 0)
    decide({ allow: true })
    assert.equal((await pending).status, 200)
    assert.equal(up.seen.length, 1)
    // A rule with arguments or a cut name exempts nothing (above); `mcp__zernio__*` exempts Zernio's calls the rules allow.
    assert.equal((await send('zernio', call('posts_list', {}, { threadId: 'th' }))).status, 200)
    assert.equal(hh.asked.length, 1)
    assert.equal(up.seen.length, 2)
    // The rules are read at each call: one taken out asks from then on.
    rules = rules.filter((r) => r !== 'mcp__zernio__*')
    const read = send('zernio', call('posts_list', {}, { threadId: 'th' }))
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(hh.asked.length, 2)
    decide({ allow: false, message: 'No.' })
    assert.match((await read).json.result.content[0].text, /No\./)
    assert.equal(up.seen.length, 2)
    // Madison's read tools and what Claude Code may call without a card need none; a job's read gate is unchanged.
    await send('madison', call('read_file', { path: 'x.md' }, { threadId: 'th' }))
    await send('madison', call('render_chart', { spec: {} }, { threadId: 'th' }))
    assert.equal(hh.asked.length, 2)
    // Resources and prompts would pass by the card: refused.
    const resource = await send('second', rpc('resources/read', { uri: 'x://y', _meta: { threadId: 'th' } }))
    assert.match(JSON.stringify(resource.json), /asks staff before each call/)
    assert.equal(up.seen.length, 2)
    // A scheduled routine run: nobody answers a card, so the call is refused at once, and the reason is not a write.
    hh.say(`${UNATTENDED_MARK} run the routine`)
    const unattended = await send('second', call('execute_query', { sql: 'select 1' }, { threadId: 'th' }))
    assert.match(unattended.json.result.content[0].text, /asks staff before each tool call, and nobody watches a scheduled routine run/)
    assert.equal(hh.asked.length, 2)
    assert.equal(up.seen.length, 2)
    assert.equal((await send('second', call('execute_query', { sql: 'select 1' }, { threadId: 'job' }))).status, 200)
    assert.equal(hh.asked.length, 2)
    proc.release()
  } finally {
    await up.close()
  }
})

test('BYPASS_PERMISSIONS unset: a chat call that the rules allow runs without a card', async () => {
  const up = await upstream()
  try {
    const t = setup(up.base, async () => ({ allow: false }))
    t.proxy.bindThread(t.proc.key, 'th', { kind: 'chat', sessionId: SESSION })
    assert.equal((await t.send('zernio', call('posts_list', {}, { threadId: 'th' }))).status, 200)
    assert.equal(t.asked.length, 0)
    assert.equal(up.seen.length, 1)
  } finally {
    await up.close()
  }
})

test("workMode default: the session manager has the proxy ask, with Claude Code's allowedTools as the exempt ones; bypass has it ask nothing", async () => {
  const { SessionManager } = await import('../src/agent.ts')
  const seen: (readonly string[])[] = []
  const mcpProxy = { askBeforeCalls: (exempt: () => readonly string[]) => seen.push(exempt()) }
  const cfg = (workMode: string) => ({ workMode, agentCwd: '/nowhere', mcpProxy }) as any
  new SessionManager(new Store(':memory:'), cfg('bypassPermissions'), () => {}, {} as any)
  assert.equal(seen.length, 0)
  new SessionManager(new Store(':memory:'), cfg('default'), () => {}, {} as any)
  assert.equal(seen.length, 1)
  assert.ok(seen[0]!.includes('mcp__madison__render_chart'))
  assert.ok(seen[0]!.includes('mcp__madison__publish_report'))
})

test('processServers: a stdio server is left out with a warning in the log, never in silence', () => {
  const lines: string[] = []
  const proxy = new McpProxy(configured('https://example.test'), 'http://127.0.0.1:8787', { log: (l) => lines.push(l) })
  proxy.setHost(host(async () => ({ allow: true })).h)
  const { servers } = proxy.processServers(configured('https://example.test'))
  assert.ok(!('local' in servers))
  assert.deepEqual(
    lines.filter((l) => l.includes('local is not')),
    [
      'mcp-proxy: local is not available to Codex and Gemini: only HTTP MCP servers go through the proxy, and another kind runs only with Claude Code',
    ],
  )
  lines.length = 0
  proxy.processServers(configured('https://example.test'))
  assert.deepEqual(lines, [], 'said once for the same servers: Gemini starts a process for each chat and job')
  proxy.processServers({ zernio: configured('https://example.test').zernio! })
  assert.deepEqual(lines, [], 'no warning without one')
})
