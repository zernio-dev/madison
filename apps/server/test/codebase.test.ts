import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CodeMirror,
  CodebaseError,
  type Exec,
  codeRepoName,
  formatSync,
  gitAuthEnv,
  redactUrlCredentials,
  runCodebaseTool,
  splitRepoUrl,
} from '../src/codebase.ts'
import { defaultCodeRepoDir } from '../src/config.ts'

const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'VM',
  GIT_AUTHOR_EMAIL: 'vm@example.com',
  GIT_COMMITTER_NAME: 'VM',
  GIT_COMMITTER_EMAIL: 'vm@example.com',
}
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: ENV }).trim()
const exec = async (cwd: string | null, args: string[]) => execFileSync('git', args, { cwd: cwd ?? undefined, encoding: 'utf8', env: ENV })

/** An upstream repo with one commit on main, and an empty place for the mirror. */
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'codebase-'))
  const upstream = join(root, 'upstream')
  execFileSync('git', ['init', '-q', '-b', 'main', upstream], { env: ENV })
  writeFileSync(join(upstream, 'libs.ts'), 'export const a = 1\n')
  git(upstream, 'add', '.')
  git(upstream, 'commit', '-q', '-m', 'first')
  return { root, upstream, dir: join(root, 'mirrors', 'app') }
}

test('clones once, syncs to origin/main, lists new commits and resets stray edits', async () => {
  const { root, upstream, dir } = setup()
  try {
    const logs: string[] = []
    const mirror = new CodeMirror(dir, upstream, { exec, log: (m) => logs.push(m), minIntervalMs: 0 })
    assert.equal(await mirror.isReady(), false)
    await assert.rejects(mirror.sync(), (err: CodebaseError) => err.code === 'missing')

    await mirror.ensure()
    assert.equal(await mirror.isReady(), true)
    assert.equal(readFileSync(join(dir, 'libs.ts'), 'utf8'), 'export const a = 1\n')
    await mirror.ensure() // a second call leaves the clone alone
    assert.equal(logs.filter((l) => l.startsWith('codebase: cloning')).length, 1)

    const same = await mirror.sync()
    assert.equal(same.skipped, false)
    assert.deepEqual(same.commits, [])
    assert.equal(same.head.subject, 'first')

    writeFileSync(join(upstream, 'libs.ts'), 'export const a = 2\n')
    git(upstream, 'commit', '-q', '-am', 'second')
    writeFileSync(join(dir, 'libs.ts'), 'tampered\n')
    writeFileSync(join(dir, 'stray.txt'), 'x\n')
    const next = await mirror.sync()
    assert.equal(next.commits.length, 1)
    assert.match(next.commits[0] ?? '', / second$/)
    assert.equal(next.head.subject, 'second')
    assert.equal(readFileSync(join(dir, 'libs.ts'), 'utf8'), 'export const a = 2\n')
    assert.equal(existsSync(join(dir, 'stray.txt')), false)

    const text = formatSync(next, 'App')
    assert.match(text, /^App mirror at /)
    assert.match(text, /1 new commit\(s\)/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a sync inside the interval is skipped; a forced one has a short interval, also after a failure', async (t) => {
  const { root, upstream, dir } = setup()
  try {
    let fetches = 0
    let isDown = false
    const counting = async (cwd: string | null, args: string[]) => {
      if (args[0] === 'fetch') {
        fetches += 1
        if (isDown) throw new Error('no network')
      }
      return exec(cwd, args)
    }
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
    const mirror = new CodeMirror(dir, upstream, { exec: counting, minIntervalMs: 60_000 })
    await mirror.ensure()
    const skipped = await mirror.sync()
    assert.equal(skipped.skipped, true)
    assert.equal(fetches, 0)
    assert.match(formatSync(skipped, 'App'), /not fetched again/)
    t.mock.timers.tick(31_000)
    assert.equal((await mirror.sync()).skipped, true)
    const forced = await Promise.all([1, 2, 3].map(() => mirror.sync({ force: true })))
    assert.deepEqual(
      forced.map(({ skipped }) => skipped),
      [false, true, true],
    )
    assert.equal(fetches, 1)
    // A failure is given to the calls behind it too, and the next try waits as long.
    t.mock.timers.tick(31_000)
    isDown = true
    for (let i = 0; i < 3; i++) await assert.rejects(mirror.sync({ force: true }), /no network/)
    assert.equal(fetches, 2)
    isDown = false
    t.mock.timers.tick(31_000)
    assert.equal((await mirror.sync({ force: true })).skipped, false)
    assert.equal(fetches, 3)

    const result = await runCodebaseTool(mirror)
    assert.equal(result.isError, undefined)
    assert.match(String((result.content[0] as { text: string }).text), /HEAD [0-9a-f]{7} /)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the tool reports a turned-off mirror and a failed sync as errors', async () => {
  const off = await runCodebaseTool(null)
  assert.equal(off.isError, true)
  const broken = new CodeMirror(join(tmpdir(), 'codebase-none-' + process.pid), 'file:///nowhere', { exec, minIntervalMs: 0 })
  const missing = await runCodebaseTool(broken)
  assert.equal(missing.isError, true)
  assert.match(String((missing.content[0] as { text: string }).text), /\(missing\)/)
})

test("the repository's name is the last part of its URL's path", () => {
  assert.equal(codeRepoName('https://github.com/example/Shop-App.git'), 'Shop-App')
  assert.equal(codeRepoName('https://github.com/example/shop-app/'), 'shop-app')
  assert.equal(codeRepoName('https://tok3n@github.com/example/shop-app.git?x=1#y'), 'shop-app', 'only the path counts')
  assert.equal(codeRepoName('not a url'), '')
  assert.equal(codeRepoName('git@github.com:example/Shop-App.git'), 'Shop-App', "git's short form")
  assert.equal(codeRepoName('git@github.com:example/..'), '')
  assert.equal(codeRepoName('git@github.com:example/r.git?x=tok3n'), '', 'no ? or # part')
  assert.equal(codeRepoName('git@github.com:example/r#tok3n'), '')
})

test('the mirror folder and its error never show a token of the URL', () => {
  for (const url of ['https://tok3n@github.com', 'https://user:tok3n@github.com/', 'https://tok3n@github.com/org/..']) {
    assert.throws(
      () => defaultCodeRepoDir(url, '/h'),
      (err: Error) => /no usable name/.test(err.message) && !err.message.includes('tok3n'),
      url,
    )
  }
  assert.equal(defaultCodeRepoDir('https://github.com/org/repo?access_token=tok3n', '/h'), '/h/.local/share/madison-repos/repo')
  assert.equal(defaultCodeRepoDir('https://github.com/org/r#tok3n/..', '/h'), '/h/.local/share/madison-repos/r')
})

test("the mirror folder is the repository's name inside madison-repos, and a name that leaves it stops the start", () => {
  assert.equal(defaultCodeRepoDir('https://github.com/example/Shop-App.git', '/h'), '/h/.local/share/madison-repos/shop-app')
  assert.equal(defaultCodeRepoDir('', '/h'), '/h/.local/share/madison-repos/code')
  for (const url of [
    'https://github.com/org/..',
    'https://github.com/org/...git',
    'https://github.com/org/..git',
    'https://github.com/org/.hidden',
    'https://github.com/org/a%2F..',
  ]) {
    assert.throws(() => defaultCodeRepoDir(url, '/h'), /no usable name/, url)
  }
})

// A made-up token: the mirror's URL may carry one (https://user:token@host/...), and no log line, error or tool result may.
const TOKEN = 'tok3nS3cretValue42'
const TOKEN_URL = `https://x-access-token:${TOKEN}@git.example.test/org/App.git`
// What git gets as the URL: the same one, without the user and password.
const CLEAN_URL = 'https://git.example.test/org/App.git'
const textOf = (r: { content: unknown[] }) => String((r.content[0] as { text: string }).text)

test('redactUrlCredentials masks the user and password of a URL, raw, encoded or loose', () => {
  assert.equal(redactUrlCredentials(`cloning ${TOKEN_URL} into /m`), 'cloning https://***@git.example.test/org/App.git into /m')
  assert.equal(redactUrlCredentials('https://ghp_abcdefgh12345678@github.com/o/r.git'), 'https://***@github.com/o/r.git')
  assert.equal(redactUrlCredentials('see https%3A%2F%2Fu%3Ap4ss%40host%2Fr'), 'see https%3A%2F%2F***%40host%2Fr')
  // git's own words can carry the password alone, as written in the URL or decoded.
  const encoded = 'https://bot:p%40ss%2Fw0rd-long@host.test/r.git'
  assert.equal(redactUrlCredentials('auth failed for p%40ss%2Fw0rd-long and p@ss/w0rd-long', encoded), 'auth failed for *** and ***')
  assert.equal(redactUrlCredentials(`remote said ${TOKEN}`, TOKEN_URL), 'remote said ***')
  // A URL without a login, and text without a URL, stay as they are.
  assert.equal(
    redactUrlCredentials('cloning https://github.com/o/r.git', 'https://github.com/o/r.git'),
    'cloning https://github.com/o/r.git',
  )
  assert.equal(redactUrlCredentials('git@github.com:o/r.git', 'git@github.com:o/r.git'), 'git@github.com:o/r.git')
  assert.equal(redactUrlCredentials(''), '')
})

test('a clone from a URL with a token logs no token', async () => {
  const { root, upstream, dir } = setup()
  try {
    const logs: string[] = []
    // The URL stands for the local upstream: git clones it, the mirror logs the URL it was given.
    const viaUpstream = async (cwd: string | null, args: string[]) =>
      exec(
        cwd,
        args.map((a) => (a === CLEAN_URL ? upstream : a)),
      )
    const mirror = new CodeMirror(dir, TOKEN_URL, { exec: viaUpstream, log: (m) => logs.push(m), minIntervalMs: 0 })
    await mirror.ensure()
    assert.equal(await mirror.isReady(), true)
    assert.ok(
      logs.some((l) => l === `codebase: cloning ${CLEAN_URL} into ${dir}`),
      logs.join('\n'),
    )
    assert.ok(
      logs.every((l) => !l.includes(TOKEN)),
      logs.join('\n'),
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a failed clone from a URL with a token logs and throws no token', async () => {
  const root = mkdtempSync(join(tmpdir(), 'codebase-'))
  try {
    const logs: string[] = []
    // The real git, through the service's own exec: Node's error starts with the command line, URL included.
    const url = `https://x-access-token:${TOKEN}@127.0.0.1:1/org/App.git`
    const mirror = new CodeMirror(join(root, 'mirror'), url, { log: (m) => logs.push(m) })
    let thrown: unknown
    await mirror.ensure().catch((err) => (thrown = err))
    assert.ok(thrown instanceof CodebaseError)
    assert.equal(thrown.code, 'git_failed')
    assert.match(thrown.message, /^Command failed: git clone .*https:\/\/127\.0\.0\.1:1\/org\/App\.git/)
    assert.ok(!thrown.message.includes(TOKEN), thrown.message)
    assert.ok(
      logs.some((l) => l.startsWith('codebase: clone failed: ')),
      logs.join('\n'),
    )
    assert.ok(
      logs.every((l) => !l.includes(TOKEN)),
      logs.join('\n'),
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a git error that echoes the URL reaches no log, error or tool result with its token', async () => {
  const { root, upstream, dir } = setup()
  try {
    const logs: string[] = []
    let failFetch = false
    // git's message: the URL on the first line, and its token alone, percent-encoded and in a URL in the stderr after it.
    const echoing = async (cwd: string | null, args: string[]) => {
      if (failFetch && args[0] === 'fetch') {
        throw new Error(
          `${TOKEN} rejected by ${TOKEN_URL}\nfatal: unable to access 'https%3A%2F%2Fx-access-token%3A${TOKEN}%40git.example.test%2F': ${TOKEN}`,
        )
      }
      return exec(
        cwd,
        args.map((a) => (a === CLEAN_URL ? upstream : a)),
      )
    }
    const mirror = new CodeMirror(dir, TOKEN_URL, { exec: echoing, log: (m) => logs.push(m), minIntervalMs: 0 })
    await mirror.ensure()
    failFetch = true
    await assert.rejects(
      mirror.sync(),
      (err: CodebaseError) => err.code === 'git_failed' && err.message === '*** rejected by https://***@git.example.test/org/App.git',
    )
    const result = await runCodebaseTool(mirror)
    assert.equal(result.isError, true)
    assert.equal(
      textOf(result),
      'Codebase sync failed (git_failed): *** rejected by https://***@git.example.test/org/App.git. The next try is after 30 seconds.',
    )
    assert.ok(
      logs.some((l) => l.startsWith('codebase: sync failed: ')),
      logs.join('\n'),
    )
    assert.ok(
      logs.every((l) => !l.includes(TOKEN)),
      logs.join('\n'),
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('sync turns any other git error into a masked CodebaseError, for the tool and for callers that log it', async () => {
  const { root, upstream, dir } = setup()
  try {
    let failHead = false
    const breaking = async (cwd: string | null, args: string[]) => {
      if (failHead && args[0] === 'log') throw new Error(`bad object near ${TOKEN_URL}`)
      return exec(
        cwd,
        args.map((a) => (a === CLEAN_URL ? upstream : a)),
      )
    }
    const mirror = new CodeMirror(dir, TOKEN_URL, { exec: breaking, minIntervalMs: 0 })
    await mirror.ensure()
    failHead = true
    await assert.rejects(
      mirror.sync({ force: true }),
      (err: CodebaseError) =>
        err instanceof CodebaseError &&
        err.code === 'git_failed' &&
        err.message === 'bad object near https://***@git.example.test/org/App.git',
    )
    const result = await runCodebaseTool(mirror)
    assert.equal(result.isError, true)
    assert.equal(
      textOf(result),
      'Codebase sync failed (git_failed): bad object near https://***@git.example.test/org/App.git. The next try is after 30 seconds.',
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('splitRepoUrl takes the user and password out of an http(s) URL', () => {
  assert.deepEqual(splitRepoUrl(TOKEN_URL), {
    cleanUrl: 'https://git.example.test/org/App.git',
    credential: { user: 'x-access-token', password: TOKEN },
  })
  assert.deepEqual(splitRepoUrl('https://ghp_abcdefgh12345678@github.com/o/r.git'), {
    cleanUrl: 'https://github.com/o/r.git',
    credential: { user: 'ghp_abcdefgh12345678', password: '' },
  })
  assert.deepEqual(splitRepoUrl('https://us%40er:p%2Fss@host.test:8443/o/r.git').credential, { user: 'us@er', password: 'p/ss' })
  // Nothing to take out: the URL stays as it is.
  for (const url of ['https://github.com/o/r.git', 'git@github.com:o/r.git', 'ssh://git@github.com/o/r.git', '/srv/git/app', 'not a url'])
    assert.deepEqual(splitRepoUrl(url), { cleanUrl: url, credential: null })
})

test('gitAuthEnv puts the credential in config variables of the environment, for the host of the URL only', () => {
  const none = gitAuthEnv('https://github.com/o/r.git', null, {})
  assert.deepEqual(none, { GIT_TERMINAL_PROMPT: '0' })
  const env = gitAuthEnv('https://git.example.test:8443/org/App.git', { user: 'u', password: 'p' }, {})
  assert.equal(env.GIT_CONFIG_COUNT, '1')
  assert.equal(env.GIT_CONFIG_KEY_0, 'http.https://git.example.test:8443/.extraheader')
  assert.equal(env.GIT_CONFIG_VALUE_0, `Authorization: Basic ${Buffer.from('u:p').toString('base64')}`)
  assert.equal(env.GIT_TERMINAL_PROMPT, '0')
  // Settings that the environment already has stay.
  const more = gitAuthEnv('https://github.com/o/r.git', { user: 'u', password: 'p' }, { GIT_CONFIG_COUNT: '2' })
  assert.equal(more.GIT_CONFIG_COUNT, '3')
  assert.equal(more.GIT_CONFIG_KEY_2, 'http.https://github.com/.extraheader')
})

/** A git that records its calls; `origin` is what `config --get remote.origin.url` answers. */
function fakeGit(origin: string) {
  const calls: { cwd: string | null; args: string[]; env?: Record<string, string> }[] = []
  const run: Exec = async (cwd, args, env) => {
    calls.push({ cwd, args, env })
    if (args[0] === 'clone') mkdirSync(join(args.at(-1)!, '.git'), { recursive: true })
    if (args[0] === 'config') return `${origin}\n`
    if (args[0] === 'log') return 'a'.repeat(40) + '\x1f2026-01-01T00:00:00+00:00\x1fsubject'
    return ''
  }
  return { calls, run }
}

test('clone and fetch get the clean URL in their arguments and the credential in their environment only', async () => {
  const { root, dir } = setup()
  try {
    const { calls, run } = fakeGit(`https://git.example.test/org/App.git`)
    const logs: string[] = []
    const mirror = new CodeMirror(dir, TOKEN_URL, { exec: run, log: (m) => logs.push(m), minIntervalMs: 0 })
    await mirror.ensure()
    await mirror.sync()
    const header = `Authorization: Basic ${Buffer.from(`x-access-token:${TOKEN}`).toString('base64')}`
    for (const name of ['clone', 'fetch']) {
      const call = calls.find((c) => c.args[0] === name)!
      assert.equal(call.env?.GIT_CONFIG_VALUE_0, header, name)
      assert.equal(call.env?.GIT_CONFIG_KEY_0, 'http.https://git.example.test/.extraheader', name)
      assert.equal(call.env?.GIT_TERMINAL_PROMPT, '0', name)
    }
    assert.ok(calls.find((c) => c.args[0] === 'clone')!.args.includes('https://git.example.test/org/App.git'))
    // No call has the token or its base64 form in its arguments, and the other calls get no credential.
    for (const call of calls) {
      assert.ok(!call.args.join(' ').includes(TOKEN), call.args.join(' '))
      assert.ok(!call.args.join(' ').includes(Buffer.from(`x-access-token:${TOKEN}`).toString('base64')))
      if (call.args[0] !== 'clone' && call.args[0] !== 'fetch') assert.equal(call.env, undefined, call.args.join(' '))
    }
    assert.ok(logs.length > 0)
    for (const line of logs) assert.ok(!line.includes(TOKEN), line)
    assert.ok(!calls.some((c) => c.args[0] === 'remote'), 'a fresh clone has a clean origin: nothing to replace')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an older mirror with a credential in its origin URL gets the clean URL once, before the first fetch', async () => {
  const { root, dir } = setup()
  try {
    mkdirSync(join(dir, '.git'), { recursive: true })
    const { calls, run } = fakeGit(TOKEN_URL)
    const logs: string[] = []
    const mirror = new CodeMirror(dir, TOKEN_URL, { exec: run, log: (m) => logs.push(m), minIntervalMs: 0 })
    await mirror.ensure()
    await mirror.sync()
    await mirror.sync({ force: true })
    const names = calls.map((c) => c.args[0])
    const setUrl = calls.filter((c) => c.args[0] === 'remote')
    assert.equal(setUrl.length, 1)
    assert.deepEqual(setUrl[0]!.args, ['remote', 'set-url', 'origin', 'https://git.example.test/org/App.git'])
    assert.ok(names.indexOf('remote') < names.indexOf('fetch'))
    assert.deepEqual(
      logs.filter((l) => l.includes('removed the credential')),
      ["codebase: removed the credential from the mirror's origin URL"],
    )
    for (const line of logs) assert.ok(!line.includes(TOKEN), line)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a mirror whose origin URL has no credential is left alone', async () => {
  const { root, dir } = setup()
  try {
    mkdirSync(join(dir, '.git'), { recursive: true })
    for (const url of ['https://git.example.test/org/App.git', TOKEN_URL]) {
      const { calls, run } = fakeGit('https://git.example.test/org/App.git')
      const mirror = new CodeMirror(dir, url, { exec: run, minIntervalMs: 0 })
      await mirror.ensure()
      await mirror.sync()
      assert.ok(!calls.some((c) => c.args[0] === 'remote'), url)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the settings of the agent deny reading the git settings of a code mirror', () => {
  const settings = JSON.parse(readFileSync(new URL('../../../.claude/settings.json', import.meta.url), 'utf8')) as {
    permissions: { deny: string[] }
  }
  assert.ok(settings.permissions.deny.includes('Read(~/.local/share/madison-repos/**/.git/config)'))
})

test('a failed check of the origin URL is tried again at the next sync', async () => {
  const { root, dir } = setup()
  try {
    mkdirSync(join(dir, '.git'), { recursive: true })
    const { calls, run } = fakeGit(TOKEN_URL)
    let failures = 1
    const flaky: Exec = async (cwd, args, env) => {
      if (args[0] === 'remote' && failures-- > 0) throw new Error(`could not lock config near ${TOKEN_URL}`)
      return run(cwd, args, env)
    }
    const logs: string[] = []
    const mirror = new CodeMirror(dir, TOKEN_URL, { exec: flaky, log: (m) => logs.push(m), minIntervalMs: 0 })
    await mirror.ensure()
    assert.ok(
      logs.some((l) => l.includes('could not check')),
      logs.join('\n'),
    )
    await mirror.sync()
    await mirror.sync({ force: true })
    assert.equal(
      calls.filter((c) => c.args[0] === 'remote').length,
      1,
      'the failed try is not recorded; the retry worked once, then no more',
    )
    assert.ok(logs.some((l) => l.includes('removed the credential')))
    for (const line of logs) assert.ok(!line.includes(TOKEN), line)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a URL with a user and password that cannot be split out is never given to git', async () => {
  const { root, dir } = setup()
  try {
    for (const url of [
      `https://x-access-token:${TOKEN}@git.example.test:99999/org/App.git`,
      `ssh://git:${TOKEN}@git.example.test/org/App.git`,
    ]) {
      const { calls, run } = fakeGit('')
      const logs: string[] = []
      const mirror = new CodeMirror(dir, url, { exec: run, log: (m) => logs.push(m), minIntervalMs: 0 })
      await assert.rejects(mirror.ensure(), (err: CodebaseError) => err.code === 'git_failed' && !err.message.includes(TOKEN))
      await assert.rejects(mirror.sync(), (err: CodebaseError) => err.code === 'git_failed' && !err.message.includes(TOKEN))
      assert.equal(calls.length, 0, url)
      assert.ok(
        logs.some((l) => l.startsWith('codebase: CODE_REPO_URL has a user and password')),
        `${url}: ${logs.join('\n')}`,
      )
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('with the real git, an older mirror loses the token from its .git/config', async () => {
  const { root, upstream, dir } = setup()
  try {
    mkdirSync(join(root, 'mirrors'), { recursive: true })
    execFileSync('git', ['clone', '-q', '--branch', 'main', upstream, dir], { env: ENV })
    git(dir, 'remote', 'set-url', 'origin', TOKEN_URL)
    assert.ok(readFileSync(join(dir, '.git', 'config'), 'utf8').includes(TOKEN))
    const logs: string[] = []
    const mirror = new CodeMirror(dir, TOKEN_URL, { exec, log: (m) => logs.push(m), minIntervalMs: 0 })
    await mirror.ensure()
    const config = readFileSync(join(dir, '.git', 'config'), 'utf8')
    assert.ok(!config.includes(TOKEN), 'no token in .git/config')
    assert.equal(git(dir, 'config', '--get', 'remote.origin.url'), CLEAN_URL)
    assert.deepEqual(logs, ["codebase: removed the credential from the mirror's origin URL"])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('URLs without a secret, and a token that splits, are never refused', async () => {
  const { root, dir } = setup()
  try {
    let n = 0
    for (const url of [
      'https://github.com/o/r.git',
      'git@github.com:o/r.git',
      '/srv/git/a',
      'https://h.test:8443/o/r.git',
      'https://h.test/o/r@x',
      'https://h.test/o?x=a:b@c',
      'https://h.test/o#a:b@c',
      'ssh://git@h.test:22/o/r',
      'https://[::1]:8443/o/r',
      'https://tok@github.com/o/r',
      'https://u:@h.test/o',
    ]) {
      const { calls, run } = fakeGit('')
      const mirror = new CodeMirror(join(dir, `x${n++}`), url, { exec: run, minIntervalMs: 0 })
      await mirror.ensure()
      assert.ok(
        calls.some((c) => c.args[0] === 'clone'),
        url,
      )
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a skipped sync still tries again a failed check of the origin URL', async () => {
  const { root, dir } = setup()
  try {
    mkdirSync(join(dir, '.git'), { recursive: true })
    const { calls, run } = fakeGit(TOKEN_URL)
    let failures = 1
    const flaky: Exec = async (cwd, args, env) =>
      args[0] === 'config' && failures-- > 0 ? Promise.reject(new Error('locked')) : run(cwd, args, env)
    const mirror = new CodeMirror(dir, TOKEN_URL, { exec: flaky, minIntervalMs: 60_000 })
    await mirror.ensure()
    await mirror.sync({ force: true }) // fetches, so the next one is skipped
    const next = await mirror.sync()
    assert.equal(next.skipped, true)
    assert.equal(calls.filter((c) => c.args[0] === 'remote').length, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
