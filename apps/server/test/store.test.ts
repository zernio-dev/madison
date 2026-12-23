import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Store } from '../src/store.ts'

const A = 'a'.repeat(24)
const B = 'b'.repeat(24)

function make(): Store {
  const store = new Store(':memory:')
  store.createSession({ id: A, userEmail: 'a@example.com', permissionMode: 'default', model: null })
  store.createSession({ id: B, userEmail: 'b@example.com', permissionMode: 'plan', model: 'claude-haiku-4-5' })
  return store
}

test('seq is per session, starts at 1 and is gapless', () => {
  const store = make()
  assert.equal(store.getSession(A)!.lastSeq, 0)
  assert.equal(store.append(A, 'x', {}).seq, 1)
  assert.equal(store.append(B, 'x', {}).seq, 1)
  assert.equal(store.append(A, 'y', { n: 1 }).seq, 2)
  assert.equal(store.append(A, 'z', {}).seq, 3)
  assert.equal(store.getSession(A)!.lastSeq, 3)
  assert.equal(store.getSession(B)!.lastSeq, 1)
  assert.deepEqual(
    store.eventsAfter(A, 0).map((e) => e.seq),
    [1, 2, 3],
  )
})

test('append to an unknown session throws and writes nothing', () => {
  const store = make()
  assert.throws(() => store.append('c'.repeat(24), 'x', {}))
  assert.equal(store.append(A, 'x', {}).seq, 1)
})

test('eventsAfter replays only later events, in order, with the stored envelope', () => {
  const store = make()
  for (let i = 1; i <= 5; i++) store.append(A, 'n', { i })
  const rows = store.eventsAfter(A, 3)
  assert.deepEqual(
    rows.map((e) => e.seq),
    [4, 5],
  )
  assert.deepEqual(rows[0]!.payload, { i: 4 })
  assert.equal(rows[0]!.sessionId, A)
  assert.equal(rows[0]!.type, 'n')
  assert.ok(!Number.isNaN(Date.parse(rows[0]!.ts)))
  assert.deepEqual(
    store.eventsAfter(A, 0, 2).map((e) => e.seq),
    [1, 2],
  )
  assert.deepEqual(store.eventsAfter(A, 5), [])
})

test('subscribers get persisted and ephemeral events for their session only', () => {
  const store = make()
  const seen: (number | null)[] = []
  const off = store.subscribe(A, (e) => seen.push(e.seq))
  store.append(A, 'x', {})
  store.publishEphemeral(A, 'assistant.delta', { text: 'hi' })
  store.append(B, 'x', {})
  off()
  store.append(A, 'x', {})
  assert.deepEqual(seen, [1, null])
  assert.equal(store.eventsAfter(A, 0).length, 2, 'ephemeral events are not stored')
})

test('message ids are idempotency keys per session', () => {
  const store = make()
  const m = '1'.repeat(24)
  assert.equal(store.getMessageSeq(A, m), null)
  store.recordMessage(A, m, 7)
  assert.equal(store.getMessageSeq(A, m), 7)
  assert.equal(store.getMessageSeq(B, m), null)
  assert.throws(() => store.recordMessage(A, m, 8))
})

test('requests open once and close once', () => {
  const store = make()
  const request = { requestId: 'r1', kind: 'permission' as const, toolUseId: 't1', toolName: 'Bash', input: { command: 'ls' } }
  store.insertRequest(A, request)
  assert.deepEqual(store.openRequests(A), [request])
  assert.deepEqual(store.getRequest(A, 'r1'), { request, open: true })
  assert.equal(store.getRequest(B, 'r1'), null, 'requests are scoped to their session')
  assert.equal(store.closeRequest('r1'), true)
  assert.equal(store.closeRequest('r1'), false)
  assert.deepEqual(store.openRequests(A), [])
  assert.equal(store.getRequest(A, 'r1')!.open, false)
})

test('callback cursor and backlog', () => {
  const store = make()
  store.append(A, 'x', {})
  store.append(A, 'x', {})
  assert.deepEqual(store.sessionsWithBacklog(), [A])
  store.setAckedSeq(A, 2)
  assert.equal(store.getAckedSeq(A), 2)
  assert.deepEqual(store.sessionsWithBacklog(), [])
})

test('job lifecycle', () => {
  const store = make()
  const id = 'd'.repeat(24)
  const job = store.insertJob({ id, kind: 'hourly-triage', params: { sweepId: 'e'.repeat(24) } })
  assert.equal(job.status, 'queued')
  assert.equal(job.result, null)
  store.markJobRunning(id)
  assert.equal(store.getJob(id)!.status, 'running')
  assert.ok(store.getJob(id)!.startedAt)
  store.finishJob(id, { result: { summary: 's', findings: [] }, costUsd: 0.01 })
  const done = store.getJob(id)!
  assert.equal(done.status, 'succeeded')
  assert.deepEqual(done.result, { summary: 's', findings: [] })
  assert.equal(done.error, null)
  assert.equal(done.costUsd, 0.01)
  assert.deepEqual(store.jobsAwaitingCallback(), [id])
  store.markJobCallbackDone(id)
  assert.deepEqual(store.jobsAwaitingCallback(), [])

  const id2 = 'f'.repeat(24)
  store.insertJob({ id: id2, kind: 'hourly-triage', params: { sweepId: 'e'.repeat(24) } })
  store.finishJob(id2, { error: { code: 'internal', message: 'boom' }, costUsd: null })
  assert.equal(store.getJob(id2)!.status, 'failed')
  assert.deepEqual(store.getJob(id2)!.error, { code: 'internal', message: 'boom' })
})
