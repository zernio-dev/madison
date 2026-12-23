import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createApp } from '../src/app.ts'
import { anthropicKeyFor, loginSource, useAnthropicKey, useOwnLogin } from '../src/anthropic-key.ts'
import { storedAnthropicKey } from '../src/zernio-key.ts'
import type { Config } from '../src/config.ts'
import { childEnv } from '../src/guard.ts'
import { LoginWatch } from '../src/login.ts'

// In parts, so that the secret scan does not take a made-up key for a real one.
const PREFIX = ['sk', 'ant'].join('-')
const KEY = `${PREFIX}-api03-typed-in-the-page-0123456789`
const SETTING_KEY = `${PREFIX}-api03-from-the-settings-9876543210`
const SETTING_TOKEN = `${PREFIX}-oat01-from-the-settings-9876543210`
const target = { baseUrl: 'http://web:3000', token: 'callback-token' }

afterEach(() => {
  useAnthropicKey(null)
  useOwnLogin(false)
})

test('the key of the web app goes to the Claude Code environment, and nowhere else', () => {
  useAnthropicKey(KEY)
  assert.equal(childEnv({}).ANTHROPIC_API_KEY, KEY)
  assert.ok(!JSON.stringify(process.env).includes(KEY), 'not in the environment of this service')
  assert.equal(loginSource({}), 'app')
  useAnthropicKey(null)
  assert.equal(childEnv({}).ANTHROPIC_API_KEY, undefined)
  assert.equal(loginSource({}), null)
})

test('a Claude login of this service’s settings wins, whatever its kind; an empty setting is none', () => {
  useAnthropicKey(KEY)
  assert.equal(childEnv({ ANTHROPIC_API_KEY: SETTING_KEY }).ANTHROPIC_API_KEY, SETTING_KEY)
  // A token of a subscription in .env: the typed key is not given, or Claude Code would use it in place of the token.
  const withToken = childEnv({ CLAUDE_CODE_OAUTH_TOKEN: SETTING_TOKEN })
  assert.deepEqual([withToken.ANTHROPIC_API_KEY, withToken.CLAUDE_CODE_OAUTH_TOKEN], [undefined, SETTING_TOKEN])
  for (const cloud of ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']) {
    assert.equal(childEnv({ [cloud]: '1' }).ANTHROPIC_API_KEY, undefined, cloud)
    assert.equal(loginSource({ [cloud]: '1' }), 'settings', cloud)
    assert.equal(anthropicKeyFor({ [cloud]: '0' }), KEY, `${cloud}=0 is off`)
  }
  assert.equal(loginSource({ ANTHROPIC_API_KEY: SETTING_KEY }), 'settings')
  // The token of a gateway: the typed key must not go to it.
  assert.equal(childEnv({ ANTHROPIC_AUTH_TOKEN: 'gateway-token' }).ANTHROPIC_API_KEY, undefined)
  assert.equal(loginSource({ CLAUDE_CODE_OAUTH_TOKEN: SETTING_TOKEN }), 'settings')
  assert.equal(anthropicKeyFor({ ANTHROPIC_API_KEY: '  ', CLAUDE_CODE_OAUTH_TOKEN: '' }), KEY)
  assert.equal(childEnv({ ANTHROPIC_API_KEY: '' }).ANTHROPIC_API_KEY, KEY)
})

test('it is asked for at its own route with the callback token, and each change renews the chats, the same key does not', async (t) => {
  let key: string | null = KEY
  const asked: { url: string; auth: string | null }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    asked.push({ url, auth: new Headers(init.headers).get('authorization') })
    return Response.json({ key })
  })
  const logged: string[] = []
  let changes = 0
  const stored = storedAnthropicKey(
    { callbackApps: { madison: target } },
    (line) => logged.push(line),
    () => changes++,
    {},
  )!
  await stored.ask()
  await stored.ask()
  assert.deepEqual(asked[0], { url: 'http://web:3000/api/internal/madison/anthropic-key', auth: 'Bearer callback-token' })
  assert.deepEqual([changes, anthropicKeyFor({})], [1, KEY])
  // Any kind of key that the web app took.
  key = `${PREFIX}-usr-second-key-0123456789`
  await stored.ask()
  assert.equal(changes, 2)
  // Removed in Settings: the key is gone at once.
  key = null
  await stored.ask()
  assert.deepEqual([changes, anthropicKeyFor({})], [3, undefined])
  stored.stop()
  assert.ok(!logged.join('\n').includes('sk-ant'), 'never in the log')
  assert.ok(logged.some((line) => line.startsWith('anthropic key:')))
})

test('a bad answer keeps the key, and its log line has no piece of the answer', async (t) => {
  useAnthropicKey(KEY)
  const logged: string[] = []
  t.mock.method(globalThis, 'fetch', async () => new Response(`{"key": "${KEY}`))
  const stored = storedAnthropicKey(
    { callbackApps: { madison: target } },
    (line) => logged.push(line),
    () => {},
    {},
  )!
  assert.equal(await stored.ask(), false)
  stored.stop()
  assert.equal(anthropicKeyFor({}), KEY)
  assert.ok(!logged.join('\n').includes(KEY))
})

test('a web app that says in its own words that it stores none: no failure, no change; another 404 is no answer and the key stays', async (t) => {
  let body: () => Response = () => Response.json({ key: KEY })
  t.mock.method(globalThis, 'fetch', async () => body())
  let changes = 0
  const stored = storedAnthropicKey(
    { callbackApps: { madison: target } },
    () => {},
    () => changes++,
    {},
  )!
  await stored.ask()
  assert.deepEqual([changes, anthropicKeyFor({})], [1, KEY])
  for (const bare of [
    () => new Response('not found', { status: 404 }),
    () => new Response('{}', { status: 404 }),
    () => Response.json({ error: { code: 'not_found', message: 'no such route' } }, { status: 404 }),
  ]) {
    body = bare
    assert.equal(await stored.ask(), false)
    assert.deepEqual([changes, anthropicKeyFor({})], [1, KEY])
  }
  body = () => Response.json({ error: { code: 'resource_not_found', message: 'This Madison stores no key' } }, { status: 404 })
  assert.equal(await stored.ask(), true)
  assert.deepEqual([changes, anthropicKeyFor({})], [2, undefined])
  stored.stop()
})

test('an answer that is not the form of an API key is refused: it never gets into an environment, and the log has no piece of it', async (t) => {
  const logged: string[] = []
  let answer = KEY
  t.mock.method(globalThis, 'fetch', async () => Response.json({ key: answer }))
  const stored = storedAnthropicKey(
    { callbackApps: { madison: target } },
    (line) => logged.push(line),
    () => {},
    {},
  )!
  assert.equal(await stored.ask(), true)
  for (const bad of [
    `${PREFIX}-oat01-a-token-of-a-subscription-0123456789`,
    `${KEY}\nCLAUDE_CODE_USE_BEDROCK=1`,
    `${KEY}\0`,
    `${PREFIX}-api03-has a space-0123456789`,
  ]) {
    answer = bad
    assert.equal(await stored.ask(), false)
    assert.equal(anthropicKeyFor({}), KEY, 'the key before stays')
  }
  stored.stop()
  assert.ok(!logged.join('\n').includes('CLAUDE_CODE_USE_BEDROCK'))
})

test('a login in the settings, a user with a login of its own, or no web app: it is not asked for', () => {
  const cfg = { callbackApps: { madison: target } }
  for (const env of [{ ANTHROPIC_API_KEY: SETTING_KEY }, { CLAUDE_CODE_OAUTH_TOKEN: SETTING_TOKEN }, { CLAUDE_CODE_USE_BEDROCK: '1' }])
    assert.equal(
      storedAnthropicKey(
        cfg,
        () => {},
        () => {},
        env,
      ),
      null,
    )
  assert.equal(
    storedAnthropicKey(
      { callbackApps: {} },
      () => {},
      () => {},
      {},
    ),
    null,
  )
  assert.equal(
    storedAnthropicKey(
      { ...cfg, agentUser: { login: 'own' } },
      () => {},
      () => {},
      {},
    ),
    null,
  )
  assert.equal(loginSource({}), 'settings', 'the own login of the user is a setting, and wins')
  assert.ok(
    storedAnthropicKey(
      { ...cfg, agentUser: { login: 'service' } },
      () => {},
      () => {},
      {},
    ),
  )
  assert.equal(loginSource({}), null)
})

test('the login report says where the login comes from, never what it is, and the route of the change asks the web app', async (t) => {
  const login = new LoginWatch({ status: async () => ({ state: 'out' }) as never, prove: async () => 'works', log: () => {} })
  const asks: number[] = []
  const app = createApp({
    store: {} as never,
    manager: { liveCount: 0, queuedTurns: 0 } as never,
    jobs: {} as never,
    cfg: { token: 't'.repeat(32) } as unknown as Config,
    version: 'test',
    log: () => {},
    titles: {} as never,
    login,
    anthropicKey: { ask: async () => (asks.push(1), true) },
  })
  t.after(() => login.stop())
  useAnthropicKey(KEY)
  const health = await (await app.request('/health')).text()
  assert.match(health, /"loginSource":"app"/)
  assert.ok(!health.includes(KEY))
  const denied = await app.request('/anthropic-key/changed', { method: 'POST' })
  assert.equal(denied.status, 401)
  assert.deepEqual(asks, [])
  const answer = await app.request('/anthropic-key/changed', { method: 'POST', headers: { authorization: `Bearer ${'t'.repeat(32)}` } })
  assert.deepEqual(await answer.json(), { ok: true, taken: true })
  assert.deepEqual(asks, [1])
})

test('with a login in the settings, or no web app, the route does not exist', async () => {
  const app = createApp({
    store: {} as never,
    manager: { liveCount: 0, queuedTurns: 0 } as never,
    jobs: {} as never,
    cfg: { token: 't'.repeat(32) } as unknown as Config,
    version: 'test',
    log: () => {},
    titles: {} as never,
  })
  const answer = await app.request('/anthropic-key/changed', { method: 'POST', headers: { authorization: `Bearer ${'t'.repeat(32)}` } })
  assert.equal(answer.status, 404)
})
