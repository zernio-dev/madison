import assert from 'node:assert/strict'
import { test } from 'node:test'
import { messageTokens } from '../src/tokens.ts'

test('the names of a message come with and without the punctuation after them', () => {
  assert.deepEqual(messageTokens('Use /ad-copy with @products/shoes, and @knowledge/a.b.md.'), {
    commands: ['ad-copy'],
    references: [
      { raw: 'products/shoes', bare: 'products/shoes' },
      { raw: 'knowledge/a.b.md.', bare: 'knowledge/a.b.md' },
    ],
  })
})

test('a name with a long line of dots is read at once', () => {
  const dots = '.'.repeat(300_000)
  const at = performance.now()
  assert.equal(messageTokens(`@a${dots}b`).references[0]!.bare.length, dots.length + 2)
  assert.equal(messageTokens(`@a${dots}`).references[0]!.bare, 'a')
  assert.ok(performance.now() - at < 1_000)
})
