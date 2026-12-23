// Each kind's params, result schema and input cap, and the result schema as the model gets it (`forModel`), held to the
// SHA-256 of their JSON as apps/server/src/schema.ts built them before this package held them: the self-hosted agent and
// the cloud give the model, and check, the same schema. A deliberate change: put the new hash here with it.

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { fitJobResult, forModel, JOB_KINDS } from '../src/index.ts'

const SCHEMA_HASHES: Record<string, string> = {
  'hourly-triage': '3dd903ba1e8531eb1c82cc4f6881d39e2bda6871c07879ea75f320d2b74dda9b',
  'daily-review': 'acc3fa4111d1a22332c257eb83823259c8e593f624a9a3e31e688e58306ac5d5',
  'weekly-review': '08edad633bd07ac8c713952db56e78e3c0c15d319e503bd7ef8dd686eed5e6af',
  'keyword-audit': 'a9731ef03a7db8cd745cc49fe8c19ae6c56298e6b56567029927f2688978d7b7',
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
