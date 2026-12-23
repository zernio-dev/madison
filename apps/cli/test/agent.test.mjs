import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { readProviderSecrets, readSecrets, readSetup, secretFromFile, signIn, withoutSecrets } from '../src/agent.mjs'
import { scratch } from './helpers.mjs'

// In parts, so that the secret scan does not take a made-up key for a real one.
const KEY = ['zk', 'test', '0123456789abcdef'].join('_')

test('a secret from a file is trimmed; a missing file, an empty one and one with spaces say what is wrong and never the value', (t) => {
  const dir = scratch(t)
  writeFileSync(join(dir, 'k'), `${KEY}\n`)
  writeFileSync(join(dir, 'two'), 'one two three four')
  writeFileSync(join(dir, 'empty'), '\n')
  assert.equal(secretFromFile(join(dir, 'k'), 'the Zernio key'), KEY)
  assert.throws(() => secretFromFile(join(dir, 'nope'), 'the Zernio key'), /cannot be read/)
  assert.throws(() => secretFromFile(join(dir, 'empty'), 'the Zernio key'), /one value/)
  assert.throws(
    () => secretFromFile(join(dir, 'two'), 'the Zernio key'),
    (e) => /one value/.test(e.message) && !e.message.includes('three'),
  )
  assert.throws(() => secretFromFile(dir, 'the Zernio key'), /cannot be read/)
})

test('the secrets come from a file first, then the environment', (t) => {
  const dir = scratch(t)
  writeFileSync(join(dir, 'k'), KEY)
  const env = {
    ZERNIO_API_KEY: 'from-the-environment',
    ANTHROPIC_API_KEY: 'key-from-env',
    CLAUDE_CODE_OAUTH_TOKEN: 'token-from-env',
    MADISON_COMPANY_NAME: 'Env Co',
  }
  assert.deepEqual(readSecrets({ zernioKeyFile: join(dir, 'k') }, env), {
    zernioKey: KEY,
    claudeApiKey: 'key-from-env',
    claudeToken: 'token-from-env',
    company: 'Env Co',
    provider: null,
    openaiKey: null,
    geminiKey: null,
  })
  const FILE_KEY = `${['sk', 'ant'].join('-')}-api03-key-from-a-file`
  writeFileSync(join(dir, 'a'), `${FILE_KEY}\n`)
  writeFileSync(join(dir, 'admin'), `${['sk', 'ant'].join('-')}-admin01-not-for-chats\n`)
  assert.throws(
    () => readSecrets({ claudeApiKeyFile: join(dir, 'admin'), claudeTokenFile: join(dir, 'a') }, {}),
    (e) => /does not hold an Anthropic API key/.test(e.message) && !e.message.includes('admin01'),
  )
  // A cut or badly copied key is refused as setup would refuse it, so setup cannot fall back to the token.
  for (const [name, bad] of [
    ['short', `${['sk', 'ant'].join('-')}-api03-abc`],
    ['dot', `${FILE_KEY}.`],
    ['quote', `${FILE_KEY}"`],
    ['19', `${['sk', 'ant'].join('-')}-api03-abcdef`],
  ]) {
    writeFileSync(join(dir, name), `${bad}\n`)
    assert.throws(
      () => readSecrets({ claudeApiKeyFile: join(dir, name) }, {}),
      (e) => /does not hold an Anthropic API key/.test(e.message) && !e.message.includes(bad),
      name,
    )
  }
  // The edge of the rule of scripts/setup: 20 characters pass, and so do - and _ after sk-ant-.
  for (const good of [`${['sk', 'ant'].join('-')}-api03-abcdefg`, `${['sk', 'ant'].join('-')}-api03-a_b-c_d-e_f`]) {
    writeFileSync(join(dir, 'good'), `${good}\n`)
    assert.equal(readSecrets({ claudeApiKeyFile: join(dir, 'good') }, {}).claudeApiKey, good)
  }
  writeFileSync(join(dir, 't'), 'token-from-a-file\n')
  // A Claude login in a file is the choice: neither Claude value of the environment counts then.
  assert.deepEqual(
    [
      readSecrets({ claudeApiKeyFile: join(dir, 'a') }, env).claudeApiKey,
      readSecrets({ claudeApiKeyFile: join(dir, 'a') }, env).claudeToken,
    ],
    [FILE_KEY, null],
  )
  assert.deepEqual(
    [readSecrets({ claudeTokenFile: join(dir, 't') }, env).claudeApiKey, readSecrets({ claudeTokenFile: join(dir, 't') }, env).claudeToken],
    [null, 'token-from-a-file'],
  )
  assert.deepEqual(readSecrets({ company: 'Flag Co' }, {}), {
    zernioKey: null,
    claudeApiKey: null,
    claudeToken: null,
    company: 'Flag Co',
    provider: null,
    openaiKey: null,
    geminiKey: null,
  })
  assert.throws(() => readSecrets({}, { ZERNIO_API_KEY: 'has spaces in it' }), /one value/)
})

test('a Claude value of the terminal goes to setup as it is, which decides by the provider; one in a file is checked here (ZERNIO-4989)', (t) => {
  const bad = { CLAUDE_CODE_OAUTH_TOKEN: 'not a token', ANTHROPIC_API_KEY: 'short' }
  // Setup reads the provider also from .env, which this program never reads: it leaves the value out on codex or gemini, or stops.
  for (const opts of [{}, { provider: 'claude' }, { provider: 'codex' }])
    assert.deepEqual([readSecrets(opts, bad).claudeApiKey, readSecrets(opts, bad).claudeToken], ['short', 'not a token'])
  const dir = scratch(t)
  writeFileSync(join(dir, 't'), 'not a token\n')
  assert.throws(() => readSecrets({ provider: 'gemini', claudeTokenFile: join(dir, 't') }, {}), /one value, with no spaces/)
})

test('compose gets none of the secrets', () => {
  const env = withoutSecrets({
    PATH: '/bin',
    ZERNIO_API_KEY: 'a',
    CLAUDE_CODE_OAUTH_TOKEN: 'b',
    ZERNIO_RULES_API_KEY: 'c',
    ZERNIO_STAFF_API_KEY: 'd',
    ANTHROPIC_API_KEY: 'e',
  })
  assert.deepEqual(env, { PATH: '/bin' })
  assert.equal(withoutSecrets({ CLAUDE_CODE_OAUTH_TOKEN: 'b' }, ['CLAUDE_CODE_OAUTH_TOKEN']).CLAUDE_CODE_OAUTH_TOKEN, 'b')
})

const answer = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers })

test('login: waits for the web app, posts the key once, and gives the cookie', async () => {
  const seen = []
  let tries = 0
  const fetch = async (url, init = {}) => {
    seen.push([init.method ?? 'GET', String(url)])
    if (String(url).endsWith('3456')) {
      if (++tries < 3) throw new Error('refused')
      return answer(200, {})
    }
    assert.equal(JSON.parse(init.body).key, KEY)
    return answer(200, {}, { 'set-cookie': 'session=abc; Path=/; HttpOnly' })
  }
  const r = await signIn({ fetch, url: 'http://127.0.0.1:3456', key: KEY, wait: async () => {} })
  assert.deepEqual(r, { ok: true, cookie: 'session=abc' })
  assert.equal(seen.filter(([m]) => m === 'POST').length, 1)
})

test('login: a wrong key, and a web app that does not answer, give one message with no key in it', async () => {
  const wrong = await signIn({
    fetch: async (url) => (String(url).includes('/api/') ? answer(401, { message: `That key is not right: ${KEY}` }) : answer(200, {})),
    url: 'http://x',
    key: KEY,
    wait: async () => {},
  })
  assert.equal(wrong.ok, false)
  assert.match(wrong.message, /401/)
  assert.ok(!wrong.message.includes(KEY))
  const down = await signIn({
    fetch: async () => {
      throw new Error('refused')
    },
    url: 'http://x',
    key: KEY,
    wait: async () => {},
  })
  assert.match(down.message, /does not answer/)
})

test('the set-up state: the answer, or null', async () => {
  assert.deepEqual(await readSetup({ fetch: async () => answer(200, { claude: { state: 'ok' } }), url: 'http://x', cookie: 'c' }), {
    claude: { state: 'ok' },
  })
  assert.equal(await readSetup({ fetch: async () => answer(401, {}), url: 'http://x', cookie: 'c' }), null)
})

test('the model provider and its key: a file first, then the environment, and a file of another form stops', (t) => {
  const dir = scratch(t)
  // In parts, so that the secret scan does not take a made-up key for a real one.
  const OPENAI = ['sk', 'proj', 'key-from-a-file-abcdefghijklmnop'].join('-')
  writeFileSync(join(dir, 'openai'), `${OPENAI}\n`)
  writeFileSync(join(dir, 'wrong'), 'not-a-key\n')
  const env = {
    MADISON_PROVIDER: 'claude',
    OPENAI_API_KEY: 'sk-from-env-abcdefghijklmnop',
    GEMINI_API_KEY: 'gemini-from-env-abcdefghijklmnopqrstu',
  }
  // The keys go to scripts/setup, which uses each only for its own provider (it knows the provider of .env too): the OpenAI key for
  // codex, the Gemini key for gemini. With --yes the CLI passes on only these, so GEMINI_API_KEY must be one (ZERNIO-4989).
  assert.deepEqual(readProviderSecrets({}, env), {
    provider: 'claude',
    openaiKey: 'sk-from-env-abcdefghijklmnop',
    geminiKey: 'gemini-from-env-abcdefghijklmnopqrstu',
  })
  // A shell's key of another form is no error here: setup does not use a key of another provider.
  assert.equal(readProviderSecrets({}, { OPENAI_API_KEY: 'two words' }).openaiKey, 'two words')
  assert.deepEqual(readProviderSecrets({ provider: 'codex', openaiApiKeyFile: join(dir, 'openai') }, env), {
    provider: 'codex',
    openaiKey: OPENAI,
    geminiKey: 'gemini-from-env-abcdefghijklmnopqrstu',
  })
  assert.throws(
    () => readProviderSecrets({ openaiApiKeyFile: join(dir, 'wrong') }, {}),
    (err) => !String(err.message).includes('not-a-key'),
  )
  assert.deepEqual(
    Object.keys(
      withoutSecrets({
        OPENAI_API_KEY: 'x',
        GEMINI_API_KEY: 'y',
        OPENAI_BASE_URL: 'https://gw.example.com/v1',
        CODEX_MODEL: 'm',
        GEMINI_MODEL: 'm',
        GOOGLE_GEMINI_BASE_URL: 'https://g.example.com',
        HOME: '/h',
      }),
    ),
    ['HOME'],
  )
})
