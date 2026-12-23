import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createApp, type Deps } from '../src/app.ts'
import { CallbackSender } from '../src/callback.ts'
import { Store } from '../src/store.ts'

const TOKEN = 't'.repeat(32)
const ZERNIO_SESSION = 'a'.repeat(24)
const MADISON_SESSION = 'b'.repeat(24)
const APPS = { madison: { baseUrl: 'https://madison.test', token: 'madison-token' } }

function senderFixture({ apps = APPS }: { apps?: Record<string, { baseUrl: string; token: string | null }> } = {}) {
  const store = new Store(':memory:')
  store.createSession({ id: ZERNIO_SESSION, userEmail: 'a@example.com', permissionMode: 'default', model: null })
  store.createSession({ id: MADISON_SESSION, userEmail: 'a@example.com', permissionMode: 'default', model: null, callbackApp: 'madison' })
  const calls: { url: string; auth: string | null; sessionId: string }[] = []
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    calls.push({ url, auth: new Headers(init.headers).get('authorization'), sessionId: body.sessionId ?? body.jobId })
    return body.events ? Response.json({ ackSeq: body.events.at(-1).seq }) : new Response('{}')
  }) as unknown as typeof fetch
  const lines: string[] = []
  const sender = new CallbackSender(store, {
    baseUrl: 'https://zernio.test',
    token: 'zernio-token',
    apps,
    fetchImpl,
    sleep: async () => {},
    log: (line) => lines.push(line),
  })
  return { store, sender, calls, lines }
}

test("a session that names an app sends its events there, with that app's token; the others keep the default app", async () => {
  const { store, sender, calls } = senderFixture()
  store.append(ZERNIO_SESSION, 'x', {})
  store.append(MADISON_SESSION, 'x', {})

  await sender.notify(ZERNIO_SESSION)
  await sender.notify(MADISON_SESSION)

  assert.deepEqual(calls, [
    { url: 'https://zernio.test/api/internal/madison/agent-events', auth: 'Bearer zernio-token', sessionId: ZERNIO_SESSION },
    { url: 'https://madison.test/api/internal/madison/agent-events', auth: 'Bearer madison-token', sessionId: MADISON_SESSION },
  ])
  assert.equal(store.getAckedSeq(MADISON_SESSION), 1)
})

test('job callbacks keep the default app', async () => {
  const { sender, calls } = senderFixture()
  await sender.notifyJob('c'.repeat(24))
  assert.deepEqual(
    calls.map((call) => [call.url, call.auth]),
    [['https://zernio.test/api/internal/madison/agent-result', 'Bearer zernio-token']],
  )
})

test('a session whose app is no longer configured keeps its backlog, unsent and unacked', async () => {
  const { store, sender, calls, lines } = senderFixture({ apps: {} })
  store.append(MADISON_SESSION, 'x', {})

  await sender.notify(MADISON_SESSION)

  assert.deepEqual(calls, [])
  assert.equal(store.getAckedSeq(MADISON_SESSION), 0)
  assert.deepEqual(store.sessionsWithBacklog(), [MADISON_SESSION])
  assert.match(lines.join('\n'), /callback app madison, which is not configured; backlog kept/)
})

test('a database from before callback apps gets the column, and its sessions keep the default app', () => {
  const dir = mkdtempSync(join(tmpdir(), 'madison-store-'))
  try {
    const path = join(dir, 'agentd.sqlite')
    const old = new DatabaseSync(path)
    old.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, sdk_session_id TEXT, user_email TEXT NOT NULL, permission_mode TEXT NOT NULL,
      model TEXT, status TEXT NOT NULL, last_seq INTEGER NOT NULL DEFAULT 0, acked_seq INTEGER NOT NULL DEFAULT 0,
      last_cost REAL NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`)
    old
      .prepare(
        `INSERT INTO sessions (id, user_email, permission_mode, status, created_at, updated_at) VALUES (?, 'a@example.com', 'default', 'idle', 'x', 'x')`,
      )
      .run(ZERNIO_SESSION)
    old.close()

    const store = new Store(path)
    assert.equal(store.getCallbackApp(ZERNIO_SESSION), null)
    store.createSession({ id: MADISON_SESSION, userEmail: 'a@example.com', permissionMode: 'default', model: null, callbackApp: 'madison' })
    assert.equal(store.getCallbackApp(MADISON_SESSION), 'madison')
    store.close()
    // Opening it again does not add the column twice.
    new Store(path).close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

function appFixture() {
  const store = new Store(':memory:')
  const app = createApp({
    store,
    cfg: { token: TOKEN, agentCwd: '/srv/madison', zernioApiKey: null, callbackApps: APPS },
    version: 't',
    log: () => {},
    titles: async () => 'unused',
  } as unknown as Deps)
  const create = (body: Record<string, unknown>) =>
    app.request('/sessions', {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  return { store, create }
}

test('POST /sessions stores the app a session names, and none when it names none', async () => {
  const { store, create } = appFixture()

  assert.equal((await create({ id: MADISON_SESSION, userEmail: 'a@example.com', app: 'madison' })).status, 201)
  assert.equal((await create({ id: ZERNIO_SESSION, userEmail: 'a@example.com' })).status, 201)

  assert.equal(store.getCallbackApp(MADISON_SESSION), 'madison')
  assert.equal(store.getCallbackApp(ZERNIO_SESSION), null)
})

test('POST /sessions refuses an app the service has not configured, and a malformed name, without creating the session', async () => {
  const { store, create } = appFixture()

  const unknown = await create({ id: MADISON_SESSION, userEmail: 'a@example.com', app: 'elsewhere' })
  assert.equal(unknown.status, 400)
  assert.match(JSON.stringify(await unknown.json()), /callback app elsewhere is not configured/)
  assert.equal((await create({ id: MADISON_SESSION, userEmail: 'a@example.com', app: 'Has Spaces' })).status, 400)
  assert.equal((await create({ id: MADISON_SESSION, userEmail: 'a@example.com', app: 'constructor' })).status, 400)

  assert.equal(store.getSession(MADISON_SESSION), null)
})
