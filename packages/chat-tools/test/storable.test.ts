import assert from 'node:assert/strict'
import { test } from 'node:test'
import { storable, storableJson } from '../src/index.ts'

test('a NUL and half of an emoji are replaced, in a text, a key and a list', () => {
  const cut = 'Sold out \ud83d\ude00'.slice(0, -1)
  assert.deepEqual(storable({ text: cut, 'a\0key': ['\0', '\ude00 late', { '\ud83d': 1 }] }), {
    text: 'Sold out \ufffd',
    'a\ufffdkey': ['\ufffd', '\ufffd late', { '\ufffd': 1 }],
  })
})

test('every other text stays as it is', () => {
  const value = {
    text: 'Sold out \ud83d\ude00 \\u0000 \\ud83d \\\\u0000 C:\\temp\\ "x"\n\t\u0001\ufffd',
    list: [1.5, true, null, '', 'ñ 漢字'],
    'key \\u0000': {},
  }
  assert.deepEqual(storable(value), value)
  assert.equal(storableJson(value), JSON.stringify(value))
  // A real NUL after a backslash is still a NUL.
  assert.equal(storable('\\\0'), '\\\ufffd')
})
