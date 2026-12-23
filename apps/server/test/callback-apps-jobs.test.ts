import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createApp, type Deps } from '../src/app.ts'
import { CallbackSender } from '../src/callback.ts'
import type { Config } from '../src/config.ts'
import { fetchJobInput } from '../src/job-prompts.ts'
import { inputConfigFor } from '../src/jobs.ts'
import { Store } from '../src/store.ts'

const TOKEN = 't'.repeat(32)
const ZERNIO_JOB = 'a'.repeat(24)
const MADISON_JOB = 'b'.repeat(24)
const APPS = { madison: { baseUrl: 'https://madison.test', token: 'madison-token' } }
const cfg = {
  token: TOKEN,
  agentCwd: '/srv/madison',
  zernioApiKey: null,
  callbackUrl: 'https://zernio.test',
  callbackToken: 'zernio-token',
  callbackApps: APPS,
} as unknown as Config

type Call = { url: string; auth: string | null; body: string | null }
function recordingFetch(calls: Call[], answer: () => Response = () => new Response('{}')) {
  return (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, auth: new Headers(init.headers).get('authorization'), body: init.body === undefined ? null : String(init.body) })
    return answer()
  }) as unknown as typeof fetch
}

// ---- job results

function jobStore() {
  const store = new Store(':memory:')
  store.insertJob({ id: ZERNIO_JOB, kind: 'hourly-triage', params: {} })
  store.insertJob({ id: MADISON_JOB, kind: 'hourly-triage', params: {}, callbackApp: 'madison' })
  return store
}

test("a job reports to the app that asked for it, with that app's token; a job that named none keeps the default app", async () => {
  const calls: Call[] = []
  const sender = new CallbackSender(jobStore(), {
    baseUrl: 'https://zernio.test',
    token: 'zernio-token',
    apps: APPS,
    fetchImpl: recordingFetch(calls),
    sleep: async () => {},
  })

  await sender.notifyJob(ZERNIO_JOB)
  await sender.notifyJob(MADISON_JOB)

  assert.deepEqual(
    calls.map((call) => [call.url, call.auth, call.body]),
    [
      ['https://zernio.test/api/internal/madison/agent-result', 'Bearer zernio-token', JSON.stringify({ jobId: ZERNIO_JOB })],
      ['https://madison.test/api/internal/madison/agent-result', 'Bearer madison-token', JSON.stringify({ jobId: MADISON_JOB })],
    ],
  )
})

test('a job whose app is no longer configured is not reported anywhere else, and stays undelivered', async () => {
  const calls: Call[] = []
  const lines: string[] = []
  const store = jobStore()
  const sender = new CallbackSender(store, {
    baseUrl: 'https://zernio.test',
    token: 'zernio-token',
    apps: {},
    fetchImpl: recordingFetch(calls),
    sleep: async () => {},
    log: (line) => lines.push(line),
  })

  await sender.notifyJob(MADISON_JOB)

  assert.deepEqual(calls, [])
  assert.match(lines.join('\n'), /job .* names callback app madison, which is not configured; not sent/)
})

// ---- job input

test("a job reads its input from the app that asked for it, with that app's token", async () => {
  const calls: Call[] = []
  const fetchImpl = recordingFetch(calls, () => Response.json({ findings: [] }))

  await fetchJobInput({ kind: 'hourly-triage', params: {}, jobId: MADISON_JOB, cfg: inputConfigFor(cfg, 'madison'), fetchImpl })
  await fetchJobInput({ kind: 'hourly-triage', params: {}, jobId: ZERNIO_JOB, cfg: inputConfigFor(cfg, null), fetchImpl })

  assert.deepEqual(
    calls.map((call) => [call.url, call.auth]),
    [
      [`https://madison.test/api/internal/madison/jobs/hourly-triage/input?jobId=${MADISON_JOB}`, 'Bearer madison-token'],
      [`https://zernio.test/api/internal/madison/jobs/hourly-triage/input?jobId=${ZERNIO_JOB}`, 'Bearer zernio-token'],
    ],
  )
})

test("a job whose app is no longer configured fails instead of reading another app's data", () => {
  assert.throws(() => inputConfigFor({ ...cfg, callbackApps: {} } as Config, 'madison'), {
    code: 'internal',
    message: /callback app madison is not configured/,
  })
})

test('a database from before job callback apps gets the column, and its jobs keep the default app', () => {
  const dir = mkdtempSync(join(tmpdir(), 'madison-store-'))
  try {
    const path = join(dir, 'agentd.sqlite')
    const old = new DatabaseSync(path)
    old.exec(`CREATE TABLE jobs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, params TEXT NOT NULL, status TEXT NOT NULL, result TEXT, error TEXT,
      cost_usd REAL, created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT, callback_done INTEGER NOT NULL DEFAULT 0)`)
    old
      .prepare(`INSERT INTO jobs (id, kind, params, status, created_at) VALUES (?, 'hourly-triage', '{}', 'succeeded', 'x')`)
      .run(ZERNIO_JOB)
    old.close()

    const store = new Store(path)
    assert.equal(store.getJobCallbackApp(ZERNIO_JOB), null)
    store.insertJob({ id: MADISON_JOB, kind: 'hourly-triage', params: {}, callbackApp: 'madison' })
    assert.equal(store.getJobCallbackApp(MADISON_JOB), 'madison')
    store.close()
    new Store(path).close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---- the HTTP routes

function appFixture() {
  const store = new Store(':memory:')
  const enqueued: string[] = []
  const app = createApp({
    store,
    cfg,
    version: 't',
    log: () => {},
    titles: async () => 'unused',
    jobs: { enqueue: (id: string) => enqueued.push(id) },
  } as unknown as Deps)
  const post = (path: string, body: Record<string, unknown>) =>
    app.request(path, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  return { store, post, enqueued }
}

test('POST /jobs stores the app a job names, and none when it names none', async () => {
  const { store, post, enqueued } = appFixture()

  assert.equal(
    (await post('/jobs', { id: MADISON_JOB, kind: 'hourly-triage', params: { findingIds: 'c'.repeat(24) }, app: 'madison' })).status,
    202,
  )
  assert.equal((await post('/jobs', { id: ZERNIO_JOB, kind: 'hourly-triage', params: { findingIds: 'c'.repeat(24) } })).status, 202)

  assert.equal(store.getJobCallbackApp(MADISON_JOB), 'madison')
  assert.equal(store.getJobCallbackApp(ZERNIO_JOB), null)
  assert.deepEqual(enqueued, [MADISON_JOB, ZERNIO_JOB])
})

test('POST /jobs refuses an app the service has not configured, without queueing the job', async () => {
  const { store, post, enqueued } = appFixture()

  const refused = await post('/jobs', { id: MADISON_JOB, kind: 'hourly-triage', params: { findingIds: 'c'.repeat(24) }, app: 'elsewhere' })

  assert.equal(refused.status, 400)
  assert.match(JSON.stringify(await refused.json()), /callback app elsewhere is not configured/)
  assert.equal(store.getJob(MADISON_JOB), null)
  assert.deepEqual(enqueued, [])
})

test("with no default app, a default session's events start no drain and write no log; a madison session still sends", async () => {
  const calls: Call[] = []
  const lines: string[] = []
  const store = new Store(':memory:')
  store.createSession({ id: ZERNIO_JOB, userEmail: 'a@example.com', permissionMode: 'default', model: null })
  store.createSession({ id: MADISON_JOB, userEmail: 'a@example.com', permissionMode: 'default', model: null, callbackApp: 'madison' })
  store.append(ZERNIO_JOB, 'x', {})
  store.append(MADISON_JOB, 'x', {})
  const fetchImpl = recordingFetch(calls, () => Response.json({ ackSeq: 1 }))
  const sender = new CallbackSender(store, {
    baseUrl: null,
    token: null,
    apps: APPS,
    fetchImpl,
    sleep: async () => {},
    log: (line) => lines.push(line),
  })

  await sender.notify(ZERNIO_JOB)
  await sender.notify(MADISON_JOB)

  assert.deepEqual(
    calls.map((call) => call.url),
    ['https://madison.test/api/internal/madison/agent-events'],
  )
  assert.deepEqual(lines, [])
})
