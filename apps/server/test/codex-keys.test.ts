import assert from 'node:assert/strict'
import { test } from 'node:test'
import { accessDigest, CodexKeys, codexAccess, storedCodexKeys } from '../src/runtime/codex-keys.ts'

const OPENAI = `sk-${'a'.repeat(40)}`
const ENDPOINT_KEY = `gw-${'k'.repeat(24)}`
const GATEWAY = 'https://gateway.example/v1'
const none = { openai: null, endpoint: null }

test('the settings key wins, at the settings endpoint; the typed keys are then not used', () => {
  const stored = { openai: OPENAI, endpoint: { key: ENDPOINT_KEY, url: GATEWAY } }
  assert.deepEqual(codexAccess({ OPENAI_API_KEY: ' sk-env ' }, stored, GATEWAY), {
    login: { kind: 'apiKey', baseUrl: null },
    apiKey: 'sk-env',
    source: 'settings',
  })
  assert.deepEqual(codexAccess({ OPENAI_API_KEY: 'sk-env', OPENAI_BASE_URL: 'https://corp.example' }, stored, null).login, {
    kind: 'apiKey',
    baseUrl: 'https://corp.example',
  })
})

test('a chosen endpoint takes only the endpoint key stored for that address, never the OpenAI key', () => {
  const both = { openai: OPENAI, endpoint: { key: ENDPOINT_KEY, url: `${GATEWAY}/` } }
  assert.deepEqual(codexAccess({}, both, GATEWAY), {
    login: { kind: 'apiKey', baseUrl: `${GATEWAY}/` },
    apiKey: ENDPOINT_KEY,
    source: 'app',
  })
  // The key was stored for another address: no key goes to this one, and the OpenAI key does not either. Codex still
  // goes to the chosen endpoint, with no key (each turn fails), never to OpenAI on the ChatGPT login.
  const elsewhere = { openai: OPENAI, endpoint: { key: ENDPOINT_KEY, url: 'https://other.example/v1' } }
  assert.deepEqual(codexAccess({}, elsewhere, GATEWAY), { login: { kind: 'apiKey', baseUrl: GATEWAY }, apiKey: null, source: null })
  assert.deepEqual(codexAccess({}, none, GATEWAY), { login: { kind: 'apiKey', baseUrl: GATEWAY }, apiKey: null, source: null })
  // OPENAI_BASE_URL in the settings is the endpoint, also over the page's.
  assert.deepEqual(codexAccess({ OPENAI_BASE_URL: 'https://corp.example' }, both, GATEWAY).apiKey, null)
  assert.equal(codexAccess({ OPENAI_BASE_URL: GATEWAY }, both, null).apiKey, ENDPOINT_KEY)
})

test('with no endpoint, the typed OpenAI key at OpenAI; with none, the ChatGPT login', () => {
  assert.deepEqual(codexAccess({}, { openai: OPENAI, endpoint: null }, null), {
    login: { kind: 'apiKey', baseUrl: null },
    apiKey: OPENAI,
    source: 'app',
  })
  assert.deepEqual(codexAccess({}, none, null), { login: { kind: 'chatgpt' }, apiKey: null, source: null })
  // A stored endpoint key with no endpoint chosen is not used.
  assert.equal(codexAccess({}, { openai: null, endpoint: { key: ENDPOINT_KEY, url: GATEWAY } }, null).apiKey, null)
})

/** A web app that answers each key route with the given body (or a 404 that says it stores none). */
function webApp(answers: Record<string, unknown>) {
  const asked: { url: string; auth: string | null }[] = []
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    asked.push({ url, auth: new Headers(init?.headers).get('authorization') })
    const name = url.split('/').pop()!
    if (!(name in answers)) return new Response('This Madison stores no key', { status: 404 })
    return Response.json(answers[name])
  }) as typeof fetch
  return { fetchImpl, asked }
}

test('CodexKeys asks both routes with the callback token, and keeps the keys only in a checked form', async () => {
  const lines: string[] = []
  let changes = 0
  const app = webApp({ openai: { key: OPENAI }, endpoint: { key: ENDPOINT_KEY, url: GATEWAY } })
  const keys = new CodexKeys(
    { baseUrl: 'https://app.test', token: 'cb' } as never,
    (l) => lines.push(l),
    () => changes++,
    app.fetchImpl,
  )
  await keys.start(1000)
  keys.stop()
  assert.deepEqual(keys.stored(), { openai: OPENAI, endpoint: { key: ENDPOINT_KEY, url: GATEWAY } })
  assert.equal(changes, 2)
  assert.deepEqual(app.asked.map((a) => a.url).sort(), [
    'https://app.test/api/internal/madison/provider-key/endpoint',
    'https://app.test/api/internal/madison/provider-key/openai',
  ])
  assert.ok(app.asked.every((a) => a.auth === 'Bearer cb'))
  assert.ok(!lines.join('\n').includes(OPENAI) && !lines.join('\n').includes(ENDPOINT_KEY), 'no key in the log')

  // Wrong forms are no answer: an OpenAI key that is not one, an endpoint that is not https.
  const bad = webApp({ openai: { key: 'not a key' }, endpoint: { key: ENDPOINT_KEY, url: 'http://gateway.example' } })
  const kept = new CodexKeys(
    { baseUrl: 'https://app.test', token: 'cb' } as never,
    () => {},
    () => {},
    bad.fetchImpl,
  )
  await kept.start(1000)
  kept.stop()
  assert.deepEqual(kept.stored(), none)
})

test('storedCodexKeys asks nothing when the settings have a key or no web app is set', () => {
  assert.equal(
    storedCodexKeys(
      { OPENAI_API_KEY: 'sk-env' },
      { baseUrl: 'https://app.test', token: 'cb' } as never,
      () => {},
      () => {},
    ),
    null,
  )
  assert.equal(
    storedCodexKeys(
      {},
      null,
      () => {},
      () => {},
    ),
    null,
  )
  assert.ok(
    storedCodexKeys(
      {},
      { baseUrl: 'https://app.test', token: 'cb' } as never,
      () => {},
      () => {},
    ),
  )
})

test('CodexKeys.ask asks again now; a later answer in a wrong form keeps the held key; an endpoint key needs its https url', async () => {
  let answers: Record<string, unknown> = { openai: { key: OPENAI } }
  const fetchImpl = (async (url: string) => {
    const name = url.split('/').pop()!
    if (!(name in answers)) return new Response('This Madison stores no key', { status: 404 })
    return Response.json(answers[name])
  }) as typeof fetch
  let changes = 0
  const keys = new CodexKeys(
    { baseUrl: 'https://app.test', token: 'cb' } as never,
    () => {},
    () => changes++,
    fetchImpl,
  )
  await keys.start(1000)
  assert.equal(keys.stored().openai, OPENAI)
  // A wrong form is no answer: the key held stays.
  answers = { openai: { key: 'not a key' }, endpoint: { key: ENDPOINT_KEY } }
  assert.equal(await keys.ask(), false)
  assert.deepEqual(keys.stored(), { openai: OPENAI, endpoint: null })
  // A key removed in the page goes at once, not at the next poll.
  answers = { endpoint: { key: ENDPOINT_KEY, url: GATEWAY } }
  assert.equal(await keys.ask(), true)
  assert.deepEqual(keys.stored(), { openai: null, endpoint: { key: ENDPOINT_KEY, url: GATEWAY } })
  assert.equal(changes, 3)
  keys.stop()
})

test('accessDigest: one id for one access, another when the login, the address or the key changes; never the key', () => {
  const key = 'sk-' + 'a'.repeat(40)
  const typed = { login: { kind: 'apiKey' as const, baseUrl: null }, apiKey: key, source: 'app' as const }
  const id = accessDigest(typed)
  assert.equal(accessDigest({ ...typed }), id)
  assert.match(id, /^[0-9a-f]{64}$/)
  assert.ok(!id.includes(key))
  assert.notEqual(accessDigest({ ...typed, apiKey: 'sk-' + 'b'.repeat(40) }), id)
  assert.notEqual(accessDigest({ ...typed, login: { kind: 'apiKey', baseUrl: 'https://gw.example/v1' } }), id)
  assert.notEqual(accessDigest({ login: { kind: 'chatgpt' }, apiKey: null, source: null }), id)
})
