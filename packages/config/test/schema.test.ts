import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { APPS, readSchema } from '../src/index.ts'
import { EXAMPLE_PATH, makeExample } from '../scripts/env-example.ts'

const ROOT = join(import.meta.dirname, '..', '..', '..')
const items = readSchema()
const TAGS = new Set<string>([...APPS, 'example', 'generated', 'tools', 'cli'])
/** Variables that the code writes for a program it starts, or that the system sets: nobody sets them for Madison. */
const NOT_SETTINGS = new Set([
  'GIT_CONFIG_COUNT',
  'ENABLE_CLAUDEAI_MCP_SERVERS',
  'CLAUDE_AGENT_SDK_CLIENT_APP',
  'USER',
  'PATH',
  'LANG',
  'TMPDIR',
])

test('each variable has one name, a comment and known tags', () => {
  const names = items.map((item) => item.name)
  assert.deepEqual(
    names.filter((name, at) => names.indexOf(name) !== at),
    [],
    'a name twice',
  )
  for (const item of items) {
    if (item.name === 'MADISON_APP') continue
    assert.ok(item.description.length > 10, `${item.name} has no comment`)
    assert.ok(item.tags.length > 0, `${item.name} has no tag: who reads it?`)
    for (const tag of item.tags) assert.ok(TAGS.has(tag), `${item.name}: unknown tag ${tag}`)
  }
})

test('a name that looks like a secret is marked @sensitive', () => {
  const unmarked = items
    .filter((item) => /(KEY|TOKEN|SECRET|PASSWORD|AUTH|HEADERS|_URL)$/.test(item.name) && !item.sensitive)
    .map((item) => item.name)
  // Addresses and the like: no secret in them. MADISON_AUTH is a mode, not a login.
  const addresses = new Set([
    'MADISON_AUTH',
    'ZERNIO_URL',
    'MADISON_ANTHROPIC_URL',
    'MADISON_OPENAI_URL',
    'GOOGLE_GEMINI_BASE_URL',
    'MADISON_GEMINI_URL',
    'BETTER_AUTH_URL',
    'MADISON_AGENT_URL',
    'MADISON_CLAUDE_LOGIN_URL',
    'MADISON_SCHEDULER_URL',
    'MCP_ZERNIO_URL',
    'MADISON_RELEASE_URL',
    'APP_CALLBACK_URL',
    'MADISON_APP_CALLBACK_URL',
    'CODE_REPO_URL',
    // Turnstile's site key is public: the sign-in page gives it to every browser.
    'TURNSTILE_SITE_KEY',
  ])
  assert.deepEqual(
    unmarked.filter((name) => !addresses.has(name)),
    [],
  )
})

test('the apps that name a variable are the ones that read it: every variable that the code reads is in the schema', () => {
  const known = new Set(items.map((item) => item.name))
  const missing = new Set<string>()
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', '.next', '__tests__', 'test', 'dist'].includes(entry.name)) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (/\.(ts|tsx|mjs|js)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
        const text = readFileSync(path, 'utf8')
        for (const found of text.matchAll(
          /\b(?:process\.env|env|processEnv)\??\.([A-Z][A-Z0-9_]{2,})|process\.env\[['"]([A-Z][A-Z0-9_]+)['"]\]/g,
        )) {
          const name = found[1] ?? found[2]!
          if (!known.has(name) && !NOT_SETTINGS.has(name)) missing.add(`${name} (${path.slice(ROOT.length + 1)})`)
        }
      }
    }
  }
  for (const dir of ['apps/server/src', 'apps/server/scripts', 'apps/scheduler/src', 'apps/web', 'apps/cli/src', 'packages/core'])
    if (existsSync(join(ROOT, dir))) walk(join(ROOT, dir))
  assert.deepEqual([...missing], [], 'add each one to packages/config/.env.schema, with a comment and its tags')
})

test('every variable of the schema is read somewhere', () => {
  const read = new Set(
    execFileSync(
      'git',
      [
        'grep',
        '-h',
        '-o',
        '-E',
        '[A-Z][A-Z0-9_]{3,}',
        '--',
        'apps',
        'packages',
        'scripts',
        'infra/docker',
        'e2e',
        'compose.yaml',
        'compose.build.yaml',
        'Dockerfile',
        ':!packages/config',
        ':!*.test.*',
      ],
      { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    ).split('\n'),
  )
  assert.deepEqual(
    items.filter((item) => item.name !== 'MADISON_APP' && !read.has(item.name)).map((item) => item.name),
    [],
  )
})

test('compose.yaml reads only settings of the schema', () => {
  const known = new Set(items.map((item) => item.name))
  const text = readFileSync(join(ROOT, 'compose.yaml'), 'utf8')
    .split('\n')
    .filter((line) => !line.trim().startsWith('#'))
    .join('\n')
  const names = new Set([...text.matchAll(/\$\{([A-Z][A-Z0-9_]+)/g)].map((found) => found[1]!))
  assert.deepEqual(
    [...names].filter((name) => !known.has(name)),
    [],
  )
})

test('the installer script and scripts/setup name only settings of the schema, those they read and those they write', () => {
  const known = new Set(items.map((item) => item.name))
  // MADISON_PINNED_VERSION is a place that the release fills in; ZERNIO_KEY and CLAUDE_TOKEN are the script's own shell variables.
  // MADISON_SETUP_TEST_ANSWERS, MADISON_SETUP_RETRY_WAIT and MADISON_SETUP_POLL_WAIT are for the tests of scripts/setup; the others are for the programs that it starts.
  const own = new Set([
    'MADISON_PINNED_VERSION',
    'ZERNIO_KEY',
    'CLAUDE_TOKEN',
    'MADISON_SETUP_TEST_ANSWERS',
    'MADISON_SETUP_RETRY_WAIT',
    'MADISON_SETUP_POLL_WAIT',
  ])
  const prefixes = '(?:MADISON|ZERNIO|CLAUDE|COMPOSE)_[A-Z_]+'
  // A read is `$NAME` or `${NAME`. A write has no `$`: `NAME=value`, also after a quote or a brace (`"${lines}NAME=$value"`).
  const reads = new RegExp(`\\$\\{?(${prefixes})`, 'g')
  const writes = new RegExp(`(?:^|[\\s"'{}])(${prefixes})=`, 'g')
  for (const file of ['scripts/install.sh', 'scripts/setup']) {
    const text = readFileSync(join(ROOT, file), 'utf8')
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n')
    const names = new Set([...text.matchAll(reads), ...text.matchAll(writes)].map((found) => found[1]!))
    assert.ok(names.size > 0, `${file}: the check finds names`)
    assert.deepEqual(
      [...names].filter((name) => !known.has(name) && !own.has(name)),
      [],
      file,
    )
  }
  // The check does find a write: a name that the schema lacks is caught.
  assert.deepEqual(
    [...'lines="${lines}MADISON_NOPE=$x"'.matchAll(writes)].map((found) => found[1]),
    ['MADISON_NOPE'],
  )
  assert.deepEqual(
    [...'MADISON_NOPE=1 run'.matchAll(writes)].map((found) => found[1]),
    ['MADISON_NOPE'],
  )
})

test('scripts/setup makes the secrets that the schema calls generated', () => {
  const setup = readFileSync(join(ROOT, 'scripts/setup'), 'utf8')
  const listed = /for name in ((?:[A-Z_]+ ?)+); do/.exec(setup)?.[1]?.trim().split(' ')
  assert.deepEqual(
    [...(listed ?? [])].sort(),
    items
      .filter((item) => item.tags.includes('generated'))
      .map((item) => item.name)
      .sort(),
  )
})

test('.env.example is what the schema makes', () => {
  assert.equal(readFileSync(EXAMPLE_PATH, 'utf8'), makeExample(), 'run `pnpm --filter @madison/config env-example`')
})

test('the schema holds no secret: a sensitive variable has no value, and no value looks like a key', () => {
  assert.deepEqual(
    items.filter((item) => item.sensitive && item.value !== '').map((item) => item.name),
    [],
  )
  assert.deepEqual(
    items.filter((item) => /(sk[-_]|ghp_|xox[a-z]-|[0-9a-f]{32})/i.test(item.value)).map((item) => item.name),
    [],
  )
})

test('only the file name .env.schema is let through where `.env.*` is refused', () => {
  const ignored = (path: string) => spawnSync('git', ['check-ignore', '--no-index', '-q', path], { cwd: ROOT }).status === 0
  assert.equal(ignored('packages/config/.env.schema'), false)
  for (const path of ['packages/config/.env.schema.local', 'packages/config/.env.x', '.env', '.env.local', 'apps/web/.env.production'])
    assert.equal(ignored(path), true, path)
  // .dockerignore keeps out every `.env.*`, and after that line lets one path in. (Before it, the lines with `!` are the allow list of
  // what an image may hold: a later rule wins.)
  const lines = readFileSync(join(ROOT, '.dockerignore'), 'utf8').split('\n')
  const refuse = lines.indexOf('**/.env.*')
  assert.notEqual(refuse, -1)
  assert.deepEqual(
    lines.slice(refuse).filter((line) => line.startsWith('!')),
    ['!packages/config/.env.schema'],
  )
})
