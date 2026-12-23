import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk'
import { inputProblem } from '@madison/chat-tools'
import { agentActionTools } from '../src/agent-actions.ts'

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value !== null && typeof value === 'object') {
    const r = value as Record<string, unknown>
    return Object.fromEntries(
      Object.keys(r)
        .sort()
        .filter((k) => r[k] !== undefined)
        .map((k) => [k, canonical(r[k])]),
    )
  }
  return value
}
const same = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))

// The write hook gives a card only for input the MCP server's own parse leaves unchanged: the tool posts the parsed
// input, and the web app runs the write only if it hashes the same as the card's. Uses the SDK's internals on purpose,
// so an SDK upgrade that parses differently fails here.
test('the write hook agrees with the MCP server parse on which inputs stay unchanged', async () => {
  const tools = agentActionTools({ sessionId: 's', store: {} as never, target: null })
  const server = createSdkMcpServer({ name: 'madison', tools }) as any
  const inst = server.instance
  const cases: [string, unknown][] = [
    ['edit_alert', { alertId: 'c', action: 'clear' }],
    ['edit_alert', { alertId: 'c', action: 'clear', extra: 1 }],
    ['edit_alert', { alertId: 'c', action: 'feedback', feedback: 'agree', note: 'x' }],
    ['edit_routine', { routineId: 'b', scope: null, schedule: null }],
    ['edit_routine', { routineId: 'b', scope: { accounts: ['1'], campaigns: [{ customerId: '1', campaignId: '2', name: 'n', x: 1 }] } }],
    ['edit_routine', { routineId: 'b', scope: { dates: { preset: 'yesterday' } } }],
    ['edit_routine', { routineId: 'b', scope: { dates: { from: '2026-01-01', to: '2026-01-02' } } }],
    ['edit_routine', { routineId: 'b', scope: { dates: { preset: 'bogus', from: '2026-01-01', to: '2026-01-02' } } }],
    ['edit_routine', { routineId: 'b', schedule: { every: 'week', weekdays: [1, 3], hour: 9, minute: 0, timeZone: 'Europe/Madrid' } }],
    ['edit_routine', { routineId: 'b', schedule: { every: 'day', hour: 9, timeZone: 'UTC', extra: true } }],
    ['create_routine', { name: 'A', prompt: 'p' }],
    ['create_routine', { name: 'A', prompt: 'p', scope: null, schedule: null, thread: 'same', enabled: false }],
    ['create_routine', { name: 'A', prompt: 'p', schedule: { every: 'day', hour: 9, timeZone: 'UTC' } }],
    ['launch_chat', { message: 'Audit the brand campaign' }],
    ['launch_chat', { message: 'Audit', title: 'Brand audit', permissionMode: 'plan' }],
    ['launch_chat', { message: 'Audit', permissionMode: 'bypassPermissions' }],
    ['launch_chat', { message: ' ', title: ' ' }],
    ['delete_chat', { sessionId: 'a'.repeat(24) }],
    ['delete_chat', { sessionId: 'a' }],
    ['delete_chat', { sessionId: 'a'.repeat(24), permanent: true }],
    ['delete_routine', { routineId: 'b'.repeat(24), name: 'Weekly check' }],
    ['delete_routine', { routineId: 'b'.repeat(24) }],
    ['delete_alert', { alertId: 'c'.repeat(24) }],
  ]
  for (const [name, input] of cases) {
    const full = `${name}`
    const reg = inst._registeredTools[full]
    let parsed: unknown,
      err: unknown = null
    try {
      parsed = await inst.validateToolInput(reg, input, full)
    } catch (e) {
      err = e
    }
    const problem = inputProblem(name as never, input)
    const mcpOk = !err && same(parsed, input)
    assert.equal(problem === null, mcpOk, `${name} ${JSON.stringify(input)}`)
  }
})
