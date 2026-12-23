import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { resumeOptions, SessionManager } from '../src/agent.ts'
import { claudeEvents } from '../src/runtime/claude.ts'
import { createApp, type Deps } from '../src/app.ts'
import type { Config } from '../src/config.ts'
import { CONVERSATION_START, Store } from '../src/store.ts'

/** What the SDK sends, through the Claude runtime's events, into the chat logic. */
const feed = (manager: SessionManager, live: unknown, m: unknown) => {
  for (const event of claudeEvents(m as any)) (manager as any).onEvent(live, event)
}

const TOKEN = 't'.repeat(32)
const S = 'a'.repeat(24)
const M1 = '1'.repeat(24)
const M2 = '2'.repeat(24)
const M3 = '3'.repeat(24)
const M4 = '4'.repeat(24)
const cfg = { token: TOKEN, agentCwd: '/nonexistent', worktreesDir: '/nonexistent', mcp: { servers: {} } } as unknown as Config

function fixture(store = new Store(':memory:')) {
  if (!store.getSession(S)) store.createSession({ id: S, userEmail: 'a@example.com', permissionMode: 'default', model: null })
  const manager = new SessionManager(store, cfg, () => {})
  // No Claude process in tests: the message is logged and recorded, the turn itself is played below.
  manager.submit = () => {}
  const app = createApp({ store, manager, cfg, version: 't', log: () => {} } as unknown as Deps)
  const post = (path: string, body: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const send = async (messageId: string, text = 'hi') => {
    const res = await post(`/sessions/${S}/messages`, { messageId, text, userEmail: 'a@example.com' })
    assert.equal(res.status, 202)
    return ((await res.json()) as { seq: number }).seq
  }
  // What the SDK reports in a turn: the session it writes to, and each chain entry.
  const sdk = (m: Record<string, unknown>) => feed(manager, { sessionId: S }, { parent_tool_use_id: null, ...m })
  const answer = (sdkSessionId: string, uuid: string) => {
    store.updateSession(S, { sdkSessionId })
    sdk({ type: 'assistant', session_id: sdkSessionId, uuid, message: { id: `msg-${uuid}`, content: [{ type: 'text', text: 'ok' }] } })
  }
  const rewind = (messageId: string) => post(`/sessions/${S}/rewind`, { messageId })
  return { store, manager, send, sdk, answer, rewind, post }
}

test('a process resumes the whole conversation, or forks it at the kept entry after a rewind', () => {
  assert.deepEqual(resumeOptions({ sdkSessionId: null, resumeAt: null }), {})
  assert.deepEqual(resumeOptions({ sdkSessionId: 'sdk-1', resumeAt: null }), { resume: 'sdk-1' })
  assert.deepEqual(resumeOptions({ sdkSessionId: 'sdk-1', resumeAt: 'u1' }), { resume: 'sdk-1', resumeSessionAt: 'u1', forkSession: true })
  assert.deepEqual(resumeOptions({ sdkSessionId: null, resumeAt: 'u1' }), {}, 'nothing to resume without a session')
})

test('each message records where it continued the conversation, and a rewind goes back to just before it', async () => {
  const { store, send, answer, rewind } = fixture()
  assert.deepEqual(store.getChainPoint(S), CONVERSATION_START, 'a new chat starts at the beginning')

  const seq1 = await send(M1)
  answer('sdk-1', 'u1')
  const seq2 = await send(M2)
  answer('sdk-1', 'u2')
  assert.deepEqual(store.getMessage(S, M1), { seq: seq1, anchor: CONVERSATION_START })
  assert.deepEqual(store.getMessage(S, M2), { seq: seq2, anchor: { sdkSessionId: 'sdk-1', uuid: 'u1' } })

  const res = await rewind(M2)
  assert.equal(res.status, 200)
  const { seq } = (await res.json()) as { seq: number }
  const event = store.eventsAfter(S, seq - 1).at(0)!
  assert.deepEqual([event.type, event.payload], ['session.rewound', { messageId: M2, seq: seq2 }])
  assert.equal(store.getSession(S)!.sdkSessionId, 'sdk-1')
  assert.equal(store.getResumeAt(S), 'u1')
  assert.deepEqual(resumeOptions({ sdkSessionId: 'sdk-1', resumeAt: store.getResumeAt(S) }), {
    resume: 'sdk-1',
    resumeSessionAt: 'u1',
    forkSession: true,
  })

  // The edited text goes out as a new message, continuing from the same point.
  await send(M3, 'edited')
  assert.deepEqual(store.getMessage(S, M3)!.anchor, { sdkSessionId: 'sdk-1', uuid: 'u1' })

  // The removed message cannot be gone back to again.
  assert.equal((await rewind(M2)).status, 404)
})

test('going back to the first message starts a fresh conversation', async () => {
  const { store, send, answer, rewind } = fixture()
  await send(M1)
  answer('sdk-1', 'u1')
  assert.equal((await rewind(M1)).status, 200)
  assert.equal(store.getSession(S)!.sdkSessionId, null)
  assert.equal(store.getResumeAt(S), null)
  assert.deepEqual(store.getChainPoint(S), CONVERSATION_START)
})

test('a rewind is refused while Madison answers, and for unknown messages or bodies', async () => {
  const { store, send, rewind, post } = fixture()
  await send(M1)
  store.updateSession(S, { status: 'running' })
  const busy = await rewind(M1)
  assert.equal(busy.status, 409)
  assert.match(((await busy.json()) as any).error.message, /still answering/)
  store.updateSession(S, { status: 'idle' })
  assert.equal((await rewind(M2)).status, 404)
  assert.equal((await post(`/sessions/${S}/rewind`, { messageId: 'nope' })).status, 400)
  assert.equal((await post(`/sessions/${'b'.repeat(24)}/rewind`, { messageId: M1 })).status, 404)
})

test('two pages are open: a late message, answer or change of a deleted chat gets a plain sentence', async () => {
  const { store, post } = fixture()
  const said = async (path: string, body: unknown) => {
    const res = await post(path, body)
    return `${res.status} ${((await res.json()) as any).error.message}`
  }
  const message = { messageId: M1, text: 'hi', userEmail: 'a@example.com' }
  store.updateSession(S, { status: 'waiting' })
  assert.equal(
    await said(`/sessions/${S}/messages`, message),
    '409 Madison is still answering. Send your message again when the answer has ended.',
  )
  store.insertRequest(S, { requestId: 'r1', kind: 'plan', toolUseId: 't1', plan: '' })
  store.closeRequest('r1')
  const reply = { kind: 'plan', decision: 'approve', userEmail: 'a@example.com' }
  assert.equal(await said(`/sessions/${S}/requests/r1`, reply), '409 Someone already answered this, or it was closed.')
  store.updateSession(S, { status: 'closed' })
  assert.equal(await said(`/sessions/${S}/messages`, message), '409 This chat was deleted. Restore it in Deleted, or start a new one.')
})

test('a full disk says so, for the database and for a file', async () => {
  const { store, post } = fixture()
  const full = async () => {
    const res = await post(`/sessions/${S}/messages`, { messageId: M1, text: 'x'.repeat(50_000), userEmail: 'a@example.com' })
    return [res.status, await res.json()]
  }
  const answer = [503, { error: { code: 'busy', message: 'The disk of this Madison is full. Make room, then try again.' } }]
  const { db } = store as unknown as { db: DatabaseSync }
  const { page_count: pages } = db.prepare('PRAGMA page_count').get() as { page_count: number }
  db.exec(`PRAGMA max_page_count = ${pages}`)
  assert.deepEqual(await full(), answer)
  store.getMessageSeq = () => {
    throw Object.assign(new Error('write'), { code: 'ENOSPC' })
  }
  assert.deepEqual(await full(), answer)
})

test('only new chain entries move the point: replays and subagent messages do not', () => {
  const { store, sdk, answer } = fixture()
  answer('sdk-1', 'u1')
  sdk({ type: 'user', session_id: 'sdk-1', uuid: 'replayed', isReplay: true, message: { role: 'user', content: 'old' } })
  sdk({ type: 'assistant', session_id: 'sdk-1', uuid: 'sub', parent_tool_use_id: 'tool-1', message: { id: 'x', content: [] } })
  assert.deepEqual(store.getChainPoint(S), { sdkSessionId: 'sdk-1', uuid: 'u1' })
  sdk({
    type: 'user',
    session_id: 'sdk-1',
    uuid: 'tool-result',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'done' }] },
  })
  assert.deepEqual(store.getChainPoint(S), { sdkSessionId: 'sdk-1', uuid: 'tool-result' })
})

// What a process reports when it starts: forked from the rewind point, or fresh.
const init = (sdkSessionId: string) => ({
  type: 'system',
  subtype: 'init',
  session_id: sdkSessionId,
  mcp_servers: [],
  tools: [],
  model: 'claude',
  permissionMode: 'default',
})

test('the forked process takes the rewind up: later processes resume the fork whole', async () => {
  const { store, manager, send, answer, rewind } = fixture()
  await send(M1)
  answer('sdk-1', 'u1')
  await send(M2)
  answer('sdk-1', 'u2')
  assert.equal((await rewind(M2)).status, 200)
  await send(M3, 'edited')
  const live = { sessionId: S, rewinding: true, initSent: false }
  feed(manager, live, init('sdk-2'))
  assert.equal(live.rewinding, false)
  assert.equal(store.getResumeAt(S), null)
  assert.equal(store.getSession(S)!.sdkSessionId, 'sdk-2')
  assert.deepEqual(resumeOptions({ sdkSessionId: 'sdk-2', resumeAt: store.getResumeAt(S) }), { resume: 'sdk-2' })
  assert.equal(store.undoRewind(S), false, 'nothing is left to undo')
})

test('a fork that fails after an earlier edit goes back to the branch the chat was on', async () => {
  const { store, manager, send, answer, rewind } = fixture()
  await send(M1)
  answer('sdk-1', 'u1')
  await send(M2)
  answer('sdk-1', 'u2')
  await rewind(M2)
  await send(M3, 'first edit')
  feed(manager, { sessionId: S, rewinding: true, initSent: false }, init('sdk-2'))
  answer('sdk-2', 'u3')
  await send(M4)
  answer('sdk-2', 'u4')

  // Two rewinds before any process starts: the chat still knows where it stood before the first.
  assert.equal((await rewind(M4)).status, 200)
  assert.equal((await rewind(M3)).status, 200)
  assert.equal(store.getSession(S)!.sdkSessionId, 'sdk-1')
  assert.equal(store.getResumeAt(S), 'u1')

  const live = { sessionId: S, rewinding: true }
  ;(manager as any).abandonRewind(live, 'boom')
  assert.equal(store.getSession(S)!.sdkSessionId, 'sdk-2')
  assert.deepEqual(store.getChainPoint(S), { sdkSessionId: 'sdk-2', uuid: 'u4' })
  assert.equal(store.getResumeAt(S), null)
  assert.match(String(store.eventsAfter(S, 0).at(-1)!.payload.message), /as it was before the edit/)
})

test('a fork whose conversation is gone reports it once, as a fresh start', async () => {
  const { store, manager, send, answer, rewind } = fixture()
  await send(M1)
  answer('sdk-1', 'u1')
  await send(M2)
  answer('sdk-1', 'u2')
  await rewind(M2)
  const before = store.getSession(S)!.lastSeq
  const live = { sessionId: S, rewinding: true }
  ;(manager as any).forgetMissingConversation(S, 'No conversation found with session ID: sdk-1')
  ;(manager as any).abandonRewind(live, 'No conversation found with session ID: sdk-1')
  const errors = store.eventsAfter(S, before).filter((event) => event.type === 'error')
  assert.equal(errors.length, 1)
  assert.match(String(errors[0]!.payload.message), /starts a new one/)
  assert.equal(store.getSession(S)!.sdkSessionId, null)
  assert.equal(store.undoRewind(S), false)
})

test('a message after a turn that wrote nothing cannot be gone back to', async () => {
  const { store, send, answer, rewind } = fixture()
  await send(M1)
  answer('sdk-1', 'u1')
  await send(M2)
  // The turn of M2 stopped before Madison wrote anything: going back to M3 would drop M2 from Madison's memory only.
  await send(M3)
  assert.equal(store.getMessage(S, M3)!.anchor, null)
  const refused = await rewind(M3)
  assert.equal(refused.status, 409)
  assert.match(((await refused.json()) as any).error.message, /answer before it stopped/)
  assert.equal((await rewind(M2)).status, 200, 'the message before it still can')
})

test('a message from before Madison summarised the conversation cannot be gone back to, except to start fresh', async () => {
  const { store, send, sdk, answer, rewind } = fixture()
  await send(M1)
  answer('sdk-1', 'u1')
  await send(M2)
  answer('sdk-1', 'u2')
  await send(M3)
  // The summary is written while M3's turn runs: M3 continued from an entry the summary replaced.
  sdk({
    type: 'system',
    subtype: 'compact_boundary',
    session_id: 'sdk-1',
    uuid: 'b1',
    compact_metadata: { trigger: 'auto', pre_tokens: 1 },
  })
  answer('sdk-1', 'u3')
  await send(M4)
  answer('sdk-1', 'u4')

  for (const messageId of [M2, M3]) {
    const refused = await rewind(messageId)
    assert.equal(refused.status, 409)
    assert.match(((await refused.json()) as any).error.message, /summarised the conversation after this message/)
  }
  assert.equal(store.getResumeAt(S), null, 'a refused rewind changes nothing')
  assert.equal((await rewind(M4)).status, 200)
  assert.equal(store.getResumeAt(S), 'u3')
  assert.equal((await rewind(M1)).status, 200, 'going back to the start reads nothing from the old conversation')
  assert.equal(store.getSession(S)!.sdkSessionId, null)
})

test('a fork that fails drops the rewind, so the next message resumes the whole conversation', () => {
  const { store, manager } = fixture()
  store.setResumeAt(S, 'u1')
  const live = { sessionId: S, rewinding: true }
  ;(manager as any).abandonRewind(live, 'boom')
  assert.equal(store.getResumeAt(S), null)
  assert.equal(live.rewinding, false)
  assert.match(String(store.eventsAfter(S, 0).at(-1)!.payload.message), /could not go back to the edited message/)
})

test('a chat from before rewinds still resumes after the restart, and its old messages get a clear 409', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'madison-rewind-'))
  try {
    const path = join(dir, 'agentd.sqlite')
    const old = new DatabaseSync(path)
    old.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, sdk_session_id TEXT, user_email TEXT NOT NULL, permission_mode TEXT NOT NULL,
      model TEXT, status TEXT NOT NULL, last_seq INTEGER NOT NULL DEFAULT 0, acked_seq INTEGER NOT NULL DEFAULT 0,
      last_cost REAL NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, callback_app TEXT);
      CREATE TABLE messages (session_id TEXT NOT NULL, message_id TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (session_id, message_id)) WITHOUT ROWID;`)
    old
      .prepare(`INSERT INTO sessions (id, sdk_session_id, user_email, permission_mode, status, last_seq, created_at, updated_at)
      VALUES (?, 'sdk-old', 'a@example.com', 'default', 'idle', 1, 'x', 'x')`)
      .run(S)
    old.prepare('INSERT INTO messages (session_id, message_id, seq) VALUES (?, ?, 1)').run(S, M1)
    old.close()

    const { store, send, answer, rewind } = fixture(new Store(path))
    assert.deepEqual(resumeOptions({ sdkSessionId: store.getSession(S)!.sdkSessionId, resumeAt: store.getResumeAt(S) }), {
      resume: 'sdk-old',
    })
    assert.equal(store.getChainPoint(S), null, 'nobody recorded where the old chat stands')

    const refused = await rewind(M1)
    assert.equal(refused.status, 409)
    assert.match(((await refused.json()) as any).error.message, /no record of where the conversation stood/)
    assert.equal(store.getResumeAt(S), null, 'a refused rewind changes nothing')

    // A message sent before Madison answers again is not known either; once Madison answers, the next one is.
    await send(M2)
    assert.equal(store.getMessage(S, M2)!.anchor, null)
    answer('sdk-old', 'u9')
    await send(M3)
    assert.deepEqual(store.getMessage(S, M3)!.anchor, { sdkSessionId: 'sdk-old', uuid: 'u9' })
    store.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
