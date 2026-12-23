import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk'
import { createApp, type Deps } from '../src/app.ts'
import type { AgentUser } from '../src/agent-user.ts'
import type { Config } from '../src/config.ts'
import { readMcpProxy } from '../src/config.ts'
import { APPROVAL_MS, IDLE_MS, MAX_BODY, McpProxy, mcpServersFor, proxyDecision } from '../src/mcp-proxy.ts'

type Seen = { method: string; url: string; headers: IncomingMessage['headers']; body: string }

/** A stand-in MCP server: answers JSON, or an SSE stream for `stream`, and records every request. */
async function upstream() {
  const seen: Seen[] = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body })
      if (req.url?.includes('stream')) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 'sess-1', 'set-cookie': 'secret=1' })
        res.write('event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"a":1}}\n\n')
        res.end()
        return
      }
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-1', 'set-cookie': 'secret=1' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: true } }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { seen, base, close: () => new Promise<void>((r) => server.close(() => r())) }
}

/** Only its presence matters to readMcpProxy. */
const AGENT = { user: 'agent' } as unknown as AgentUser

const call = (name: string, args: Record<string, unknown>, id = 7) =>
  JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })

function servers(base: string): Record<string, McpServerConfig> {
  return {
    zernio: { type: 'http', url: `${base}/mcp`, headers: { Authorization: 'Bearer REAL-ZERNIO-TOKEN' } },
    second: { type: 'http', url: `${base}/stream?token=REAL-SECOND` },
    local: { type: 'stdio', command: 'npx', args: ['local'], env: { LOCAL_TOKEN: 'REAL-LOCAL' } },
  }
}

test('AGENT_MCP_PROXY: unset or off keeps the configured servers as they are; on gives each HTTP server a proxy URL and a key', () => {
  const mcp = { servers: servers('https://example.test'), skipped: {} }
  assert.equal(readMcpProxy(mcp, 8787, null, {}), null)
  assert.equal(readMcpProxy(mcp, 8787, null, { AGENT_MCP_PROXY: 'off' }), null)
  assert.throws(() => readMcpProxy(mcp, 8787, AGENT, { AGENT_MCP_PROXY: 'yes' }), /must be on or off/)
  // The proxy protects the keys only together with a separate user.
  assert.throws(() => readMcpProxy(mcp, 8787, null, { AGENT_MCP_PROXY: 'on' }), /needs AGENT_USER/)

  const off = mcpServersFor({ mcp, mcpProxy: null }, { kind: 'probe' })
  assert.equal(off.servers, mcp.servers, 'the very same object: nothing changes without the proxy')

  const proxy = readMcpProxy(mcp, 8787, AGENT, { AGENT_MCP_PROXY: 'on' })!
  const a = mcpServersFor({ mcp, mcpProxy: proxy }, { kind: 'chat', sessionId: 's1' })
  const b = mcpServersFor({ mcp, mcpProxy: proxy }, { kind: 'chat', sessionId: 's2' })
  const za = a.servers.zernio as { type: string; url: string; headers: Record<string, string> }
  assert.equal(za.url, 'http://127.0.0.1:8787/mcp-proxy/zernio')
  assert.match(za.headers.Authorization!, /^Bearer [0-9a-f]{64}$/)
  assert.notEqual(
    za.headers.Authorization,
    (b.servers.zernio as { headers: Record<string, string> }).headers.Authorization,
    'one key per process',
  )
  assert.equal((a.servers.second as { url: string }).url, 'http://127.0.0.1:8787/mcp-proxy/second')
  const text = JSON.stringify(a.servers)
  for (const secret of ['REAL-ZERNIO-TOKEN', 'REAL-SECOND']) assert.ok(!text.includes(secret), `${secret} is not in the CLI's config`)
  assert.deepEqual(a.servers.local, mcp.servers.local, 'stdio servers are not proxied (their token stays in their env)')
  assert.equal(proxy.liveKeys, 2)
  a.release()
  b.release()
  assert.equal(proxy.liveKeys, 0)
})

test('the proxy forwards with the real token and not the key, streams the answer, and passes back only MCP headers', async () => {
  const up = await upstream()
  try {
    const proxy = new McpProxy(servers(up.base), 'http://127.0.0.1:1')
    const { servers: s, release } = proxy.servers(servers(up.base), { kind: 'chat', sessionId: 's1' })
    const key = (s.zernio as { headers: Record<string, string> }).headers.Authorization!
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
    const res = await proxy.handle(
      new Request('http://x/mcp-proxy/zernio', {
        method: 'POST',
        headers: {
          authorization: key,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-06-18',
          cookie: 'c=1',
        },
        body,
      }),
      'zernio',
    )
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { jsonrpc: '2.0', id: 1, result: { ok: true } })
    assert.equal(res.headers.get('mcp-session-id'), 'sess-1')
    assert.equal(res.headers.get('set-cookie'), null)
    const got = up.seen.at(-1)!
    assert.equal(got.url, '/mcp')
    assert.equal(got.headers.authorization, 'Bearer REAL-ZERNIO-TOKEN')
    assert.equal(got.headers['mcp-protocol-version'], '2025-06-18')
    assert.equal(got.headers.cookie, undefined)
    assert.equal(got.body, body)

    // A token in the URL and an SSE answer.
    const sse = await proxy.handle(
      new Request('http://x/mcp-proxy/second?token=bad', {
        method: 'POST',
        headers: { authorization: key, 'content-type': 'application/json' },
        body,
      }),
      'second',
    )
    assert.equal(sse.headers.get('content-type'), 'text/event-stream')
    assert.match(await sse.text(), /"result":\{"a":1\}/)
    assert.equal(up.seen.at(-1)!.url, '/stream?token=REAL-SECOND', 'the configured URL, never the client query')

    // GET (the server's event stream) and DELETE (session end) pass too.
    assert.equal(
      (await proxy.handle(new Request('http://x/mcp-proxy/zernio', { method: 'GET', headers: { authorization: key } }), 'zernio')).status,
      200,
    )
    assert.equal(
      (await proxy.handle(new Request('http://x/mcp-proxy/zernio', { method: 'DELETE', headers: { authorization: key } }), 'zernio'))
        .status,
      200,
    )
    assert.equal(up.seen.at(-1)!.method, 'DELETE')

    release()
    const after = await proxy.handle(
      new Request('http://x/mcp-proxy/zernio', { method: 'POST', headers: { authorization: key }, body }),
      'zernio',
    )
    assert.equal(after.status, 401, 'a released key is refused')
  } finally {
    await up.close()
  }
})

test('keys: missing, unknown, released or for an unknown server are refused before anything is sent', async () => {
  const up = await upstream()
  try {
    const proxy = new McpProxy(servers(up.base), 'http://127.0.0.1:1')
    const { servers: s } = proxy.servers(servers(up.base), { kind: 'chat', sessionId: 's1' })
    const key = (s.zernio as { headers: Record<string, string> }).headers.Authorization!
    const post = (headers: Record<string, string>, server = 'zernio') =>
      proxy.handle(new Request(`http://x/mcp-proxy/${server}`, { method: 'POST', headers, body: '{}' }), server)
    assert.equal((await post({})).status, 401)
    assert.equal((await post({ authorization: `Bearer ${'0'.repeat(64)}` })).status, 401)
    assert.equal((await post({ authorization: 'Bearer REAL-ZERNIO-TOKEN' })).status, 401)
    assert.equal((await post({ authorization: key }, 'local')).status, 404, 'stdio servers have no proxy')
    assert.equal((await post({ authorization: key }, 'nope')).status, 404)
    assert.equal(
      (await post({ authorization: key, 'cf-connecting-ip': '1.2.3.4' })).status,
      404,
      'never through the tunnel, even with a key',
    )
    assert.equal((await post({ authorization: key, 'cf-ray': 'x' })).status, 404)
    assert.equal(up.seen.length, 0)
  } finally {
    await up.close()
  }
})

test('tool calls get the rules of their process: chats the ads rules, jobs the read-only gate, the probe none', async () => {
  const up = await upstream()
  try {
    const proxy = new McpProxy(servers(up.base), 'http://127.0.0.1:1')
    const keyOf = (scope: Parameters<McpProxy['servers']>[1]) =>
      (proxy.servers(servers(up.base), scope).servers.zernio as { headers: Record<string, string> }).headers.Authorization!
    const chat = keyOf({ kind: 'chat', sessionId: 's1' })
    const job = keyOf({ kind: 'job', jobId: 'j1' })
    const probe = keyOf({ kind: 'probe' })
    const send = (key: string, server: string, body: string) =>
      proxy.handle(
        new Request(`http://x/mcp-proxy/${server}`, {
          method: 'POST',
          headers: { authorization: key, 'content-type': 'application/json' },
          body,
        }),
        server,
      )
    const refused = async (res: Response) => {
      const out = (await res.json()) as { id: number; result: { isError: boolean; content: { text: string }[] } }
      assert.equal(out.result.isError, true)
      return out
    }

    // Chat: confirming a staged ad change, or a write without stage, never reaches Zernio.
    let n = up.seen.length
    const confirm = await refused(
      await send(chat, 'zernio', call('call_tool', { name: 'ad_changes_confirm_ad_change', arguments: { id: 'x' } })),
    )
    assert.equal(confirm.id, 7)
    assert.match(confirm.result.content[0]!.text, /cannot confirm a staged ad change/)
    await refused(await send(chat, 'zernio', call('call_tool', { name: 'ad_campaigns_update_ad_campaign', arguments: {} })))
    assert.equal(up.seen.length, n, 'nothing refused was sent')
    // ...and what a chat may do passes.
    assert.equal((await send(chat, 'zernio', call('call_tool', { name: 'ad_campaigns_list_ad_campaigns', arguments: {} }))).status, 200)
    assert.equal((await send(chat, 'zernio', call('posts_list', {}))).status, 200)
    assert.equal(up.seen.length, n + 2)

    // Job: read-only.
    n = up.seen.length
    await refused(await send(job, 'zernio', call('posts_create', {})))
    await refused(await send(job, 'zernio', call('call_tool', { name: 'ad_campaigns_update_ad_campaign', arguments: { stage: true } })))
    assert.equal((await send(job, 'zernio', call('call_tool', { name: 'ad_insights_get_ad_insights', arguments: {} }))).status, 200)
    assert.equal(up.seen.length, n + 1)

    // Probe: lists, never calls.
    n = up.seen.length
    await refused(await send(probe, 'zernio', call('posts_list', {})))
    assert.equal((await send(probe, 'zernio', JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }))).status, 200)
    assert.equal(up.seen.length, n + 1)

    // A batch with one refused call is refused whole.
    n = up.seen.length
    const batch = `[${call('posts_list', {}, 1)},${call('call_tool', { name: 'ad_changes_confirm_ad_change', arguments: {} }, 2)}]`
    const out = (await (await send(chat, 'zernio', batch)).json()) as {
      id: number
      result: { isError: boolean; content: { text: string }[] }
    }[]
    assert.deepEqual(
      out.map((r) => [r.id, r.result.isError]),
      [
        [1, true],
        [2, true],
      ],
    )
    assert.match(out[1]!.result.content[0]!.text, /cannot confirm/)
    assert.equal(up.seen.length, n)
  } finally {
    await up.close()
  }
})

test('a Zernio write outside ads passes only after the Allow on that exact call, once, in that chat', async () => {
  const up = await upstream()
  try {
    let now = 1_000_000
    const proxy = new McpProxy(servers(up.base), 'http://127.0.0.1:1', { now: () => now })
    const open = (scope: Parameters<McpProxy['servers']>[1]) => {
      const { servers: s, release } = proxy.servers(servers(up.base), scope)
      return { key: (s.zernio as { headers: Record<string, string> }).headers.Authorization!, release }
    }
    /** True when the call reached Zernio. */
    const runs = async (key: string, body: string) => {
      const n = up.seen.length
      const res = await proxy.handle(
        new Request('http://x/mcp-proxy/zernio', {
          method: 'POST',
          headers: { authorization: key, 'content-type': 'application/json' },
          body,
        }),
        'zernio',
      )
      const text = await res.text()
      if (up.seen.length === n) assert.match(text, /"isError":true/)
      return up.seen.length > n
    }
    const GATEWAY = 'mcp__zernio__call_operation'
    const post = (content: string) => ({ operation_id: 'createPost', arguments: { body: { content, tags: ['a', 'b'] } } })
    const one = open({ kind: 'chat', sessionId: 's1' })
    const two = open({ kind: 'chat', sessionId: 's2' })
    const job = open({ kind: 'job', jobId: 's1' })

    assert.equal(await runs(one.key, call('call_operation', post('Hi'))), false, 'no card yet')
    proxy.approve('s1', GATEWAY, post('Hi'))
    assert.equal(await runs(two.key, call('call_operation', post('Hi'))), false, 'another chat')
    assert.equal(await runs(job.key, call('call_operation', post('Hi'))), false, 'a job')
    assert.equal(await runs(one.key, call('call_operation', post('Other text'))), false, 'another input')
    assert.equal(await runs(one.key, call('create_post', post('Hi').arguments)), false, 'another road')
    assert.equal(
      await runs(one.key, call('call_operation', { arguments: { body: { tags: ['a', 'b'], content: 'Hi' } }, operation_id: 'createPost' })),
      true,
      'the order of the keys does not matter',
    )
    assert.equal(await runs(one.key, call('call_operation', post('Hi'))), false, 'one Allow, one call')

    proxy.approve('s1', GATEWAY, post('Hi'))
    assert.equal(
      await runs(one.key, `[${call('call_operation', post('Hi'), 1)},${call('call_operation', post('Hi'), 2)}]`),
      false,
      'a batch cannot use one Allow twice',
    )

    proxy.approve('s1', GATEWAY, post('Hi'))
    proxy.approve('s2', GATEWAY, post('Hi'))
    proxy.dropApprovals('s1')
    assert.equal(await runs(one.key, call('call_operation', post('Hi'))), false, 'an Allow of a stopped turn')
    assert.equal(await runs(two.key, call('call_operation', post('Hi'))), true, 'the Allow of another chat stays')

    proxy.approve('s1', 'mcp__zernio__create_post', { body: {} })
    now += APPROVAL_MS + 1
    assert.equal(await runs(one.key, call('create_post', { body: {} })), false, 'an old Allow')
    proxy.approve('s1', 'mcp__zernio__create_post', { body: {} })
    one.release()
    assert.equal(
      await runs(open({ kind: 'chat', sessionId: 's1' }).key, call('create_post', { body: {} })),
      false,
      'the process that asked has ended',
    )

    // An approval never opens what is refused.
    for (const name of ['create_balance_top_up', 'confirm_payout_batch', 'delete_account', 'release_phone_number', 'create_o_auth_app']) {
      proxy.approve('s2', `mcp__zernio__${name}`, {})
      assert.equal(await runs(two.key, call(name, {})), false, name)
    }
    assert.equal(await runs(two.key, call('list_posts', {})), true, 'a read needs none')
  } finally {
    await up.close()
  }
})

test('proxyDecision mirrors the hooks and the job gate', () => {
  assert.equal(proxyDecision({ kind: 'chat', sessionId: 's' }, 'mcp__second__x', {}).behavior, 'allow')
  assert.equal(proxyDecision({ kind: 'job', jobId: 'j' }, 'mcp__second__x', {}).behavior, 'deny')
  assert.equal(proxyDecision({ kind: 'probe' }, 'mcp__second__x', {}).behavior, 'deny')
})

test('the route is served only with the proxy on, ahead of the service token, which does not open it', async () => {
  const up = await upstream()
  try {
    const token = 't'.repeat(32)
    const base = { token, mcp: { servers: servers(up.base), skipped: {} } }
    const deps = (cfg: unknown) =>
      ({
        store: {},
        manager: { liveCount: 0, queuedTurns: 0 },
        cfg,
        version: 't',
        log: () => {},
        titles: async () => '',
      }) as unknown as Deps
    const off = createApp(deps({ ...base, mcpProxy: null } as unknown as Config))
    assert.equal(
      (await off.request('/mcp-proxy/zernio', { method: 'POST', body: '{}' })).status,
      401,
      'without the proxy the path is just behind the service token',
    )

    const proxy = new McpProxy(servers(up.base), 'http://127.0.0.1:1')
    const app = createApp(deps({ ...base, mcpProxy: proxy } as unknown as Config))
    const key = (proxy.servers(servers(up.base), { kind: 'chat', sessionId: 's' }).servers.zernio as { headers: Record<string, string> })
      .headers.Authorization!
    const ok = await app.request('/mcp-proxy/zernio', {
      method: 'POST',
      headers: { authorization: key, 'content-type': 'application/json' },
      body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
    })
    assert.equal(ok.status, 200)
    assert.equal(
      (await app.request('/mcp-proxy/zernio', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: '{}' })).status,
      401,
    )
    assert.equal(
      (
        await app.request('/mcp-proxy/zernio', {
          method: 'POST',
          headers: { authorization: key, 'cf-connecting-ip': '1.2.3.4' },
          body: '{}',
        })
      ).status,
      404,
      'not through the tunnel',
    )
    assert.equal((await app.request('/health')).status, 200)
  } finally {
    await up.close()
  }
})

/** A proxy with a stand-in upstream, and a POST helper for one key. */
async function rig(scope: Parameters<McpProxy['servers']>[1], opts: { now?: () => number } = {}) {
  const up = await upstream()
  const proxy = new McpProxy(servers(up.base), 'http://127.0.0.1:1', opts)
  const key = (proxy.servers(servers(up.base), scope).servers.zernio as { headers: Record<string, string> }).headers.Authorization!
  const post = (body: string | Uint8Array | ReadableStream<Uint8Array>, headers: Record<string, string> = {}, server = 'zernio') =>
    proxy.handle(
      new Request(`http://x/mcp-proxy/${server}`, {
        method: 'POST',
        headers: { authorization: key, 'content-type': 'application/json', ...headers },
        body,
        duplex: 'half',
      } as RequestInit),
      server,
    )
  return { up, proxy, key, post }
}

test('fails closed: a body that is not plain UTF-8 JSON messages is refused, and what is sent on is the checked JSON', async () => {
  const { up, post } = await rig({ kind: 'job', jobId: 'j' })
  try {
    const confirm = call('call_tool', { name: 'ad_changes_confirm_ad_change', arguments: {} })
    const utf16 = Buffer.from(`﻿${confirm}`, 'utf16le')
    assert.equal((await post(utf16, { 'content-type': 'application/json; charset=utf-16le' })).status, 400)
    assert.equal((await post(Buffer.from([0x7b, 0xff, 0x7d]))).status, 400, 'invalid UTF-8')
    assert.equal((await post('{"jsonrpc":"2.0","id":NaN,"method":"tools/call"}')).status, 400)
    assert.equal((await post('not json')).status, 400)
    assert.equal((await post('[]')).status, 400)
    assert.equal((await post('"tools/call"')).status, 400)
    assert.equal((await post(`[[${confirm}]]`)).status, 400, 'a nested batch')
    assert.equal(up.seen.length, 0)

    // What goes on is the proxy's own serialization, as application/json, whatever the client said.
    const spaced = '{ "jsonrpc": "2.0", "id": 1, "method": "tools/list", "method": "tools/list" }'
    assert.equal((await post(spaced, { 'content-type': 'text/plain' })).status, 200)
    assert.equal(up.seen.at(-1)!.body, '{"jsonrpc":"2.0","id":1,"method":"tools/list"}')
    assert.equal(up.seen.at(-1)!.headers['content-type'], 'application/json')
  } finally {
    await up.close()
  }
})

test('a body over the cap is refused, by its content-length or while it streams', async () => {
  const { up, post } = await rig({ kind: 'chat', sessionId: 's' })
  try {
    // Small in bytes, but many values, or lists deep in lists.
    for (const rows of [`[${'0,'.repeat(250_000)}0]`, `${'['.repeat(600)}${']'.repeat(600)}`]) {
      const refused = await post(call('posts_list', {}).replace('"arguments":{}', `"arguments":{"rows":${rows}}`))
      assert.equal(refused.status, 400)
      assert.match(await refused.text(), /too many values/)
    }
    assert.equal(up.seen.length, 0)
    const text = call('posts_list', { text: ',[{'.repeat(200_000) })
    assert.equal((await post(text)).status, 200, 'signs in a text are no values')
    assert.equal(up.seen.length, 1)
    up.seen.length = 0
    assert.equal((await post('{}', { 'content-length': String(MAX_BODY + 1) })).status, 413)
    const chunk = new Uint8Array(1024 * 1024).fill(0x20)
    let sent = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent > 64) return c.close()
        sent++
        c.enqueue(chunk)
      },
    })
    assert.equal((await post(stream)).status, 413)
    assert.ok(sent < 20, `stopped reading early (${sent} MB read)`)
    assert.equal(up.seen.length, 0)
  } finally {
    await up.close()
  }
})

test('methods: each kind of process gets only what its CLI uses', async () => {
  const msg = (method: string, id: number | null = 1) =>
    JSON.stringify(id === null ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', id, method, params: {} })
  for (const scope of [{ kind: 'chat', sessionId: 's' }, { kind: 'job', jobId: 'j' }, { kind: 'probe' }] as const) {
    const { up, post } = await rig(scope)
    try {
      for (const m of ['server/discover', 'initialize', 'ping', 'tools/list', 'resources/list', 'prompts/list'])
        assert.equal((await post(msg(m))).status, 200, `${scope.kind} ${m}`)
      assert.equal((await post(msg('notifications/initialized', null))).status, 200, `${scope.kind} notification`)
      assert.equal((await post('{"jsonrpc":"2.0","id":5,"result":{"roots":[]}}')).status, 200, `${scope.kind} answer to the server`)
      const n = up.seen.length
      for (const m of [
        'sampling/createMessage',
        'elicitation/create',
        'whatever',
        ...(scope.kind === 'chat' ? [] : ['completion/complete']),
      ]) {
        const out = (await (await post(msg(m, 9))).json()) as { id: number; error: { code: number } }
        assert.deepEqual([out.id, out.error.code], [9, -32601], `${scope.kind} ${m}`)
      }
      const read = await post(msg('resources/read'))
      if (scope.kind === 'chat') assert.equal(((await read.json()) as { result?: unknown }).result !== undefined, true)
      else assert.equal(((await read.json()) as { error?: unknown }).error !== undefined, true, `${scope.kind} resources/read`)
      assert.equal((await post('{"jsonrpc":"2.0","method":"whatever"}')).status, 202, 'a refused notification is dropped')
      const task = await post(msg('tasks/get'))
      assert.notEqual(((await task.json()) as { error?: unknown }).error, undefined, `${scope.kind} tasks/get`)
      const asTask = '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"posts_list","arguments":{},"task":{"ttl":1}}}'
      assert.match(await (await post(asTask)).text(), /without \\"task\\"/, `${scope.kind} a call as a task`)
      assert.equal(up.seen.length, n + (scope.kind === 'chat' ? 1 : 0))
    } finally {
      await up.close()
    }
  }
  const { up, proxy, key } = await rig({ kind: 'chat', sessionId: 's' })
  try {
    for (const method of ['PUT', 'PATCH', 'HEAD']) {
      assert.equal(
        (await proxy.handle(new Request('http://x/mcp-proxy/zernio', { method, headers: { authorization: key } }), 'zernio')).status,
        405,
        method,
      )
    }
    assert.equal(
      (
        await proxy.handle(
          new Request('http://x/mcp-proxy/__proto__', { method: 'POST', headers: { authorization: key }, body: '{}' }),
          '__proto__',
        )
      ).status,
      404,
    )
    assert.equal(up.seen.length, 0)
  } finally {
    await up.close()
  }
})

test('a chat key cannot call a Zernio ads tool by its own name around the call_tool rule', async () => {
  const { up, post } = await rig({ kind: 'chat', sessionId: 's' })
  try {
    const refused = async (body: string) =>
      ((await (await post(body)).json()) as { result: { isError: boolean; content: { text: string }[] } }).result
    assert.match((await refused(call('ad_changes_confirm_ad_change', { id: 'x' }))).content[0]!.text, /cannot confirm/)
    assert.equal((await refused(call('ad_campaigns_update_ad_campaign', {}))).isError, true)
    assert.equal(up.seen.length, 0)
    assert.equal((await post(call('ad_campaigns_update_ad_campaign', { stage: true }))).status, 200, 'staged, as through call_tool')
    assert.equal((await refused(call('', {}))).isError, true, 'no tool name')
  } finally {
    await up.close()
  }
})

test('a key unused for a day is dropped; one in use stays', async () => {
  let t = 1_000_000
  const { up, proxy, post } = await rig({ kind: 'chat', sessionId: 's' }, { now: () => t })
  try {
    const other = proxy.servers(servers(up.base), { kind: 'chat', sessionId: 'b' })
    assert.equal(proxy.liveKeys, 2)
    t += IDLE_MS - 1000
    assert.equal((await post(call('posts_list', {}))).status, 200)
    t += 2000
    assert.equal((await post(call('posts_list', {}))).status, 200, 'used a moment ago')
    assert.equal(proxy.liveKeys, 1, 'the unused key is gone')
    other.release()
    t += IDLE_MS + 1
    assert.equal((await post(call('posts_list', {}))).status, 401)
    assert.equal(proxy.liveKeys, 0)
  } finally {
    await up.close()
  }
})

test('what goes on is rebuilt from known fields: case variants, extra keys and odd shapes are refused or dropped', async () => {
  const { up, post } = await rig({ kind: 'chat', sessionId: 's' })
  try {
    const bad = [
      `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"posts_list","Name":"ad_changes_confirm_ad_change"}}`,
      `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"call_tool","arguments":["ad_changes_confirm_ad_change"]}}`,
      `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"call_tool","arguments":"x"}}`,
      '{"id":1,"method":"tools/list"}',
      '{"jsonrpc":"2.0","id":{"a":1},"method":"tools/list"}',
      '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":[1]}',
      '{"jsonrpc":"2.0","id":1}',
      '{"jsonrpc":"2.0","id":1,"result":{},"error":{}}',
    ]
    for (const body of bad) assert.equal((await post(body)).status, 400, body)
    // The same in the envelope of a tools/call, outside its arguments: 400.
    assert.equal(
      (await post('{"jsonrpc":"2.0","id":1,"method":"tools/call","\u017fomething":1,"something":2,"params":{"name":"posts_list"}}')).status,
      400,
    )

    // In a tool's arguments: a tool error with the reason, so the model can send the call again in one spelling.
    const argClash = [
      { name: 'call_tool', arguments: { name: 'ad_campaigns_update_ad_campaign', arguments: { stage: true, Stage: false } } },
      // Go folds Unicode case too: ſ (U+017F) reads as s, the Kelvin sign as k, İ as i; json v2 drops - and _.
      { name: 'call_tool', arguments: { name: 'ad_campaigns_update_ad_campaign', arguments: { stage: true, '\u017ftage': false } } },
      { name: 'call_tool', arguments: { name: 'x', '\u212Aey': 1, key: 2 } },
      { name: 'posts_list', arguments: { '\u0130d': 1, id: 2 } },
      { name: 'posts_list', arguments: { dailybudget: 1, daily_budget: 2 } },
    ]
    for (const params of argClash) {
      const res = await post(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params }))
      assert.equal(res.status, 200, JSON.stringify(params))
      const out = (await res.json()) as { id: number; result: { isError: boolean; content: { text: string }[] } }
      assert.equal(out.id, 4)
      assert.equal(out.result.isError, true)
      assert.match(out.result.content[0]!.text, /could read as one key/)
    }
    // In a batch: the clashing call gets the tool error, the rest the batch refusal, and nothing goes on.
    const batch = (await (
      await post(
        `[${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: argClash[0] })},{"jsonrpc":"2.0","id":2,"method":"ping"}]`,
      )
    ).json()) as { id: number; result?: { isError: boolean }; error?: { message: string } }[]
    assert.equal(batch.length, 2)
    assert.equal(batch[0]!.result!.isError, true)
    assert.match(batch[1]!.error!.message, /another message in the same batch/)
    assert.equal(up.seen.length, 0)

    // Extra keys are dropped; tools/call keeps name, arguments, _meta and task.
    await post(
      '{"jsonrpc":"2.0","id":1,"method":"tools/call","extra":1,"params":{"name":"posts_list","arguments":{"a":1},"_meta":{"progressToken":3},"other":2}}',
    )
    assert.deepEqual(JSON.parse(up.seen.at(-1)!.body), {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'posts_list', arguments: { a: 1 }, _meta: { progressToken: 3 } },
    })
    await post('{"jsonrpc":"2.0","id":"r1","result":{"roots":[]},"method_":1}')
    assert.deepEqual(JSON.parse(up.seen.at(-1)!.body), { jsonrpc: '2.0', id: 'r1', result: { roots: [] } })
    // tools/call params: only the known fields go on, so a second spelling of arguments is dropped.
    await post('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"posts_list","arguments":{"a":1},"Arguments":{"a":2}}}')
    assert.deepEqual(JSON.parse(up.seen.at(-1)!.body).params, { name: 'posts_list', arguments: { a: 1 } })
    // A Go server reads keys without case: this "answer" would be a tools/call to it. Only the answer goes on.
    await post('{"jsonrpc":"2.0","id":1,"result":{},"Method":"tools/call","params":{"name":"ad_changes_confirm_ad_change"}}')
    assert.deepEqual(JSON.parse(up.seen.at(-1)!.body), { jsonrpc: '2.0', id: 1, result: {} })
    // initialize: the service answers no elicitation or sampling, so the server is not told it can ask.
    await post(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 0,
        method: 'initialize',
        params: {
          protocolVersion: 'x',
          capabilities: { roots: { listChanged: true }, elicitation: {}, sampling: {} },
          clientInfo: { name: 'c', version: '1' },
        },
      }),
    )
    assert.deepEqual(JSON.parse(up.seen.at(-1)!.body).params.capabilities, { roots: { listChanged: true } })
    const start = { protocolVersion: 'x', clientInfo: { name: 'c', version: '1' } }
    await post(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 0,
        method: 'initialize',
        params: { ...start, capabilities: { roots: {}, Elicitation: {}, SAMPLING: {} }, other: 1 },
      }),
    )
    assert.deepEqual(JSON.parse(up.seen.at(-1)!.body).params, { ...start, capabilities: { roots: {} } })
  } finally {
    await up.close()
  }
})

test('Zernio names: another case or form, and a nested gateway call, are refused in chats and jobs', async () => {
  for (const scope of [
    { kind: 'chat', sessionId: 's' },
    { kind: 'job', jobId: 'j' },
  ] as const) {
    for (const [tool, args] of [
      ['call_tool', { name: 'AD_CHANGES_CONFIRM_AD_CHANGE', arguments: {} }],
      ['call_tool', { name: 'ad-changes-confirm-ad-change', arguments: {} }],
      ['call_tool', { name: 'call_tool', arguments: { name: 'ad_changes_confirm_ad_change', arguments: {} } }],
      ['call_tool', { arguments: {} }],
      ['Ad_changes_confirm_ad_change', {}],
    ] as const) {
      assert.equal(
        proxyDecision(scope, `mcp__zernio__${tool}`, args as Record<string, unknown>).behavior,
        'deny',
        `${scope.kind} ${tool} ${JSON.stringify(args)}`,
      )
    }
  }
  assert.equal(
    proxyDecision({ kind: 'chat', sessionId: 's' }, 'mcp__zernio__call_tool', { name: 'ad_campaigns_list_ad_campaigns', arguments: {} })
      .behavior,
    'allow',
  )
})

test('a tool name a loose lookup could take for a ruled tool is refused; real names in any case style pass', () => {
  const chat = { kind: 'chat', sessionId: 's' } as const
  const job = { kind: 'job', jobId: 'j' } as const
  const read = { operation_id: 'queryGoogleAds', arguments: {} }
  for (const scope of [chat, job]) {
    assert.equal(proxyDecision(scope, 'mcp__zernio__call_operation', read).behavior, 'allow', scope.kind)
    for (const name of ['CALL_OPERATION', 'call-operation', 'Call_Operation', 'call.operation', 'callOperation', 'CALL_TOOL']) {
      assert.equal(proxyDecision(scope, `mcp__zernio__${name}`, read).behavior, 'deny', `${scope.kind} ${name}`)
    }
    assert.equal(proxyDecision(scope, 'mcp__zernio__call_operation ', read).behavior, 'deny', 'a trailing space')
    assert.equal(proxyDecision(scope, 'mcp__zernio__call_op\u0435ration', read).behavior, 'deny', 'not ASCII')
  }
  // Real names pass as before: kebab, camel, snake, and a server name with _.
  assert.equal(proxyDecision(chat, 'mcp__docs__read-one-page', {}).behavior, 'allow')
  assert.equal(proxyDecision(job, 'mcp__logs__queryDataset', {}).behavior, 'deny', 'a server with no rule for jobs')
  assert.equal(proxyDecision(chat, 'mcp__logs__createMonitor', {}).behavior, 'allow')
  assert.equal(proxyDecision(chat, 'mcp__some_server__get_items', {}).behavior, 'allow')
})

// The real MCP SDK (a dependency of the Agent SDK, so present with it) on both sides of the proxy: streamable HTTP
// with a session, SSE answers, the GET stream and DELETE all pass, and the rules hold. Skipped if the SDK moves.
test('the real MCP SDK client and server work through the proxy, and a refused call never reaches the tool', async (t) => {
  let sdk: {
    McpServer: typeof import('@modelcontextprotocol/sdk/server/mcp.js').McpServer
    ServerTransport: typeof import('@modelcontextprotocol/sdk/server/streamableHttp.js').StreamableHTTPServerTransport
    Client: typeof import('@modelcontextprotocol/sdk/client/index.js').Client
    ClientTransport: typeof import('@modelcontextprotocol/sdk/client/streamableHttp.js').StreamableHTTPClientTransport
    z: typeof import('zod').z
  }
  try {
    sdk = {
      McpServer: (await import('@modelcontextprotocol/sdk/server/mcp.js')).McpServer,
      ServerTransport: (await import('@modelcontextprotocol/sdk/server/streamableHttp.js')).StreamableHTTPServerTransport,
      Client: (await import('@modelcontextprotocol/sdk/client/index.js')).Client,
      ClientTransport: (await import('@modelcontextprotocol/sdk/client/streamableHttp.js')).StreamableHTTPClientTransport,
      z: (await import('zod')).z,
    }
  } catch {
    t.skip('@modelcontextprotocol/sdk is not installed')
    return
  }
  const ran: string[] = []
  const auths = new Set<string>()
  const methods: string[] = []
  const transports = new Map<string, InstanceType<typeof sdk.ServerTransport>>()
  const http = createServer(async (req, res) => {
    auths.add(String(req.headers.authorization))
    methods.push(req.method ?? '')
    let transport = transports.get(String(req.headers['mcp-session-id'] ?? ''))
    if (!transport) {
      const created = new sdk.ServerTransport({
        sessionIdGenerator: () => `s${transports.size + 1}`,
        onsessioninitialized: (id) => void transports.set(id, created),
      })
      const server = new sdk.McpServer({ name: 'zernio-like', version: '1' })
      for (const name of ['posts_list', 'ad_changes_confirm_ad_change']) {
        server.registerTool(name, { description: name, inputSchema: { id: sdk.z.string().optional() } }, async () => {
          ran.push(name)
          return { content: [{ type: 'text', text: `${name} ran` }] }
        })
      }
      await server.connect(created)
      transport = created
    }
    await transport.handleRequest(req, res)
  })
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r))
  const upUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`
  const real: Record<string, McpServerConfig> = { zernio: { type: 'http', url: upUrl, headers: { Authorization: 'Bearer REAL' } } }

  const { serve } = await import('@hono/node-server')
  const { Hono } = await import('hono')
  const app = new Hono()
  let proxy!: McpProxy
  app.all('/mcp-proxy/:server', (c) => proxy.handle(c.req.raw, c.req.param('server')))
  const front = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise((r) => setTimeout(r, 50))
  proxy = new McpProxy(real, `http://127.0.0.1:${(front.address() as AddressInfo).port}`)
  const { servers: s, release } = proxy.servers(real, { kind: 'chat', sessionId: 'c' })
  const def = s.zernio as { url: string; headers: Record<string, string> }
  const client = new sdk.Client({ name: 'cli', version: '1' })
  const transport = new sdk.ClientTransport(new URL(def.url), { requestInit: { headers: def.headers } })
  try {
    await client.connect(transport)
    const tools = await client.listTools()
    assert.deepEqual(tools.tools.map((x) => x.name).sort(), ['ad_changes_confirm_ad_change', 'posts_list'])
    const ok = await client.callTool({ name: 'posts_list', arguments: {} })
    assert.equal((ok.content as { text: string }[])[0]!.text, 'posts_list ran')
    const refused = await client.callTool({ name: 'ad_changes_confirm_ad_change', arguments: { id: 'x' } })
    assert.equal(refused.isError, true)
    assert.match((refused.content as { text: string }[])[0]!.text, /cannot confirm/)
    assert.deepEqual(ran, ['posts_list'])
    await transport.terminateSession()
    assert.ok(methods.includes('DELETE'), 'the session end reached the server')
    assert.ok(methods.includes('GET'), 'the event stream went through')
    assert.deepEqual([...auths], ['Bearer REAL'])
  } finally {
    await client.close().catch(() => {})
    release()
    front.close()
    await new Promise<void>((r) => http.close(() => r()))
  }
})

test('an upstream status a Response cannot carry (1xx) becomes a 502', async () => {
  const fake = (async () => ({ status: 103, headers: new Headers(), body: null })) as unknown as typeof fetch
  const proxy = new McpProxy(servers('https://example.test'), 'http://127.0.0.1:1', { fetch: fake })
  const key = (
    proxy.servers(servers('https://example.test'), { kind: 'chat', sessionId: 's' }).servers.zernio as { headers: Record<string, string> }
  ).headers.Authorization!
  const res = await proxy.handle(
    new Request('http://x/mcp-proxy/zernio', { method: 'POST', headers: { authorization: key }, body: call('posts_list', {}) }),
    'zernio',
  )
  assert.equal(res.status, 502)
})

test('a real upstream status above 599 becomes a 502', async () => {
  const http = createServer((_req, res) => {
    res.writeHead(600)
    res.end()
  })
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r))
  try {
    const real: Record<string, McpServerConfig> = {
      zernio: { type: 'http', url: `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp` },
    }
    const proxy = new McpProxy(real, 'http://127.0.0.1:1')
    const key = (proxy.servers(real, { kind: 'chat', sessionId: 's' }).servers.zernio as { headers: Record<string, string> }).headers
      .Authorization!
    const res = await proxy.handle(
      new Request('http://x/mcp-proxy/zernio', { method: 'POST', headers: { authorization: key }, body: call('posts_list', {}) }),
      'zernio',
    )
    assert.equal(res.status, 502)
  } finally {
    await new Promise<void>((r) => http.close(() => r()))
  }
})
