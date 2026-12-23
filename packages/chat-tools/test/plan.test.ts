import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readPlan } from '../src/index.ts'

test('a plan is text that is not empty, and not longer than a card takes', () => {
  assert.deepEqual(readPlan({ plan: ' ## Do it ' }), { ok: true, plan: '## Do it' })
  for (const input of [{}, { plan: '  ' }, { plan: 3 }, { plan: 'x'.repeat(50_001) }]) {
    const read = readPlan(input)
    assert.ok(!read.ok && read.answer.isError && read.answer.content[0]!.text.startsWith('Invalid plan, fix it and call again:'))
  }
})
