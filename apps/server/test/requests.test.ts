import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RequestRegistry, type Resolution } from '../src/requests.ts'

const S = 's1'

test('a reply settles the request exactly once', async () => {
  const reg = new RequestRegistry()
  const p = reg.open(S, 'r1')
  assert.equal(reg.isOpen('r1'), true)
  assert.equal(reg.openCount(S), 1)
  assert.equal(reg.reply('r1', { kind: 'permission', decision: 'allow' }), true)
  assert.equal(reg.reply('r1', { kind: 'permission', decision: 'deny' }), false, 'second reply is rejected')
  assert.deepEqual(await p, { type: 'reply', reply: { kind: 'permission', decision: 'allow' } })
  assert.equal(reg.openCount(S), 0)
})

test('reply to an unknown request is rejected', () => {
  assert.equal(new RequestRegistry().reply('nope', { kind: 'plan', decision: 'approve' }), false)
})

test('cancelAll only touches the given session', async () => {
  const reg = new RequestRegistry()
  const a1 = reg.open('a', 'a1')
  const a2 = reg.open('a', 'a2')
  const b1 = reg.open('b', 'b1')
  assert.deepEqual(reg.cancelAll('a', 'interrupted').sort(), ['a1', 'a2'])
  assert.deepEqual(await a1, { type: 'cancelled', reason: 'interrupted' })
  assert.deepEqual(await a2, { type: 'cancelled', reason: 'interrupted' })
  assert.equal(reg.isOpen('b1'), true)
  reg.reply('b1', { kind: 'question', answers: { q: 'a' } })
  assert.equal((await b1).type, 'reply')
})

test('an abort signal cancels the request', async () => {
  const reg = new RequestRegistry()
  const ac = new AbortController()
  const p = reg.open(S, 'r1', ac.signal)
  ac.abort()
  assert.deepEqual(await p, { type: 'cancelled', reason: 'aborted' })
  assert.equal(reg.reply('r1', { kind: 'permission', decision: 'allow' }), false)

  const pre = new AbortController()
  pre.abort()
  assert.deepEqual(await reg.open(S, 'r2', pre.signal), { type: 'cancelled', reason: 'aborted' })
})

test('onSettled runs synchronously, once, before the waiter continues', async () => {
  const order: string[] = []
  const seen: [string, string, Resolution][] = []
  const reg = new RequestRegistry((s, r, res) => {
    order.push('hook')
    seen.push([s, r, res])
  })
  const p = reg.open(S, 'r1').then(() => order.push('waiter'))
  reg.reply('r1', { kind: 'plan', decision: 'reject', feedback: 'no' })
  order.push('after-reply')
  reg.cancelAll(S, 'closed')
  await p
  assert.deepEqual(order, ['hook', 'after-reply', 'waiter'])
  assert.equal(seen.length, 1)
  assert.equal(seen[0]![0], S)
})

test('opening the same id twice throws', () => {
  const reg = new RequestRegistry()
  void reg.open(S, 'r1')
  assert.throws(() => reg.open(S, 'r1'))
})

test('a card that nobody answers ends by itself, and one that was answered does not end again', async () => {
  const settled: string[] = []
  const reg = new RequestRegistry((_, id, { type }) => settled.push(`${id} ${type}`), 20)
  const answered = reg.open(S, 'r1')
  reg.reply('r1', { kind: 'plan', decision: 'approve' })
  await answered
  // The timer alone keeps no process alive: this one does.
  const alive = setTimeout(() => {}, 5000)
  assert.deepEqual(await reg.open(S, 'r2'), { type: 'cancelled', reason: 'expired' })
  clearTimeout(alive)
  assert.equal(reg.openCount(S), 0)
  assert.equal(reg.reply('r2', { kind: 'plan', decision: 'approve' }), false)
  assert.deepEqual(settled, ['r1 reply', 'r2 cancelled'])
})
