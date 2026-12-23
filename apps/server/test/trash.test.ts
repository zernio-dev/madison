import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { PURGE_AFTER_DAYS, SessionManager } from '../src/agent.ts'
import { createApp, type Deps } from '../src/app.ts'
import type { Config } from '../src/config.ts'
import type { Workspaces } from '../src/staging.ts'
import { askAppsToPurge } from '../src/purge.ts'
import { Store } from '../src/store.ts'

const TOKEN = 't'.repeat(32)
const S = 'a'.repeat(24)
const OTHER = 'b'.repeat(24)
const DAY_MS = 24 * 60 * 60 * 1000
const cfg = { token: TOKEN, agentCwd: '/nonexistent', worktreesDir: '/nonexistent', mcp: { servers: {} } } as unknown as Config

/** A clock the test moves, a store on it, and a manager whose worktrees are only recorded. */
function fixture() {
  let now = new Date('2026-12-01T10:00:00.000Z')
  const store = new Store(':memory:', () => now)
  for (const id of [S, OTHER]) store.createSession({ id, userEmail: 'a@example.com', permissionMode: 'default', model: null })
  const purged: string[] = []
  const removed: string[] = []
  const workspaces = {
    purge: async (id: string) => void purged.push(id),
    remove: async (id: string) => void removed.push(id),
  } as unknown as Workspaces
  const logs: string[] = []
  const manager = new SessionManager(store, cfg, (m) => logs.push(m), workspaces)
  const app = createApp({ store, manager, cfg, version: 't', log: () => {} } as unknown as Deps)
  const call = async (method: string, path: string) => app.request(path, { method, headers: { authorization: `Bearer ${TOKEN}` } })
  const closedAt = (id: string) => store.db.prepare('SELECT closed_at FROM sessions WHERE id = ?').get(id)?.closed_at ?? null
  return {
    store,
    manager,
    call,
    purged,
    removed,
    logs,
    closedAt,
    advance: (days: number) => (now = new Date(now.getTime() + days * DAY_MS)),
  }
}

test('deleting a chat closes it but keeps its worktree and log, so it can be restored', async () => {
  const { store, call, purged, removed, closedAt } = fixture()
  store.append(S, 'assistant.message', { messageId: 'm1', content: [] })
  const res = await call('DELETE', `/sessions/${S}`)
  assert.equal(res.status, 200)
  assert.equal(store.getSession(S)!.status, 'closed')
  assert.equal(closedAt(S), '2026-12-01T10:00:00.000Z')
  assert.deepEqual([purged, removed], [[], []], 'the worktree with its staged edits stays')
  assert.deepEqual(
    store.eventsAfter(S, 0).map((e) => e.type),
    ['assistant.message', 'session.status'],
    'the log stays',
  )
})

test('reopen restores a deleted chat to idle; an open chat is left as it is; an unknown one is 404', async () => {
  const { store, call, closedAt } = fixture()
  await call('DELETE', `/sessions/${S}`)
  const res = await call('POST', `/sessions/${S}/reopen`)
  assert.equal(res.status, 200)
  assert.equal(((await res.json()) as { session: { status: string } }).session.status, 'idle')
  assert.equal(closedAt(S), null, 'the purge clock stops')
  const last = store.eventsAfter(S, 0).at(-1)!
  assert.deepEqual([last.type, last.payload], ['session.status', { status: 'idle' }], 'the app hears the chat is idle again')

  const before = store.getSession(OTHER)!.lastSeq
  assert.equal((await call('POST', `/sessions/${OTHER}/reopen`)).status, 200)
  assert.equal(store.getSession(OTHER)!.lastSeq, before, 'nothing appended for a chat that was not deleted')
  assert.equal((await call('POST', `/sessions/${'c'.repeat(24)}/reopen`)).status, 404)
})

test('delete with purge removes the session, its log, messages and requests, and its worktree and CLI files, now', async () => {
  const { store, call, purged } = fixture()
  store.append(S, 'assistant.message', { messageId: 'm1', content: [] })
  store.recordMessage(S, 'x'.repeat(24), 1)
  store.insertRequest(S, { requestId: 'r'.repeat(24), kind: 'question', questions: [] } as never)
  const res = await call('DELETE', `/sessions/${S}?purge=true`)
  assert.equal(res.status, 200)
  assert.deepEqual(purged, [S])
  assert.equal(store.getSession(S), null)
  for (const table of ['events', 'messages', 'requests']) {
    assert.equal(store.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE session_id = ?`).get(S)!.n, 0, table)
  }
  assert.ok(store.getSession(OTHER), 'other chats stay')
  assert.equal((await call('DELETE', `/sessions/${S}?purge=true`)).status, 404, 'a second purge finds nothing')
  assert.equal((await call('POST', `/sessions/${S}/reopen`)).status, 404, 'a purged chat cannot come back')
})

test('the daily purge removes chats deleted more than 31 days ago, once, and leaves the rest', async () => {
  const { store, manager, call, purged, logs, advance } = fixture()
  await call('DELETE', `/sessions/${S}`)
  advance(10)
  await call('DELETE', `/sessions/${OTHER}`)
  advance(PURGE_AFTER_DAYS - 10)
  assert.equal(await manager.purgeExpired(store.now()), 0, 'exactly 31 days is not past it')
  advance(1)
  assert.equal(await manager.purgeExpired(store.now()), 1)
  assert.deepEqual(purged, [S])
  assert.equal(store.getSession(S), null)
  assert.equal(store.getSession(OTHER)!.status, 'closed', 'deleted 10 days later, so it still has time')
  assert.ok(logs.some((line) => line.includes(`session ${S}: purged`)))
  assert.equal(await manager.purgeExpired(store.now()), 0, 'a second run finds nothing more')
})

test('a restored chat is not purged, and its clock starts again if it is deleted again', async () => {
  const { store, manager, call, purged, advance } = fixture()
  await call('DELETE', `/sessions/${S}`)
  advance(20)
  await call('POST', `/sessions/${S}/reopen`)
  advance(20)
  assert.equal(await manager.purgeExpired(store.now()), 0)
  await call('DELETE', `/sessions/${S}`)
  advance(PURGE_AFTER_DAYS - 1)
  assert.equal(await manager.purgeExpired(store.now()), 0)
  advance(2)
  assert.equal(await manager.purgeExpired(store.now()), 1)
  assert.deepEqual(purged, [S])
})

test('a purge that fails is logged and the chat is tried again on the next run', async () => {
  const { store, manager, call, logs, advance } = fixture()
  let fail = true
  manager.workspaces.purge = async () => {
    if (fail) throw new Error('disk busy')
  }
  await call('DELETE', `/sessions/${S}`)
  advance(PURGE_AFTER_DAYS + 1)
  assert.equal(await manager.purgeExpired(store.now()), 0)
  assert.ok(logs.some((line) => line.includes(`session ${S}: purge failed: disk busy`)))
  assert.ok(store.getSession(S), 'nothing deleted while the worktree is still there')
  fail = false
  assert.equal(await manager.purgeExpired(store.now()), 1)
  assert.equal(store.getSession(S), null)
})

test('chats deleted before the purge existed get their 30 days from the first start that has it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'trash-'))
  try {
    const path = join(dir, 'agentd.db')
    // The table as it was before `closed_at`, with one deleted chat and one open one.
    const old = new DatabaseSync(path)
    old.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, sdk_session_id TEXT, user_email TEXT NOT NULL, permission_mode TEXT NOT NULL,
      model TEXT, status TEXT NOT NULL, last_seq INTEGER NOT NULL DEFAULT 0, acked_seq INTEGER NOT NULL DEFAULT 0,
      last_cost REAL NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, callback_app TEXT)`)
    old
      .prepare(
        `INSERT INTO sessions (id, user_email, permission_mode, status, created_at, updated_at) VALUES (?, 'a', 'default', ?, '2026-10-01', '2026-10-01')`,
      )
      .run(S, 'closed')
    old
      .prepare(
        `INSERT INTO sessions (id, user_email, permission_mode, status, created_at, updated_at) VALUES (?, 'a', 'default', ?, '2026-10-01', '2026-10-01')`,
      )
      .run(OTHER, 'idle')
    old.close()
    const deploy = new Date('2026-12-10T09:00:00.000Z')
    const store = new Store(path, () => deploy)
    const closedAt = (id: string) => store.db.prepare('SELECT closed_at FROM sessions WHERE id = ?').get(id)!.closed_at
    assert.equal(closedAt(S), deploy.toISOString())
    assert.equal(closedAt(OTHER), null)
    assert.deepEqual(store.listClosedBefore(deploy.toISOString()), [], 'nothing is purged at the deploy')
    store.close()
    // A later start does not move the clock again.
    const later = new Store(path, () => new Date('2026-12-20T09:00:00.000Z'))
    assert.equal(later.db.prepare('SELECT closed_at FROM sessions WHERE id = ?').get(S)!.closed_at, deploy.toISOString())
    later.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the daily purge asks each named app to purge its deleted chats, and a failing app does not stop the others', async () => {
  const calls: { url: string; auth: string | null; method: string | undefined }[] = []
  const logs: string[] = []
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, auth: new Headers(init.headers).get('authorization'), method: init.method })
    if (url.startsWith('https://down.example')) throw new Error('connect ECONNREFUSED')
    return new Response(JSON.stringify({ purged: 2, failed: 0 }), { status: 200 })
  }) as unknown as typeof fetch
  await askAppsToPurge({
    apps: { broken: { baseUrl: 'https://down.example', token: 'x' }, madison: { baseUrl: 'https://madison.test', token: 'secret' } },
    log: (m) => logs.push(m),
    fetchImpl,
  })
  assert.deepEqual(calls.at(-1), {
    url: 'https://madison.test/api/internal/madison/purge-deleted-chats',
    auth: 'Bearer secret',
    method: 'POST',
  })
  assert.equal(calls.length, 2)
  assert.ok(logs.some((line) => line.includes('app broken unreachable: connect ECONNREFUSED')))
  assert.ok(logs.some((line) => line.includes('app madison answered {"purged":2,"failed":0}')))
})

test('the daily purge (ifClosed) refuses a chat that was restored, and a restore waits out a purge that is running', async () => {
  const { store, manager, call, purged } = fixture()
  await call('DELETE', `/sessions/${S}`)
  await call('POST', `/sessions/${S}/reopen`)
  assert.equal((await call('DELETE', `/sessions/${S}?purge=true&ifClosed=true`)).status, 409)
  assert.equal(store.getSession(S)!.status, 'idle', 'the restored chat stays whole')
  assert.equal(purged.length, 0)

  // A purge that is still removing the worktree: the restore is refused, and the chat goes.
  await call('DELETE', `/sessions/${OTHER}`)
  let finish = () => {}
  manager.workspaces.purge = (id: string) =>
    new Promise<void>((resolve) => {
      purged.push(id)
      finish = resolve
    })
  const purging = call('DELETE', `/sessions/${OTHER}?purge=true&ifClosed=true`)
  await new Promise((r) => setImmediate(r))
  assert.equal((await call('POST', `/sessions/${OTHER}/reopen`)).status, 409)
  finish()
  assert.equal((await purging).status, 200)
  assert.equal(store.getSession(OTHER), null)
})

test('a second purge of the same chat waits for the first, and fails with it', async () => {
  const { store, manager, call } = fixture()
  let fail = (_: Error) => {}
  manager.workspaces.purge = () =>
    new Promise<void>((_resolve, reject) => {
      fail = reject
    })
  const first = call('DELETE', `/sessions/${S}?purge=true`)
  await new Promise((r) => setImmediate(r))
  let secondDone = false
  const second = call('DELETE', `/sessions/${S}?purge=true`).then((res) => {
    secondDone = true
    return res
  })
  await new Promise((r) => setImmediate(r))
  assert.equal(secondDone, false, 'it does not answer while the first is still removing the worktree')
  fail(new Error('disk busy'))
  assert.equal((await first).status, 500)
  assert.equal((await second).status, 500)
  assert.ok(store.getSession(S), 'nothing deleted when the worktree could not go')
})

test('deleting a chat whose first message is waiting drops that turn, and a message sent after the delete is refused', async () => {
  // launch_chat in the web app moves a new chat to Deleted when its first message has no answer in time: that message may
  // still have reached this service. Its turn must not run in the deleted chat, and nothing may start one later.
  const { store, manager } = fixture()
  const app = createApp({ store, manager, cfg, version: 't', log: () => {} } as unknown as Deps)
  const send = (messageId: string) =>
    app.request(`/sessions/${S}/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ messageId, text: 'Audit the brand campaign', userEmail: 'a@example.com' }),
    })
  const first = await send('d'.repeat(24))
  assert.equal(first.status, 202, await first.clone().text())
  assert.equal(store.getSession(S)!.status, 'queued', 'no slot in this fixture, so the turn waits')
  manager.closeSession(S)
  assert.equal(store.getSession(S)!.status, 'closed')
  assert.ok(
    store.eventsAfter(S, 0).some((e) => e.type === 'turn.completed'),
    'the waiting turn ends as interrupted',
  )
  const after = store.getSession(S)!.lastSeq
  const refused = await send('e'.repeat(24))
  assert.equal(refused.status, 409, await refused.clone().text())
  assert.equal(store.getSession(S)!.lastSeq, after, 'nothing is appended to the deleted chat')
})
