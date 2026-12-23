// render_chart and propose_rule on the agent service: the tools themselves are tested in packages/chat-tools.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CHART_SERVER } from '../src/charts.ts'
import { findConnectorViolation } from '../src/guard.ts'
import { MADISON_TOOLS } from '../src/tools.ts'

test('connector guard accepts the chart server', () => {
  assert.equal(
    findConnectorViolation([{ name: CHART_SERVER }, { name: 'ads' }], ['mcp__madison__render_chart'], ['ads', CHART_SERVER]),
    null,
  )
  assert.match(findConnectorViolation([{ name: CHART_SERVER }], [], ['ads'])!, /madison/)
})

test('render_chart and propose_rule need no approval: they only validate', () => {
  for (const name of ['mcp__madison__render_chart', 'mcp__madison__propose_rule']) assert.ok(MADISON_TOOLS.includes(name))
})
