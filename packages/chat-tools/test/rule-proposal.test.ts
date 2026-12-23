import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkRuleProposal, proposeRule } from '../src/index.ts'

const alert = () => ({
  why: 'Spend doubled last week.',
  customerId: '1',
  name: 'Spend watch',
  level: 'campaign',
  every: '1h',
  conditions: [{ metric: 'spend', window: 'last_3d', op: '>', value: 100 }],
})
const change = () => ({
  step: { type: 'ads.change_budget', direction: 'decrease', percent: 20, limit: 30 },
  cooldown: '1d',
  maxChangesPerDay: 3,
})
const textOf = (result: ReturnType<typeof proposeRule>) => result.content[0]!.text

test('a valid proposal shows a card, and the answer says that no rule exists', () => {
  for (const input of [alert(), { ...alert(), change: change() }]) {
    const result = proposeRule(input)
    assert.equal(result.isError, undefined)
    assert.match(textOf(result), /does not exist yet/)
  }
})

test('a proposal cannot say that the rule acts without asking, or that it is on', () => {
  assert.match(checkRuleProposal({ ...alert(), change: { ...change(), approval: 'automatic' } })!, /approval/)
  assert.match(checkRuleProposal({ ...alert(), change: { ...change(), active: true } })!, /active/)
})

test('a proposal without its limits, or with a change that Zernio cannot replay, is an error to fix', () => {
  const problem = (patch: Record<string, unknown>) => checkRuleProposal({ ...alert(), change: { ...change(), ...patch } })
  assert.match(problem({ cooldown: undefined })!, /^change\.cooldown: /)
  assert.match(problem({ maxChangesPerDay: undefined })!, /^change\.maxChangesPerDay: /)
  assert.match(problem({ cooldown: '12h' })!, /at least 1d/)
  assert.match(checkRuleProposal({ ...alert(), every: '7d', change: change() })!, /at least as long/)
  assert.match(problem({ step: { ...change().step, limit: undefined } })!, /^change\.step\.limit: /)
  assert.match(problem({ step: { ...change().step, percent: 95 } })!, /at most 90/)
  assert.match(checkRuleProposal({ ...alert(), level: 'keyword', change: change() })!, /only sends alerts/)
  const result = proposeRule({ ...alert(), conditions: [] })
  assert.equal(result.isError, true)
  assert.match(textOf(result), /fix it and call again/)
})
