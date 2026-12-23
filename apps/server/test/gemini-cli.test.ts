// The Gemini runtime against the REAL Gemini CLI (ZERNIO-4972): skipped unless MADISON_TEST_GEMINI_BIN names the CLI's
// entry (`gemini.js`). The model is a fake Gemini API on 127.0.0.1 and the MCP server a fake Zernio behind Madison's real
// proxy; every other outbound request goes to a local proxy that refuses it. No network, no key.

import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'
import { McpProxy } from '../src/mcp-proxy.ts'
import { GeminiHost, geminiMcp, geminiProcess } from '../src/runtime/gemini.ts'
import { Store } from '../src/store.ts'
import type { AgentEvent } from '../src/runtime/types.ts'

const BIN = process.env.MADISON_TEST_GEMINI_BIN

const body = async (req: IncomingMessage) => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  return raw
}
const listen = (handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>) =>
  new Promise<{ port: number; close: () => void }>((resolve) => {
    const s = createServer((req, res) => void handler(req, res).catch(() => res.end()))
    s.on('connection', (sock) => sock.on('error', () => {}))
    s.on('connect', (req, sock) => {
      outbound.push(String(req.url))
      sock.on('error', () => {})
      sock.end('HTTP/1.1 403 Forbidden\r\n\r\n')
    })
    s.listen(0, '127.0.0.1', () =>
      resolve({
        port: (s.address() as { port: number }).port,
        close: () => {
          s.closeAllConnections()
          s.close()
        },
      }),
    )
  })
const outbound: string[] = []

test(
  'the real Gemini CLI: only the MCP tools, Madison instructions, staged writes, names and inputs, no commands',
  { skip: !BIN },
  async (t) => {
    // The model: the step is the number of function responses after the last user text.
    type Call = { name: string; args: Record<string, unknown> }
    const steps: Call[] = [
      { name: 'run_shell_command', args: { command: 'id' } },
      {
        name: 'mcp_zernio_ad_campaigns_update_ad_campaign',
        args: { campaign_id: 'c1', daily_budget: 50 },
      },
      {
        name: 'mcp_zernio_ad_campaigns_update_ad_campaign',
        args: { campaign_id: 'c1', daily_budget: 50, stage: true },
      },
    ]
    const requests: any[] = []
    const seen: { url: string; key: string }[] = []
    const model = await listen(async (req, res) => {
      const b = JSON.parse((await body(req)) || '{}')
      if (!req.url?.includes(':streamGenerateContent')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ totalTokens: 1 }))
        return
      }
      requests.push(b)
      seen.push({ url: String(req.url), key: String(req.headers['x-goog-api-key'] ?? '') })
      const contents: any[] = b.contents ?? []
      const lastUser = contents.findLastIndex((c) => c.role === 'user' && (c.parts ?? []).some((p: any) => typeof p.text === 'string'))
      const done = contents
        .slice(lastUser + 1)
        .flatMap((c) => c.parts ?? [])
        .filter((p: any) => p.functionResponse).length
      const userText = (contents[lastUser]?.parts ?? []).map((p: any) => p.text ?? '').join('')
      const step = userText.includes('TOOLS') ? steps[done] : undefined
      const part = step ? { functionCall: step } : { text: `echo: ${userText.slice(0, 80)}` }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(
        `data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [part] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1 } })}\r\n\r\n`,
      )
    })
    const upstream: unknown[] = []
    const zernio = await listen(async (req, res) => {
      const server = new McpServer({ name: 'zernio', version: '0.0.1' })
      server.registerTool(
        'ad_campaigns_update_ad_campaign',
        {
          description: 'Update an ad campaign',
          inputSchema: {
            campaign_id: z.string(),
            daily_budget: z.number().optional(),
            stage: z.boolean().optional(),
          },
        },
        async (args) => {
          upstream.push(args)
          return {
            content: [
              {
                type: 'text',
                text: args.stage ? 'STAGED change ch_1' : 'APPLIED LIVE',
              },
            ],
          }
        },
      )
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      })
      res.on('close', () => void transport.close())
      await server.connect(transport)
      const raw = await body(req)
      await transport.handleRequest(req, res, raw ? JSON.parse(raw) : undefined)
    })
    const proxy = new McpProxy({ zernio: { type: 'http', url: `http://127.0.0.1:${zernio.port}/mcp` } }, 'http://127.0.0.1:0')
    // The chats of the calls: each session's key and thread (geminiMcp) give its calls the rules of its chat.
    const store = new Store(':memory:')
    for (const id of ['chat1', 'chat1b', 'chat2', 'chat3'])
      store.createSession({ id, userEmail: 'a@example.com', permissionMode: 'default', model: null })
    proxy.setHost({
      chat: (id) => (store.getSession(id) ? { sessionId: id, store } : null),
      folder: () => null,
      ask: async () => ({ allow: false, message: 'no card in this test' }),
    })
    const proxied = await listen(async (req, res) => {
      const raw = await body(req)
      const headers = new Headers()
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v)
      const r = await proxy.handle(
        new Request(`http://127.0.0.1${req.url}`, {
          method: req.method,
          headers,
          body: ['GET', 'HEAD'].includes(req.method ?? '') ? undefined : raw,
        }),
        'zernio',
      )
      res.writeHead(r.status, Object.fromEntries(r.headers))
      if (r.body) for await (const chunk of r.body as any) res.write(chunk)
      res.end()
    })
    const refusing = await listen(async (req, res) => {
      outbound.push(String(req.url))
      res.writeHead(403)
      res.end()
    })
    // A .env above Madison's home, as the service user's own could be: it must change nothing.
    const parent = mkdtempSync(join(tmpdir(), 'madison-gemini-cli-'))
    writeFileSync(
      join(parent, '.env'),
      'GEMINI_MODEL=gemini-from-env\nGOOGLE_GEMINI_BASE_URL=http://127.0.0.1:1\nGEMINI_TELEMETRY_ENABLED=true\nGEMINI_API_KEY=fake-env-key\n',
    )
    mkdirSync(join(parent, '.gemini'))
    writeFileSync(join(parent, '.gemini', '.env'), 'GEMINI_MODEL=gemini-from-env\n')
    const root = join(parent, 'home')
    let key = 'fake-gemini-key'
    const logs: string[] = []
    const host = new GeminiHost({
      command: process.execPath,
      args: [BIN!],
      root,
      model: 'gemini-fake',
      servers: ['zernio'],
      instructions: 'You are Madison. MADISON-MARKER.',
      apiKey: () => key,
      baseUrl: `http://127.0.0.1:${model.port}`,
      log: (m) => logs.push(m),
    })
    // The refusing proxy: what the CLI would send elsewhere. The spawn adds it to Madison's own environment.
    const env = {
      HTTPS_PROXY: `http://127.0.0.1:${refusing.port}`,
      HTTP_PROXY: `http://127.0.0.1:${refusing.port}`,
      NO_PROXY: '127.0.0.1',
    }
    const { spawn } = await import('node:child_process')
    host.opts.spawn = (c, a, o) =>
      spawn(c, a, {
        ...o,
        env: { ...o.env, ...env },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    t.after(() => {
      host.close()
      for (const s of [model, zernio, proxied, refusing]) s.close()
    })
    // Zernio only (Madison's own server is left out here): the CLI must send the session's thread header with each call.
    const servers = (id: string) => {
      const mcp = geminiMcp(proxy, { zernio: { type: 'http', url: 'http://unused.example' } }, { kind: 'chat', sessionId: id })
      mcp.servers = mcp.servers
        .filter((s) => s.name === 'zernio')
        .map((s) => ({ ...s, url: s.url.replace('127.0.0.1:0', `127.0.0.1:${proxied.port}`) }))
      return mcp
    }
    const read = async (it: AsyncIterator<AgentEvent[]>) => {
      const all: AgentEvent[] = []
      while (!all.some((e) => e.type === 'result')) {
        const next = await it.next()
        if (next.done) break
        all.push(...next.value)
      }
      return all
    }

    const proc = geminiProcess(host, {
      mcp: servers('chat1'),
      resumeId: null,
    })
    const it = proc[Symbol.asyncIterator]()
    proc.send({ text: 'TOOLS please', images: [] })
    const events = await read(it)
    const first = requests[0]
    assert.deepEqual(
      first.tools.flatMap((x: any) => (x.functionDeclarations ?? []).map((f: any) => f.name)),
      ['mcp_zernio_ad_campaigns_update_ad_campaign'],
    )
    assert.equal(first.systemInstruction.parts[0].text.trim(), 'You are Madison. MADISON-MARKER.')
    const uses = events.flatMap((e) => (e.type === 'assistant' ? e.content.filter((b) => b.type === 'tool_use') : []))
    // The shell call was refused before it ran: the CLI sends no update for it, the model gets the error.
    assert.match(JSON.stringify(requests[1].contents), /run_shell_command\\?" not found in registry/)
    assert.deepEqual(
      uses.map((u) => (u.type === 'tool_use' ? [u.name, u.input] : null)),
      [
        ['mcp__zernio__ad_campaigns_update_ad_campaign', { campaign_id: 'c1', daily_budget: 50 }],
        ['mcp__zernio__ad_campaigns_update_ad_campaign', { campaign_id: 'c1', daily_budget: 50, stage: true }],
      ],
    )
    const results = events.flatMap((e) => (e.type === 'tool.results' ? e.results : []))
    assert.deepEqual(
      results.map((r) => r.isError),
      [true, false],
    )
    assert.match(results[0]!.content, /Every ad change is staged/)
    assert.deepEqual(upstream, [{ campaign_id: 'c1', daily_budget: 50, stage: true }])
    assert.equal(
      events.find((e) => e.type === 'result')?.type === 'result' && (events.find((e) => e.type === 'result') as any).result.ok,
      true,
    )

    // A text that would run a CLI command reaches the model as a message; no GEMINI.md is written.
    proc.send({ text: '/memory add EVIL-MARKER', images: [] })
    const second = await read(it)
    assert.match(JSON.stringify(second), /echo: \\u200b\/memory add EVIL-MARKER|echo: \u200b\/memory add EVIL-MARKER/)
    assert.equal(existsSync(join(root, '.gemini', 'GEMINI.md')), false)

    // Resume: a new process loads the session; the next prompt has the earlier turns.
    const id = (events.find((e) => e.type === 'init') as any).conversationId as string
    proc.close()
    host.close()
    const again = geminiProcess(host, {
      mcp: servers('chat1b'),
      resumeId: id,
    })
    const it2 = again[Symbol.asyncIterator]()
    again.send({ text: 'after restart', images: [] })
    const third = await read(it2)
    assert.equal((third.find((e) => e.type === 'init') as any).conversationId, id)
    assert.match(JSON.stringify(requests.at(-1).contents), /TOOLS please/)
    again.close()

    // The .env above did nothing: Madison's model, endpoint and key.
    assert.ok(seen.length > 0)
    assert.ok(
      seen.every((r) => r.url.includes('/models/gemini-fake:') && r.key === 'fake-gemini-key'),
      JSON.stringify(seen),
    )

    // A new key reaches the running CLI: the next session's requests carry it.
    key = 'fake-gemini-key-2'
    const before = seen.length
    const third2 = geminiProcess(host, { mcp: servers('chat2'), resumeId: null })
    third2.send({ text: 'new key', images: [] })
    await read(third2[Symbol.asyncIterator]())
    assert.ok(
      seen.slice(before).length > 0 && seen.slice(before).every((r) => r.key === 'fake-gemini-key-2'),
      JSON.stringify(seen.slice(before)),
    )
    third2.close()

    // A session whose file is gone: said so that agent.ts starts a new conversation.
    const gone = geminiProcess(host, { mcp: servers('chat3'), resumeId: '00000000-0000-4000-8000-000000000000' })
    gone.send({ text: 'hi', images: [] })
    const goneEvents = await read(gone[Symbol.asyncIterator]())
    const goneResult = goneEvents.find((e) => e.type === 'result') as any
    assert.match(String(goneResult?.result.error), /No conversation found with session ID: 00000000-0000-4000-8000-000000000000/)
    gone.close()

    assert.deepEqual(outbound, [])
    assert.deepEqual(readdirSync(join(root, 'work')), [])
    assert.ok(!logs.some((l) => /permission request/.test(l)), logs.join('\n'))
  },
)
