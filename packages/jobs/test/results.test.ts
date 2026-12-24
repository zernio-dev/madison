// Each kind's params, result schema and input cap, and the result schema as the model gets it (`forModel`), held to the
// SHA-256 of their JSON as apps/server/src/schema.ts built them before this package held them: the self-hosted agent and
// the cloud give the model, and check, the same schema. A deliberate change: put the new hash here with it.

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { fitJobResult, forModel, JOB_KINDS } from '../src/index.ts'

const SCHEMA_HASHES: Record<string, string> = {
  'hourly-triage': '3acf067e717b0b8f833e9fd5dd86a0850701be09c1ebd86a664adb6e89a889ae',
  'daily-review': '79f9fb9213a0c3cf4d8b633836134d901d9b407232e98810dde585c7894523ed',
  'weekly-review': '2f1681d25782424e3b7802bae19a727929acb0d646ce904ccaa43562eebe9e20',
  'keyword-audit': 'a74eee7c076f2ecd54150accfd57152ca81bb58687c7afac8b721a4bc29dd76c',
}

test("every kind's schemas are the same as the agent service built them", () => {
  assert.deepEqual(Object.keys(JOB_KINDS).sort(), Object.keys(SCHEMA_HASHES).sort())
  for (const [kind, def] of Object.entries(JOB_KINDS)) {
    const json = JSON.stringify({ def, forModel: forModel(def.result) })
    assert.equal(createHash('sha256').update(json).digest('hex'), SCHEMA_HASHES[kind], `the schemas of ${kind} changed`)
  }
})

test('a result is cut to the limits of its schema, and says what was cut', () => {
  const { result, trimmed } = fitJobResult('hourly-triage', { summary: 'word '.repeat(200), findings: [], feedItems: [], notes: [] })
  const summary = (result as { summary: string }).summary
  assert.ok(summary.length <= 600 && summary.endsWith('…'))
  assert.deepEqual(trimmed, ['/summary (1000 > 600 chars)'])
  assert.deepEqual(fitJobResult('no-such-kind', { a: 1 }), { result: { a: 1 }, trimmed: [] })
})

test('a report keeps its other parts when the model names a campaign or findings that it cannot have', () => {
  const item = { kind: 'weekly', campaignId: 'c1', findingIds: ['f1', 'f2'], title: 'A week', actions: [], importance: 'normal' }
  const weekly = fitJobResult('weekly-review', { feedItem: item, notes: [] })
  assert.deepEqual(weekly.result, { feedItem: { ...item, campaignId: null, findingIds: [] }, notes: [] })
  assert.deepEqual(weekly.trimmed, ['/feedItem/campaignId (only null)', '/feedItem/findingIds (2 > 0 items)'])
  // The brief of the daily report is one item of a list, beside alerts that keep their campaign.
  const alert = { kind: 'alert', campaignId: 'c1', findingIds: ['f1'], title: 'An alert' }
  const daily = fitJobResult('daily-review', { feedItems: [{ ...item, kind: 'brief' }, alert] })
  assert.deepEqual(daily.result, { feedItems: [{ ...item, kind: 'brief', campaignId: null, findingIds: [] }, alert] })
  assert.deepEqual(fitJobResult('weekly-review', { feedItem: { ...item, campaignId: null, findingIds: [] } }).trimmed, [])
})
