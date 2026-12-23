import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backoffMs, CallbackSender } from '../src/callback.ts'
import { childEnv, findConnectorViolation, isClaudeAiTool } from '../src/guard.ts'
import { decodeImage, MAX_IMAGE_BYTES, sniffMediaType } from '../src/images.ts'
import { InputQueue } from '../src/input-queue.ts'
import { loadMcpServers, MCP_SERVERS_FILE } from '../src/mcp.ts'
import { Store } from '../src/store.ts'

const A = 'a'.repeat(24)
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

test('connector guard', () => {
  assert.equal(findConnectorViolation([], ['Read', 'Bash']), null)
  assert.match(findConnectorViolation([{ name: 'claude.ai Gmail' }])!, /Gmail/)
  assert.match(findConnectorViolation([{ name: 'claude_ai_Calendar' }], [], ['claude_ai_Calendar'])!, /Calendar/)
  assert.match(findConnectorViolation([{ name: 'surprise' }])!, /surprise/)
  assert.equal(findConnectorViolation([{ name: 'ads' }], [], ['ads']), null)
  assert.match(findConnectorViolation([], ['Read', 'mcp__claude_ai_Gmail__send_message'])!, /Gmail/)
  assert.equal(isClaudeAiTool('mcp__claude_ai_Calendar__create_event'), true)
  assert.equal(isClaudeAiTool('mcp__ads__report'), false)
})

test('child env drops service secrets, MCP tokens and disables claude.ai connectors', () => {
  const env = childEnv({
    PATH: '/bin',
    MCP_OLD_SERVER_TOKEN: 's',
    MADISON_AGENT_TOKEN: 't',
    MADISON_AGENT_CALLBACK_TOKEN: 'c',
    APP_CALLBACK_URL: 'u',
    MADISON_APP_CALLBACK_URL: 'm',
    MADISON_APP_CALLBACK_TOKEN: 'mt',
    ZERNIO_API_KEY: 'z',
    ZERNIO_STAFF_API_KEY: 'z',
    ZERNIO_RULES_API_KEY: 'z',
    MADISON_SECRET_KEY: 'k',
    MADISON_SECRET_KEY_V1: 'k1',
    MADISON_SECRET_KEY_V12: 'k12',
  })
  for (const name of [
    'ZERNIO_API_KEY',
    'ZERNIO_STAFF_API_KEY',
    'ZERNIO_RULES_API_KEY',
    'MADISON_SECRET_KEY',
    'MADISON_SECRET_KEY_V1',
    'MADISON_SECRET_KEY_V12',
  ])
    assert.equal(env[name], undefined)
  assert.equal(env.PATH, '/bin')
  assert.equal(env.MADISON_APP_CALLBACK_URL, undefined)
  assert.equal(env.MADISON_APP_CALLBACK_TOKEN, undefined)
  assert.equal(env.MADISON_AGENT_TOKEN, undefined)
  assert.equal(env.MADISON_AGENT_CALLBACK_TOKEN, undefined)
  assert.equal(env.APP_CALLBACK_URL, undefined)
  assert.equal(env.MCP_OLD_SERVER_TOKEN, undefined)
  assert.equal(env.ENABLE_CLAUDEAI_MCP_SERVERS, 'false')
})

test('media type sniffing', () => {
  assert.equal(sniffMediaType(PNG), 'image/png')
  assert.equal(sniffMediaType(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg')
  assert.equal(sniffMediaType(Buffer.from('GIF89a..')), 'image/gif')
  assert.equal(sniffMediaType(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp')
  assert.equal(sniffMediaType(Buffer.from('<svg xmlns=')), null)
})

test('decodeImage accepts inline images, rejects non-images, bad base64 and oversize data', () => {
  assert.deepEqual(decodeImage(PNG.toString('base64')), { mediaType: 'image/png', data: PNG.toString('base64'), bytes: PNG.byteLength })
  assert.throws(() => decodeImage(Buffer.from('hello world!').toString('base64')), /not a PNG/)
  assert.throws(() => decodeImage('data:image/png;base64,AAAA'), /not valid base64/)
  assert.throws(() => decodeImage('abc'), /not valid base64/)
  const big = Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES)])
  assert.throws(() => decodeImage(big.toString('base64')), /larger than 4 MB/)
})

test('input queue delivers in order and ends', async () => {
  const q = new InputQueue<number>()
  q.push(1)
  const it = q[Symbol.asyncIterator]()
  assert.deepEqual(await it.next(), { value: 1, done: false })
  const waiting = it.next()
  q.push(2)
  assert.deepEqual(await waiting, { value: 2, done: false })
  q.end()
  assert.equal((await it.next()).done, true)
})

test('backoff doubles and caps at 60 s', () => {
  assert.equal(backoffMs(0), 1000)
  assert.equal(backoffMs(3), 8000)
  assert.equal(backoffMs(6), 60_000)
  assert.equal(backoffMs(50), 60_000)
})

function callbackFixture(responses: (() => Response | Promise<Response>)[], { maxBatchBytes }: { maxBatchBytes?: number } = {}) {
  const store = new Store(':memory:')
  store.createSession({ id: A, userEmail: 'a@example.com', permissionMode: 'default', model: null })
  const calls: { url: string; auth: string | null; seqs: number[]; body: string }[] = []
  const sleeps: number[] = []
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    calls.push({
      url,
      body: String(init.body),
      auth: new Headers(init.headers).get('authorization'),
      seqs: (body.events ?? []).map((e: { seq: number }) => e.seq),
    })
    const next = responses.shift()
    if (!next) throw new Error('unexpected call')
    return next()
  }) as unknown as typeof fetch
  const sender = new CallbackSender(store, {
    baseUrl: 'https://app.test',
    token: 'cb-token',
    fetchImpl,
    sleep: async (ms) => void sleeps.push(ms),
    batchSize: 2,
    maxBatchBytes,
  })
  return { store, sender, calls, sleeps }
}
const ack = (ackSeq: number) => () => Response.json({ ackSeq })

test('callback sends batches in seq order and follows ackSeq', async () => {
  const { store, sender, calls } = callbackFixture([ack(2), ack(3)])
  for (let i = 0; i < 3; i++) store.append(A, 'x', {})
  await sender.notify(A)
  assert.deepEqual(
    calls.map((c) => c.seqs),
    [[1, 2], [3]],
  )
  assert.equal(calls[0]!.url, 'https://app.test/api/internal/madison/agent-events')
  assert.equal(calls[0]!.auth, 'Bearer cb-token')
  assert.equal(store.getAckedSeq(A), 3)
})

test('callback retries on 5xx and network errors with backoff, then resumes from ackSeq + 1', async () => {
  const { store, sender, calls, sleeps } = callbackFixture([
    () => new Response('nope', { status: 503 }),
    () => {
      throw new Error('ECONNREFUSED')
    },
    ack(1),
    ack(3),
  ])
  for (let i = 0; i < 3; i++) store.append(A, 'x', {})
  await sender.notify(A)
  assert.deepEqual(
    calls.map((c) => c.seqs),
    [
      [1, 2],
      [1, 2],
      [1, 2],
      [2, 3],
    ],
  )
  assert.deepEqual(sleeps, [1000, 2000])
  assert.equal(store.getAckedSeq(A), 3)
})

test('callback sends no sign that the database of the app refuses, and leaves every other text as it is', async () => {
  const { store, sender, calls } = callbackFixture([ack(2)])
  const cut = 'Sold out \ud83d\ude00'.slice(0, -1)
  store.append(A, 'tool.result', { text: cut, 'a\0key': ['\0', '\ude00 late'] })
  const whole = { text: 'Sold out \ud83d\ude00 \\u0000 \\ud83d C:\\temp\\ "x"\n' }
  store.append(A, 'tool.result', whole)
  await sender.notify(A)
  const { events } = JSON.parse(calls[0]!.body) as { events: { payload: unknown }[] }
  assert.deepEqual(
    events.map((event) => event.payload),
    [{ text: 'Sold out \ufffd', 'a\ufffdkey': ['\ufffd', '\ufffd late'] }, whole],
  )
})

test('callback drops the backlog on 404 only', async () => {
  const { store, sender, calls } = callbackFixture([() => new Response('', { status: 404 })])
  for (let i = 0; i < 5; i++) store.append(A, 'x', {})
  await sender.notify(A)
  assert.equal(calls.length, 1)
  assert.equal(store.getAckedSeq(A), 5)
})

test('callback halves a batch the app refuses as too large, then goes back to full batches', async () => {
  const { store, sender, calls, sleeps } = callbackFixture([() => new Response('', { status: 413 }), ack(1), ack(3)])
  for (let i = 0; i < 3; i++) store.append(A, 'x', {})
  await sender.notify(A)
  assert.deepEqual(
    calls.map((c) => c.seqs),
    [[1, 2], [1], [2, 3]],
  )
  assert.deepEqual(sleeps, [])
  assert.equal(store.getAckedSeq(A), 3)
})

test('callback cuts a batch before it outgrows the byte cap, but always sends at least one event', async () => {
  const { store, sender, calls } = callbackFixture([ack(1), ack(2)], { maxBatchBytes: 50 })
  store.append(A, 'x', { text: 'a'.repeat(100) })
  store.append(A, 'x', {})
  await sender.notify(A)
  assert.deepEqual(
    calls.map((c) => c.seqs),
    [[1], [2]],
  )
})

test('callback is a no-op when APP_CALLBACK_URL is unset', async () => {
  const store = new Store(':memory:')
  store.createSession({ id: A, userEmail: 'a@example.com', permissionMode: 'default', model: null })
  store.append(A, 'x', {})
  const sender = new CallbackSender(store, { baseUrl: null, token: null, fetchImpl: (() => assert.fail('must not fetch')) as never })
  sender.start()
  await sender.notify(A)
  await sender.notifyJob('d'.repeat(24))
  assert.equal(store.getAckedSeq(A), 0)
})

test('job callback sends the job id only and retries on 5xx', async () => {
  const { store, sender, calls } = callbackFixture([() => new Response('', { status: 500 }), () => new Response('{}')])
  const id = 'd'.repeat(24)
  store.insertJob({ id, kind: 'hourly-triage', params: { sweepId: 'e'.repeat(24) } })
  store.finishJob(id, { result: { summary: '', findings: [], feedItems: [], notes: [] }, costUsd: null })
  let body: unknown
  const orig = sender['opts'].fetchImpl!
  sender['opts'].fetchImpl = ((url: string, init: RequestInit) => {
    body = JSON.parse(String(init.body))
    return orig(url, init)
  }) as never
  await sender.notifyJob(id)
  assert.equal(calls.length, 2)
  assert.equal(calls[1]!.url, 'https://app.test/api/internal/madison/agent-result')
  assert.deepEqual(body, { jobId: id })
  assert.deepEqual(store.jobsAwaitingCallback(), [])
})

test('MCP servers: placeholders expand, optional ones drop out, missing tokens disable the server', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-'))
  const path = join(dir, 'servers.json')
  writeFileSync(
    path,
    JSON.stringify({
      a: { type: 'http', url: 'https://a/mcp?token=${MCP_A}', headers: { Authorization: 'Bearer ${MCP_A}', Region: '${MCP_REGION:-}' } },
      b: { type: 'stdio', command: 'npx', args: ['b'], env: { TOKEN: '${MCP_B}' } },
    }),
  )
  const { servers, skipped } = loadMcpServers(path, { MCP_A: 'x' })
  assert.deepEqual(servers, { a: { type: 'http', url: 'https://a/mcp?token=x', headers: { Authorization: 'Bearer x' } } })
  assert.deepEqual(skipped, { b: ['MCP_B'] })
  assert.deepEqual(Object.keys(loadMcpServers(path, { MCP_A: 'x', MCP_B: 'y', MCP_REGION: 'EU' }).servers), ['a', 'b'])
  rmSync(dir, { recursive: true })
})

test("the committed MCP server list is Zernio's server only, and it needs a key; an old variable changes nothing", () => {
  const { servers, skipped } = loadMcpServers(MCP_SERVERS_FILE, { MCP_OLD_SERVER_TOKEN: 'x' })
  assert.deepEqual(servers, {})
  assert.deepEqual(Object.keys(skipped).sort(), ['zernio'])
})
