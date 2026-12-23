import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { assertConfig, CheckUnavailable, checkConfig, ConfigError } from '../src/index.ts'

const ROOT = join(import.meta.dirname, '..', '..', '..')
// A made-up secret, long enough for every rule.
const SECRET = 'q7Zx'.repeat(16)
const problem = (problems: { name: string }[]) => problems.map(({ name }) => name).sort()

test('the agent service needs only its token, as before', () => {
  assert.deepEqual(problem(checkConfig('server', {})), ['MADISON_AGENT_TOKEN'])
  assert.deepEqual(problem(checkConfig('server', { MADISON_AGENT_TOKEN: 'short' })), ['MADISON_AGENT_TOKEN'])
  assert.deepEqual(checkConfig('server', { MADISON_AGENT_TOKEN: 'x'.repeat(24) }), [])
})

test('variables that the schema does not know do not matter', () => {
  assert.deepEqual(checkConfig('server', { MADISON_AGENT_TOKEN: SECRET, SOME_OTHER_THING: 'x', MCP_NEW_THING_TOKEN: 'y' }), [])
})

test('the agent service names each wrong setting, and no message holds a value', () => {
  const wrong = {
    MADISON_AGENT_TOKEN: SECRET,
    PORT: 'not-a-port',
    MADISON_AGENT_HOST: '10.0.0.1',
    AGENT_MCP_PROXY: 'maybe',
    MAX_LIVE_SESSIONS: '-3',
  }
  const problems = checkConfig('server', wrong)
  assert.deepEqual(problem(problems), ['AGENT_MCP_PROXY', 'MADISON_AGENT_HOST', 'MAX_LIVE_SESSIONS', 'PORT'])
  const text = JSON.stringify(problems)
  for (const value of Object.values(wrong)) assert.ok(!text.includes(value), `a message holds ${value}`)
})

test('a sensitive value is not in the error, also when it is wrong', () => {
  const secret = 'not-hex-'.repeat(8)
  const problems = checkConfig('scheduler', { DATABASE_URL: `mysql://user:${secret}@host/db`, MADISON_SECRET_KEY: secret })
  assert.deepEqual(problem(problems), ['DATABASE_URL', 'MADISON_SECRET_KEY'])
  assert.ok(!JSON.stringify(problems).includes(secret))
  assert.throws(
    () => assertConfig('scheduler', { MADISON_AUTH: 'local', DATABASE_URL: `mysql://user:${secret}@host/db` }),
    (error: Error) => error instanceof ConfigError && error.message.includes('DATABASE_URL') && !error.message.includes(secret),
  )
})

test('the web app needs a database and a secret, and the OAuth client unless sign-in is local', () => {
  const base = { DATABASE_URL: 'postgres://madison:pw@postgres:5432/madison', BETTER_AUTH_SECRET: SECRET }
  assert.deepEqual(problem(checkConfig('web', {})), [
    'BETTER_AUTH_SECRET',
    'DATABASE_URL',
    'ZERNIO_OAUTH_CLIENT_ID',
    'ZERNIO_OAUTH_CLIENT_SECRET',
  ])
  assert.deepEqual(problem(checkConfig('web', base)), ['ZERNIO_OAUTH_CLIENT_ID', 'ZERNIO_OAUTH_CLIENT_SECRET'])
  assert.deepEqual(checkConfig('web', { ...base, MADISON_AUTH: 'local' }), [])
  assert.deepEqual(problem(checkConfig('web', { ...base, MADISON_AUTH: 'local', BETTER_AUTH_SECRET: 'short' })), ['BETTER_AUTH_SECRET'])
})

test('a short secret, a padded word and a fraction: what the code accepts passes, and what it cannot use fails', () => {
  const token = { MADISON_AGENT_TOKEN: SECRET }
  // varlock cannot hide a value of one or two characters in a log, and says so: the code does not mind.
  assert.deepEqual(checkConfig('server', { ...token, ZERNIO_API_KEY: 'k', MADISON_APP_CALLBACK_TOKEN: '{}' }), [])
  assert.deepEqual(
    checkConfig('web', {
      DATABASE_URL: 'postgres://u:p@h/d',
      BETTER_AUTH_SECRET: SECRET,
      MADISON_AUTH: 'local',
      MADISON_AGENT_HEADERS: '{}',
    }),
    [],
  )
  // apps/server/src/config.ts trims these two, and runtime/codex-env.ts MADISON_PROVIDER.
  assert.deepEqual(
    checkConfig('server', { ...token, MADISON_AGENT_HOST: ' 0.0.0.0 ', AGENT_MCP_PROXY: ' on', MADISON_PROVIDER: ' codex\n' }),
    [],
  )
  // The kind of install: self-hosted, cloud or empty (packages/core/madison/install-mode.ts trims it too); any other word stops the app.
  for (const mode of ['', 'self-hosted', 'cloud', ' cloud\n'])
    assert.deepEqual(checkConfig('scheduler', { DATABASE_URL: 'postgres://u:p@h/d', MADISON_MODE: mode }), [], JSON.stringify(mode))
  assert.deepEqual(problem(checkConfig('scheduler', { DATABASE_URL: 'postgres://u:p@h/d', MADISON_MODE: 'Cloud' })), ['MADISON_MODE'])
  // The runtime's name is exact, in the check as in the code.
  assert.deepEqual(problem(checkConfig('server', { ...token, MADISON_PROVIDER: 'Codex' })), ['MADISON_PROVIDER'])
  // seal.ts trims the key (a newline from a secret file). The Postgres driver cannot use an address with a space around it.
  const database = { DATABASE_URL: 'postgres://u:p@h/d' }
  assert.deepEqual(checkConfig('scheduler', { ...database, MADISON_SECRET_KEY: `${'ab12'.repeat(16)}\n` }), [])
  assert.deepEqual(problem(checkConfig('scheduler', { DATABASE_URL: ' postgres://u:p@h/d' })), ['DATABASE_URL'])
  // A space at the end or in the path is as unusable as one at the start (a %20 is fine).
  for (const url of ['postgres://u:p@h/d ', 'postgres://u:p@h/my db', 'postgres://u:p@h/d\n'])
    assert.deepEqual(problem(checkConfig('scheduler', { DATABASE_URL: url })), ['DATABASE_URL'], JSON.stringify(url))
  assert.deepEqual(checkConfig('scheduler', { DATABASE_URL: 'postgres://u:p@h/my%20db' }), [])
  // The web app does not trim MADISON_AUTH: ' local' is not local, so the OAuth client is needed.
  assert.deepEqual(
    problem(checkConfig('web', { DATABASE_URL: 'postgres://u:p@h/d', BETTER_AUTH_SECRET: SECRET, MADISON_AUTH: ' local' })),
    ['ZERNIO_OAUTH_CLIENT_ID', 'ZERNIO_OAUTH_CLIENT_SECRET'],
  )
  assert.deepEqual(problem(checkConfig('server', { ...token, MAX_LIVE_SESSIONS: '1.5', PORT: '80.5' })), ['MAX_LIVE_SESSIONS', 'PORT'])
  assert.deepEqual(problem(checkConfig('compose', { MADISON_PORT: '3000.5' })).includes('MADISON_PORT'), true)
})

test('an app does not check what only another app reads', () => {
  // The web app's own variables are wrong here, and the agent service does not read them.
  assert.deepEqual(
    checkConfig('server', {
      MADISON_AGENT_TOKEN: SECRET,
      BETTER_AUTH_URL: 'not a url',
      MADISON_SCHEDULER_PORT: 'x',
      DATABASE_URL: 'mysql://x',
    }),
    [],
  )
})

test('the scheduler needs only a database', () => {
  assert.deepEqual(problem(checkConfig('scheduler', {})), ['DATABASE_URL'])
  assert.deepEqual(checkConfig('scheduler', { DATABASE_URL: 'postgresql://madison:pw@db/madison' }), [])
})

test('an empty value counts as not set, as in compose.yaml', () => {
  assert.deepEqual(
    checkConfig('scheduler', {
      DATABASE_URL: 'postgres://madison:pw@db/madison',
      MADISON_SECRET_KEY: '',
      ZERNIO_API_KEY: '',
      CRON_SECRET: '',
    }),
    [],
  )
})

test('the .env of a Docker install needs the database password and the five secrets', () => {
  assert.deepEqual(problem(checkConfig('compose', {})), [
    'BETTER_AUTH_SECRET',
    'CRON_SECRET',
    'MADISON_AGENT_CALLBACK_TOKEN',
    'MADISON_AGENT_TOKEN',
    'MADISON_POSTGRES_PASSWORD',
    'MADISON_SECRET_KEY',
  ])
  const hex = 'ab12'.repeat(16)
  const env = {
    MADISON_AGENT_TOKEN: hex,
    MADISON_AGENT_CALLBACK_TOKEN: hex,
    BETTER_AUTH_SECRET: hex,
    MADISON_POSTGRES_PASSWORD: hex,
    MADISON_SECRET_KEY: hex,
    CRON_SECRET: hex,
    MADISON_PORT: '3100',
    MADISON_POSTGRES_PORT: '5433',
    MADISON_UID: '1001',
    COMPOSE_FILE: 'compose.yaml:compose.build.yaml',
  }
  assert.deepEqual(checkConfig('compose', env), [])
  assert.deepEqual(problem(checkConfig('compose', { ...env, MADISON_PORT: '0', MADISON_UID: 'me', MADISON_SECRET_KEY: 'zz' })), [
    'MADISON_PORT',
    'MADISON_SECRET_KEY',
    'MADISON_UID',
  ])
})

test('only the given settings count, not those of this process', () => {
  process.env.MADISON_AGENT_TOKEN = SECRET
  try {
    assert.deepEqual(problem(checkConfig('server', {})), ['MADISON_AGENT_TOKEN'])
    assert.deepEqual(checkConfig('server'), [])
  } finally {
    delete process.env.MADISON_AGENT_TOKEN
  }
})

test('when varlock cannot run, the app says so and starts', () => {
  const said: string[] = []
  const unavailable = () => {
    throw new CheckUnavailable('varlock is not installed')
  }
  assertConfig('server', { MADISON_AUTH: 'local' }, (line) => said.push(line), unavailable)
  assertConfig('server', {}, (line) => said.push(line), unavailable)
  assert.equal(said.length, 2)
  assert.match(said[0]!, /server were not checked: varlock is not installed/)
})

test('a self-hosted install stops on a wrong setting; any other install only says so and starts', () => {
  const wrong = () => [{ name: 'MADISON_AGENT_TOKEN', message: 'Value is required but is currently empty' }]
  const said: string[] = []
  assert.throws(
    () => assertConfig('server', { MADISON_AUTH: 'local' }, (line) => said.push(line), wrong),
    /MADISON_AGENT_TOKEN: Value is required/,
  )
  assert.equal(said.length, 0)
  // The hosted service: no MADISON_AUTH=local, or another value.
  for (const env of [{}, { MADISON_AUTH: 'zernio' }, { MADISON_AUTH: 'Local' }]) {
    assertConfig('server', env, (line) => said.push(line), wrong)
    assertConfig('web', env, (line) => said.push(line), wrong)
    assertConfig('scheduler', env, (line) => said.push(line), wrong)
  }
  assert.equal(said.length, 9)
  assert.ok(said.every((line) => line.startsWith('warning: ') && line.includes('MADISON_AGENT_TOKEN')))
  // The .env of a Docker install is always strict: it has no MADISON_AUTH of its own.
  assert.throws(() => assertConfig('compose', {}, () => {}, wrong), ConfigError)
})

test('the hosted service starts with a missing token as before: a warning, then its own check stops it', () => {
  const said: string[] = []
  assertConfig('server', {}, (line) => said.push(line))
  assert.equal(said.length, 1)
  assert.match(said[0]!, /^warning: server: settings are wrong. MADISON_AGENT_TOKEN: /)
})

test('MADISON_RELEASE_URL takes what scripts/install.sh takes: https, or http on this computer', () => {
  // The installers do not run the check; the `cli` tag is read here as an app name only to reach the variable.
  const wrong = (url: string) => problem(checkConfig('cli' as unknown as Parameters<typeof checkConfig>[0], { MADISON_RELEASE_URL: url }))
  for (const url of [
    'https://example.test/release',
    'http://127.0.0.1/release',
    'http://127.0.0.1:8080/release',
    'http://localhost/release',
    'http://localhost:9000/release',
  ])
    assert.deepEqual(wrong(url), [], url)
  for (const url of [
    'http://example.test/release',
    'http://127.0.0.1',
    'http://localhost',
    'http://127.0.0.1.example.test/release',
    'http://localhost.example.test/release',
    'ftp://127.0.0.1/release',
    'file:///tmp/release',
    'example.test/release',
  ])
    assert.deepEqual(wrong(url), ['MADISON_RELEASE_URL'], url)
  // install.sh itself must agree: it has the same five patterns.
  const script = readFileSync(join(ROOT, 'scripts/install.sh'), 'utf8')
  for (const pattern of ['https://*', 'http://127.0.0.1/*', 'http://127.0.0.1:*', 'http://localhost/*', 'http://localhost:*'])
    assert.ok(script.includes(pattern), pattern)
})
