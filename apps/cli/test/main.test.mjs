import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { main, real } from '../src/main.mjs'
import { contents } from '../src/archive.mjs'
import { COMMAND, quoted } from '../src/command.mjs'
import { DOCKER_DESKTOP } from '../src/docker.mjs'
import { NEWER, VERSION, brokenProgram, fakeDocker, makeArchive, scratch } from './helpers.mjs'

// In parts, so that the secret scan does not take made-up secrets for real ones.
const KEY = ['zk', 'test', '0123456789abcdef0123'].join('_')
const TOKEN = `${['sk', 'ant'].join('-')}-oat01-abcdefghijklmnopqrstuvwxyz0123456789`
const API_KEY = `${['sk', 'ant'].join('-')}-api03-abcdefghijklmnopqrstuvwxyz0123456789`

/** A computer for one test: a fake Docker, a fake web app, a home folder, and what the program printed and what the programs it started printed. */
function computer(t, { docker = {}, platform = 'linux', uid = 1000, git = true, rightKey = KEY } = {}) {
  const root = scratch(t)
  const bin = fakeDocker(root, docker)
  if (!git) brokenProgram(root, 'git')
  const home = join(root, 'home')
  mkdirSync(home)
  const said = []
  const shown = []
  const opened = []
  const web = []
  const env = { PATH: `${bin}:${process.env.PATH}`, HOME: home, GIT_CONFIG_NOSYSTEM: '1' }
  // A runner is not the user 1000. The images that setup would start are then said to be made for it, as a person says it.
  if (uid === 1000 && process.platform === 'linux' && process.getuid() !== 1000) env.MADISON_UID = String(process.getuid())
  const ctx = {
    ...real,
    platform,
    uid,
    env,
    out: (text) => said.push(text),
    err: (text) => said.push(text),
    wait: async () => {},
    // The browser is not opened for real.
    run: (cmd, args, options = {}) => {
      if (cmd === 'xdg-open' || cmd === 'open') {
        opened.push([cmd, ...args])
        return { status: 0 }
      }
      return spawnSync(cmd, args, { encoding: 'utf8', ...options, env: options.env ?? env })
    },
    show: (cmd, args, options = {}) => {
      const out = spawnSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options, env: options.env ?? env })
      shown.push(out.stdout, out.stderr)
      return out.status ?? 1
    },
    // The web app of Madison: the sign-in takes one key, and the set-up page needs the cookie of the sign-in.
    fetch: async (url, init = {}) => {
      const u = String(url)
      web.push([init.method ?? 'GET', u, init.body ?? ''])
      if (u.endsWith('/api/auth/sign-in/local')) {
        if (JSON.parse(init.body).key !== rightKey)
          return new Response(JSON.stringify({ message: 'That key is not right.' }), { status: 401 })
        return new Response('{}', { status: 200, headers: { 'set-cookie': 'session=abc; Path=/' } })
      }
      if (u.endsWith('/api/setup'))
        return init.headers?.cookie === 'session=abc'
          ? Response.json({ claude: { state: 'ok' }, zernioKey: { source: 'stored' } })
          : new Response('{}', { status: 401 })
      if (u.startsWith('http://127.0.0.1:3456')) return new Response('<html>', { status: 200 })
      throw new Error(`no network in a test: ${u}`)
    },
  }
  const calls = () => (existsSync(join(root, 'calls')) ? readFileSync(join(root, 'calls'), 'utf8').trim().split('\n') : [])
  const everything = () => [...said, ...shown, ...web.map((w) => w.slice(0, 2).join(' '))].join('\n')
  return { root, home, ctx, said, shown, opened, web, calls, everything, dir: join(root, 'madison') }
}

const text = (c) => c.said.join('\n')
// The CLI's own version is 0.0.0 (not a release), so a test gives it an archive with --from.
const base = (c, extra = []) => ['--dir', c.dir, '--from', makeArchive(c.root), '--no-open', ...extra]

test('install: gets the files, runs the release setup with no Claude question, starts, and opens the browser at the published port', async (t) => {
  const c = computer(t)
  const code = await main(['--dir', c.dir, '--from', makeArchive(c.root), '--yes', '--company', 'Acme Co'], c.ctx)
  assert.equal(code, 0, text(c))
  assert.ok(existsSync(join(c.dir, 'compose.yaml')) && existsSync(join(c.dir, 'company', 'madison.yaml')))
  assert.equal(readFileSync(join(c.dir, '.madison-release'), 'utf8'), `${VERSION}\n`)
  const env = readFileSync(join(c.dir, '.env'), 'utf8')
  assert.equal(statSync(join(c.dir, '.env')).mode & 0o777, 0o600)
  assert.match(env, /^MADISON_POSTGRES_PASSWORD=.{20,}$/m)
  assert.ok(!/^(CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY)=/m.test(env), 'no Claude login is given, and --yes asks for none')
  assert.ok(!/^COMPOSE_FILE=/m.test(env), 'the published images are started, and none is built: the download has no sources')
  assert.match(readFileSync(join(c.dir, 'company', 'madison.yaml'), 'utf8'), /Acme Co/)
  assert.ok(
    c.calls().some((l) => l.startsWith('compose up')),
    'setup started Madison',
  )
  assert.deepEqual(c.opened, [], '--yes is an agent: no browser')
  for (const [, value] of env.matchAll(/^(?:MADISON_[A-Z_]*(?:TOKEN|PASSWORD|KEY)|BETTER_AUTH_SECRET|CRON_SECRET)=(.+)$/gm))
    assert.ok(!c.everything().includes(value), 'a secret of .env was printed')
})

test('install with --terminal: the browser opens at the published port', async (t) => {
  const c = computer(t)
  c.ctx.env.DISPLAY = ':0'
  const code = await main(['--dir', c.dir, '--from', makeArchive(c.root), '--terminal', '--company', 'Acme Co'], c.ctx)
  assert.equal(code, 0, text(c))
  assert.deepEqual(c.opened, [['xdg-open', 'http://127.0.0.1:3456']])
  assert.ok(text(c).includes('http://127.0.0.1:3456'))
  assert.deepEqual(c.web, [], 'a person logs in in the browser')
})

test('install (the web flow, by default): setup asks nothing, writes no Claude login and no name, and opens the browser itself', async (t) => {
  const c = computer(t)
  // A key, a token and a name in the terminal: the web flow takes none of them.
  Object.assign(c.ctx.env, { ANTHROPIC_API_KEY: API_KEY, CLAUDE_CODE_OAUTH_TOKEN: TOKEN, MADISON_COMPANY_NAME: 'Acme Co', DISPLAY: ':0' })
  // The browser of this computer, and the web app that answers: setup opens the page once it answers. Setup itself picks the
  // program by the system it runs on: `open` on a Mac, `xdg-open` on Linux.
  const bin = join(c.root, 'bin')
  for (const opener of ['open', 'xdg-open']) {
    writeFileSync(join(bin, opener), `#!/bin/sh\necho "$*" >> '${c.root}/opened-by-setup'\n`)
    chmodSync(join(bin, opener), 0o755)
  }
  writeFileSync(join(bin, 'curl'), '#!/bin/sh\nexit 0\n')
  chmodSync(join(bin, 'curl'), 0o755)
  const code = await main(['--dir', c.dir, '--from', makeArchive(c.root)], c.ctx)
  assert.equal(code, 0, text(c))
  const env = readFileSync(join(c.dir, '.env'), 'utf8')
  assert.match(env, /^MADISON_SECRET_KEY=[0-9a-f]{64}$/m)
  assert.ok(!/^(CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY)=./m.test(env), 'no Claude login is written')
  assert.doesNotMatch(readFileSync(join(c.dir, 'company', 'madison.yaml'), 'utf8'), /Acme Co/)
  const shown = c.shown.join('\n')
  assert.match(shown, /Claude login: the web app asks for an Anthropic API key/)
  assert.ok(!c.everything().includes(API_KEY) && !c.everything().includes(TOKEN), 'no secret is printed')
  assert.ok(
    c.calls().some((l) => l.startsWith('compose up')),
    'setup started Madison',
  )
  assert.equal(readFileSync(join(c.root, 'opened-by-setup'), 'utf8'), 'http://127.0.0.1:3000\n', 'setup opened its own address')
  assert.match(shown, /Opened http:\/\/127\.0\.0\.1:3000 in your browser\./)
  assert.deepEqual(c.opened, [], 'setup opened it, once')
  assert.deepEqual(c.web, [], 'the person logs in in the browser')
  // --no-open: setup does not open it, and says the address.
  const quiet = computer(t)
  assert.equal(await main(['--dir', quiet.dir, '--from', makeArchive(quiet.root), '--no-open'], quiet.ctx), 0, text(quiet))
  assert.doesNotMatch(quiet.shown.join('\n'), /Opened|Open http/)
  assert.match(quiet.shown.join('\n'), /Madison is running -> http:\/\/127\.0\.0\.1:3000/)
})

test('no Docker: one message with the Docker Desktop link, which opens in the browser for a person, never for an agent', async (t) => {
  for (const [flags, platform, display, opens] of [
    [[], 'linux', ':0', true],
    [[], 'darwin', '', true],
    [[], 'linux', '', false],
    [['--no-open'], 'linux', ':0', false],
    [['--yes'], 'linux', ':0', false],
  ]) {
    const c = computer(t, { platform })
    c.ctx.env.DISPLAY = display
    const run = c.ctx.run
    c.ctx.run = (cmd, args, options) => (cmd === 'docker' ? { status: null, error: { code: 'ENOENT' } } : run(cmd, args, options))
    assert.equal(await main(['--dir', c.dir, '--from', makeArchive(c.root), ...flags], c.ctx), 1)
    assert.match(text(c), /Docker is not installed\. Install .*, start it, and run this again:/)
    assert.ok(text(c).includes(`: ${DOCKER_DESKTOP[platform]}`))
    assert.deepEqual(c.opened, opens ? [[platform === 'darwin' ? 'open' : 'xdg-open', DOCKER_DESKTOP[platform]]] : [], flags.join(' '))
    assert.ok(!existsSync(c.dir), 'nothing was made')
  }
  // Docker that does not answer: the message says to start it, and nothing opens.
  const stopped = computer(t, { docker: { info: 1 } })
  stopped.ctx.env.DISPLAY = ':0'
  assert.equal(await main(['--dir', stopped.dir, '--from', makeArchive(stopped.root)], stopped.ctx), 1)
  assert.match(text(stopped), /does not answer\. Start Docker\./)
  assert.deepEqual(stopped.opened, [])
})

test('agent install: the key and the token come from files, Madison logs in with the key, and no secret is printed, passed on or put in .env', async (t) => {
  const c = computer(t)
  writeFileSync(join(c.root, 'zernio.key'), `${KEY}\n`)
  writeFileSync(join(c.root, 'claude.token'), `${TOKEN}\n`)
  const code = await main(
    base(c, [
      '--yes',
      '--company',
      'Agent Co',
      '--zernio-key-file',
      join(c.root, 'zernio.key'),
      '--claude-token-file',
      join(c.root, 'claude.token'),
    ]),
    c.ctx,
  )
  assert.equal(code, 0, text(c))
  assert.match(text(c), /Owner: logged in/)
  assert.match(text(c), /Claude: logged in/)
  assert.match(text(c), /Company: Agent Co/)
  assert.match(text(c), /Madison is at http:\/\/127\.0\.0\.1:3456/)
  assert.equal(c.web.filter(([m, u]) => m === 'POST' && u.endsWith('/sign-in/local')).length, 1)
  const env = readFileSync(join(c.dir, '.env'), 'utf8')
  assert.ok(env.includes(`CLAUDE_CODE_OAUTH_TOKEN=${TOKEN}`), 'setup took the token')
  assert.ok(!env.includes(KEY), 'the key is not in .env: Madison stores it sealed')
  assert.match(readFileSync(join(c.dir, 'company', 'madison.yaml'), 'utf8'), /Agent Co/)
  assert.deepEqual(c.opened, [])
  // No secret in anything that was printed, and none in the environment that docker saw.
  const printed = [...c.said, ...c.shown].join('\n')
  assert.ok(!printed.includes(KEY) && !printed.includes(TOKEN))
  assert.ok(!c.calls().join('\n').includes(KEY) && !c.calls().join('\n').includes(TOKEN), 'no secret in an argument')
  assert.ok(
    readFileSync(join(c.root, 'envs'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .every((l) => l === 'tok=none key=none api=none'),
    'docker saw no secret in its environment',
  )
})

test('agent install with an API key file: setup writes the key, the API key wins over a token, and no secret is printed or passed on', async (t) => {
  const c = computer(t)
  writeFileSync(join(c.root, 'zernio.key'), `${KEY}\n`)
  writeFileSync(join(c.root, 'anthropic.key'), `${API_KEY}\n`)
  Object.assign(c.ctx.env, { CLAUDE_CODE_OAUTH_TOKEN: TOKEN })
  const code = await main(
    base(c, [
      '--yes',
      '--company',
      'Key Co',
      '--zernio-key-file',
      join(c.root, 'zernio.key'),
      '--claude-api-key-file',
      join(c.root, 'anthropic.key'),
    ]),
    c.ctx,
  )
  assert.equal(code, 0, text(c))
  const env = readFileSync(join(c.dir, '.env'), 'utf8')
  assert.ok(env.includes(`ANTHROPIC_API_KEY=${API_KEY}`), 'setup took the key')
  assert.ok(!env.includes(TOKEN), 'the API key wins: the token is not written')
  const printed = [...c.said, ...c.shown].join('\n')
  assert.ok(!printed.includes(API_KEY) && !printed.includes(TOKEN) && !printed.includes(KEY))
  assert.ok(!c.calls().join('\n').includes(API_KEY), 'no secret in an argument')
  assert.ok(
    readFileSync(join(c.root, 'envs'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .every((l) => l === 'tok=none key=none api=none'),
    'docker saw no secret in its environment',
  )
})

test('agent install on Gemini: the GEMINI_API_KEY of the environment reaches setup and .env, never docker', async (t) => {
  const c = computer(t)
  // In parts, so that the secret scan does not take a made-up key for a real one.
  const GEMINI = ['AI', 'za', 'Abcdefghijklmnopqrstuvwxyz012345'].join('')
  writeFileSync(join(c.root, 'zernio.key'), `${KEY}\n`)
  Object.assign(c.ctx.env, { GEMINI_API_KEY: GEMINI })
  const code = await main(
    base(c, ['--yes', '--company', 'Gem Co', '--provider', 'gemini', '--zernio-key-file', join(c.root, 'zernio.key')]),
    c.ctx,
  )
  assert.equal(code, 0, text(c))
  const env = readFileSync(join(c.dir, '.env'), 'utf8')
  assert.match(env, /^MADISON_PROVIDER=gemini$/m)
  assert.ok(env.includes(`GEMINI_API_KEY=${GEMINI}`), 'setup took the key')
  const printed = [...c.said, ...c.shown].join('\n')
  assert.ok(!printed.includes(GEMINI), 'the key is not printed')
  assert.ok(!c.calls().join('\n').includes(GEMINI), 'no secret in an argument')
})

test('agent install with a token file: a key of the environment, of other work, does not reach setup or .env', async (t) => {
  const c = computer(t)
  writeFileSync(join(c.root, 'zernio.key'), `${KEY}\n`)
  writeFileSync(join(c.root, 'claude.token'), `${TOKEN}\n`)
  Object.assign(c.ctx.env, { ANTHROPIC_API_KEY: API_KEY })
  const code = await main(
    base(c, [
      '--yes',
      '--company',
      'Token Co',
      '--zernio-key-file',
      join(c.root, 'zernio.key'),
      '--claude-token-file',
      join(c.root, 'claude.token'),
    ]),
    c.ctx,
  )
  assert.equal(code, 0, text(c))
  const env = readFileSync(join(c.dir, '.env'), 'utf8')
  assert.ok(env.includes(`CLAUDE_CODE_OAUTH_TOKEN=${TOKEN}`), 'setup took the token of the file')
  assert.ok(!env.includes(API_KEY), 'the key of the environment is not used')
})

test('agent install from the environment, and a second run does the same and changes nothing', async (t) => {
  const c = computer(t)
  Object.assign(c.ctx.env, { ZERNIO_API_KEY: KEY, CLAUDE_CODE_OAUTH_TOKEN: TOKEN, MADISON_COMPANY_NAME: 'Env Co' })
  assert.equal(await main(base(c, ['--yes']), c.ctx), 0, text(c))
  const env = readFileSync(join(c.dir, '.env'), 'utf8')
  assert.ok(!env.includes(KEY))
  assert.ok(
    readFileSync(join(c.root, 'envs'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .every((l) => l === 'tok=none key=none api=none'),
  )
  c.said.length = 0
  assert.equal(await main(['--dir', c.dir, '--yes', '--no-open'], c.ctx), 0, text(c))
  assert.equal(readFileSync(join(c.dir, '.env'), 'utf8'), env)
  assert.match(text(c), /Owner: logged in/)
})

test('agent install with no key says what is left, and exits 0', async (t) => {
  const c = computer(t)
  assert.equal(await main(base(c, ['--yes', '--company', 'Agent Co']), c.ctx), 0, text(c))
  assert.match(text(c), /No Zernio key was given/)
  assert.deepEqual(c.web, [])
})

test('agent install with a wrong key: one clear error and a non-zero code, with no key in it', async (t) => {
  const c = computer(t, { rightKey: 'another-key-0123456789' })
  writeFileSync(join(c.root, 'zernio.key'), KEY)
  assert.equal(await main(base(c, ['--yes', '--zernio-key-file', join(c.root, 'zernio.key')]), c.ctx), 1)
  assert.match(text(c), /did not take the Zernio key \(401\)/)
  assert.ok(!c.everything().includes(KEY))
})

test('a key file that is not right stops before anything is downloaded or started', async (t) => {
  const c = computer(t)
  assert.equal(await main(base(c, ['--yes', '--zernio-key-file', join(c.root, 'missing')]), c.ctx), 1)
  assert.match(text(c), /cannot be read/)
  assert.ok(!existsSync(c.dir))
})

test('a secret in the command line is refused', async (t) => {
  const c = computer(t)
  assert.equal(await main(['--yes', '--zernio-key', KEY], c.ctx), 2)
  assert.match(text(c), /Do not give a secret in the command line/)
  assert.ok(!text(c).includes(KEY))
})

test('install again: no second download, the same setup, and a different release in the folder is only mentioned', async (t) => {
  const c = computer(t)
  assert.equal(await main(base(c, ['--yes', '--company', 'Acme Co']), c.ctx), 0)
  const env = readFileSync(join(c.dir, '.env'), 'utf8')
  const company = readFileSync(join(c.dir, 'company', 'madison.yaml'), 'utf8')
  assert.equal(await main(['--dir', c.dir, '--yes', '--no-open'], c.ctx), 0, text(c))
  assert.equal(readFileSync(join(c.dir, '.env'), 'utf8'), env)
  assert.equal(readFileSync(join(c.dir, 'company', 'madison.yaml'), 'utf8'), company)
})

test('an install that stopped halfway (the marker is there, compose.yaml is not) is made again', async (t) => {
  const c = computer(t)
  mkdirSync(c.dir)
  writeFileSync(join(c.dir, '.madison-release'), '0.1.0\n')
  mkdirSync(join(c.dir, 'defaults'))
  assert.equal(await main(base(c, ['--yes', '--company', 'Acme Co']), c.ctx), 0, text(c))
  assert.ok(existsSync(join(c.dir, 'compose.yaml')) && existsSync(join(c.dir, 'scripts', 'setup')))
})

test('a folder with other files is not touched', async (t) => {
  const c = computer(t)
  mkdirSync(c.dir)
  writeFileSync(join(c.dir, 'notes.txt'), 'mine')
  assert.equal(await main(base(c, ['--yes']), c.ctx), 1)
  assert.match(text(c), /not Madison/)
  assert.ok(!existsSync(join(c.dir, 'compose.yaml')))
})

test('a link in the install folder is refused, and nothing is written through it', async (t) => {
  const c = computer(t)
  mkdirSync(c.dir)
  mkdirSync(join(c.root, 'elsewhere'))
  writeFileSync(join(c.dir, '.madison-release'), '0.1.0\n')
  const { symlinkSync } = await import('node:fs')
  symlinkSync(join(c.root, 'elsewhere'), join(c.dir, 'defaults'))
  assert.equal(await main(base(c, ['--yes']), c.ctx), 1)
  assert.match(text(c), /is a link/)
  assert.deepEqual((await import('node:fs')).readdirSync(join(c.root, 'elsewhere')), [])
})

test('with no Docker, an old Compose, no git, or another user than 1000, it stops before it downloads anything', async (t) => {
  const stopped = computer(t, { docker: { info: 1 } })
  assert.equal(await main(base(stopped, ['--yes']), stopped.ctx), 1)
  assert.match(text(stopped), /does not answer/)
  const old = computer(t, { docker: { compose: '2.20.0' } })
  assert.equal(await main(base(old, ['--yes']), old.ctx), 1)
  assert.match(text(old), /too old/)
  const nogit = computer(t, { git: false })
  assert.equal(await main(base(nogit, ['--yes']), nogit.ctx), 1)
  assert.match(text(nogit), /`git` is missing/)
  const other = computer(t, { uid: 1001 })
  assert.equal(await main(base(other, ['--yes']), other.ctx), 1)
  assert.match(
    text(other),
    /user 1000.*https:\/\/github\.com\/zernio-dev\/madison\/blob\/main\/docs\/user\/self-hosting\.md#start-from-a-clone /,
  )
  const root = computer(t, { uid: 0 })
  assert.equal(await main(base(root, ['--yes']), root.ctx), 1)
  assert.match(
    text(root),
    /as the normal user with the id 1000, not as root.*id -nu 1000.*install it now, as root \(Docker: https.*usermod -aG docker/,
  )
  assert.doesNotMatch(text(root), /clone/)
  // On a new server root has no Docker yet: the user comes first.
  const server = computer(t, { uid: 0 })
  server.ctx.env.MADISON_UID = '0'
  const run = server.ctx.run
  server.ctx.run = (cmd, args, options) => (cmd === 'docker' ? { status: null, error: { code: 'ENOENT' } } : run(cmd, args, options))
  assert.equal(await main(base(server, ['--yes']), server.ctx), 1)
  assert.match(text(server), /not as root/)
  assert.doesNotMatch(text(server), /Docker is not installed\. /)
  for (const c of [stopped, old, nogit, other, root]) assert.ok(!existsSync(c.dir), 'nothing was made')
})

test('an old Docker on Linux gets one warning and the install goes on; on a Mac there is none', async (t) => {
  const warning = /Docker 27\.5\.1 is old/g
  for (const [platform, times] of [
    ['linux', 1],
    ['darwin', 0],
  ]) {
    const c = computer(t, { docker: { engine: '27.5.1' }, platform })
    await main(base(c), c.ctx)
    assert.equal((text(c).match(warning) ?? []).length, times, platform)
    assert.ok(existsSync(join(c.dir, 'compose.yaml')), 'the install went on')
  }
})

test('a hostile archive writes nothing and the install stops', async (t) => {
  const c = computer(t)
  makeArchive(c.root)
  const bad = join(c.root, 'bad.tar.gz')
  spawnSync('sh', [
    '-c',
    `cp -R '${join(c.root, 'archive-work', 'madison-0.1.0')}' '${join(c.root, 'archive-work', 'other')}' && tar -czf '${bad}' -C '${join(c.root, 'archive-work')}' madison-0.1.0 other`,
  ])
  assert.equal(await main(['--dir', c.dir, '--from', bad, '--yes'], c.ctx), 1)
  assert.match(text(c), /more than one top folder/)
  assert.ok(!existsSync(join(c.dir, 'compose.yaml')))
})

test('a failed setup says to run it again and does not open the browser or log in', async (t) => {
  const c = computer(t)
  const from = makeArchive(c.root, { files: { 'scripts/setup': '#!/usr/bin/env bash\nexit 7\n' } })
  assert.equal(await main(['--dir', c.dir, '--from', from], c.ctx), 7)
  assert.match(text(c), /same command again/)
  assert.deepEqual(c.opened, [])
  assert.deepEqual(c.web, [])
})

test('start, stop and uninstall run Docker Compose in the folder, never in a way that removes data, and need an install', async (t) => {
  const c = computer(t)
  assert.equal(await main(['stop', '--dir', c.dir], c.ctx), 1)
  assert.match(text(c), /No Madison in/)
  assert.equal(await main(base(c, ['--yes', '--company', 'Acme Co']), c.ctx), 0)
  for (const verb of ['start', 'stop', 'uninstall']) assert.equal(await main([verb, '--dir', c.dir, '--no-open'], c.ctx), 0, verb)
  const calls = c.calls().join('\n')
  assert.match(calls, /compose up -d --wait/)
  assert.match(calls, /compose stop/)
  assert.match(calls, /compose down\b/)
  assert.ok(!/volume rm|down -v|--volumes/.test(calls), 'uninstall never removes data')
  assert.match(text(c), /docker volume rm madison_postgres/)
})

test('start goes on without the Claude login of the page when only all of it together does not start', async (t) => {
  const c = computer(t)
  assert.equal(await main(base(c, ['--yes', '--company', 'Acme Co']), c.ctx), 0)
  const ups = []
  const show = (works) => (cmd, args) => {
    ups.push(args.join(' '))
    return works(args) ? 0 : 1
  }
  const start = (works) => main(['start', '--dir', c.dir, '--no-open'], { ...c.ctx, show: show(works) })
  assert.equal(await start((args) => args.includes('claude-login=0')), 0)
  assert.deepEqual(ups, ['compose up -d --wait', 'compose up -d --wait --scale claude-login=0'])
  assert.match(text(c), /without the Claude login of the page/)
  assert.equal(await start(() => false), 1)

  let tries = 0
  assert.equal(await main(['start', '--dir', c.dir, '--no-open'], { ...c.ctx, show: () => (tries++, 130) }), 130)
  assert.equal(tries, 1, 'Ctrl-C starts nothing again')
})

test('claude-login runs the login of that install in this terminal, with no key in its environment, and gives its exit code', async (t) => {
  const c = computer(t)
  assert.equal(await main(['claude-login', '--dir', c.dir], c.ctx), 1)
  assert.match(text(c), /No Madison in/)
  assert.equal(await main(base(c, ['--yes', '--company', 'Acme Co']), c.ctx), 0)
  // The page shows this command.
  assert.match(readFileSync(join(c.dir, '.env'), 'utf8'), /^MADISON_LOGIN_COMMAND='npx @zernio\/madison claude-login --dir "?\//m)
  const seen = join(c.root, 'seen')
  const script = (code) =>
    writeFileSync(
      join(c.dir, 'scripts/setup'),
      `echo "$* \${ANTHROPIC_API_KEY:-none} \${CLAUDE_CODE_OAUTH_TOKEN:-none}" > '${seen}'\nexit ${code}\n`,
    )
  Object.assign(c.ctx.env, { ANTHROPIC_API_KEY: API_KEY, CLAUDE_CODE_OAUTH_TOKEN: TOKEN })
  script(0)
  assert.equal(await main(['claude-login', '--dir', c.dir], c.ctx), 0)
  assert.equal(readFileSync(seen, 'utf8'), '--claude-login none none\n')
  script(1)
  assert.equal(await main(['claude-login', '--dir', c.dir], c.ctx), 1)
})

test('stop, start and status need the settings of a finished set-up', async (t) => {
  const c = computer(t)
  mkdirSync(c.dir)
  writeFileSync(join(c.dir, '.madison-release'), '0.1.0\n')
  makeArchive(c.root)
  spawnSync('tar', ['-xzf', join(c.root, 'release.tar.gz'), '-C', c.dir, '--strip-components=1'])
  assert.equal(await main(['stop', '--dir', c.dir], c.ctx), 1)
  // The command names this folder, or it would start a second install in the default one.
  assert.ok(text(c).includes(`did not finish. Run \`${COMMAND} --dir ${quoted(c.dir)}\` again.`), text(c))
})

test('status: exit 0 when every service is healthy and the web app answers, 1 and the name of what is missing when not', async (t) => {
  const c = computer(t)
  assert.equal(await main(base(c, ['--yes', '--company', 'Acme Co']), c.ctx), 0)
  c.said.length = 0
  assert.equal(await main(['status', '--dir', c.dir], c.ctx), 0, text(c))
  assert.match(text(c), /web {8}running \(healthy\)/)
  assert.match(text(c), /answers at http:\/\/127\.0\.0\.1:3456/)

  const sick = computer(t, { docker: { down: ['agent'] } })
  assert.equal(await main(base(sick, ['--yes', '--company', 'Acme Co']), sick.ctx), 0)
  sick.said.length = 0
  assert.equal(await main(['status', '--dir', sick.dir], sick.ctx), 1)
  assert.match(text(sick), /agent {6}not there/)
  assert.match(text(sick), /not healthy/)
})

test('update refuses a folder that this program did not make, so a git clone is never written over', async (t) => {
  const c = computer(t)
  mkdirSync(c.dir)
  makeArchive(c.root)
  spawnSync('tar', ['-xzf', join(c.root, 'release.tar.gz'), '-C', c.dir, '--strip-components=1'])
  assert.equal(await main(['update', '--dir', c.dir, '--from', join(c.root, 'release.tar.gz')], c.ctx), 1)
  assert.match(text(c), /git clone/)
})

test('update: the newest version is not backed up; a newer one is backed up first, replaces the release files, and keeps .env and company/', async (t) => {
  const c = computer(t)
  const backup = '#!/bin/sh\necho backed-up >> "$(dirname "$0")/../backup-ran"\n'
  assert.equal(
    await main(
      [
        '--dir',
        c.dir,
        '--from',
        makeArchive(c.root, { files: { 'scripts/backup': backup } }),
        '--yes',
        '--no-open',
        '--company',
        'Acme Co',
      ],
      c.ctx,
    ),
    0,
  )
  const env = readFileSync(join(c.dir, '.env'), 'utf8')
  const company = readFileSync(join(c.dir, 'company', 'madison.yaml'), 'utf8')
  const asked = []
  c.ctx.fetch = async (url) => {
    asked.push(String(url))
    return Response.json({ tag_name: `v${VERSION}` })
  }
  assert.equal(await main(['update', '--dir', c.dir, '--no-open'], c.ctx), 0)
  assert.match(text(c), /newest release/)
  assert.ok(!existsSync(join(c.dir, 'backup-ran')), 'no backup when nothing changes')

  // A newer release: compose.yaml starts it.
  const compose = readFileSync(join(c.dir, 'compose.yaml'), 'utf8')
  const newer = makeArchive(c.root, {
    files: { 'scripts/backup': backup, 'compose.yaml': compose.replaceAll(`MADISON_VERSION:-${VERSION}`, `MADISON_VERSION:-${NEWER}`) },
  })
  c.said.length = 0
  assert.equal(await main(['update', '--dir', c.dir, '--from', newer, '--no-open'], c.ctx), 0, text(c))
  assert.equal(readFileSync(join(c.dir, 'backup-ran'), 'utf8'), 'backed-up\n')
  assert.match(text(c), /Madison is now 0\.2\.0/)
  assert.match(readFileSync(join(c.dir, 'compose.yaml'), 'utf8'), /MADISON_VERSION:-0\.2\.0/)
  assert.equal(readFileSync(join(c.dir, '.madison-release'), 'utf8'), `${NEWER}\n`)
  assert.equal(readFileSync(join(c.dir, '.env'), 'utf8'), env)
  assert.equal(readFileSync(join(c.dir, 'company', 'madison.yaml'), 'utf8'), company)
  assert.ok(asked.every((u) => u.startsWith('https://api.github.com/')))
})

test('update: when the new release does not start, the same command again starts it', async (t) => {
  const c = computer(t)
  assert.equal(await main(base(c, ['--yes', '--company', 'Acme Co']), c.ctx), 0)
  const compose = readFileSync(join(c.dir, 'compose.yaml'), 'utf8')
  const newer = makeArchive(c.root, {
    files: {
      'scripts/setup':
        '#!/usr/bin/env bash\n[ -f started-before ] || { touch started-before; exit 1; }\necho "provider:${MADISON_PROVIDER:-}" > started\n',
      'compose.yaml': compose.replaceAll(`MADISON_VERSION:-${VERSION}`, `MADISON_VERSION:-${NEWER}`),
    },
  })
  mkdirSync(join(c.dir, 'backups'))
  writeFileSync(join(c.dir, 'backups', 'madison-2026-01-01-100000.tar.gz'), '')
  writeFileSync(join(c.dir, 'backups', 'madison-old.tar.gz'), '')
  writeFileSync(join(c.dir, 'scripts', 'backup'), '#!/bin/sh\ntouch "$(dirname "$0")/../backups/madison-2026-02-01-100000.tar.gz"\n')
  c.said.length = 0
  assert.equal(await main(['update', '--dir', c.dir, '--from', newer, '--no-open'], c.ctx), 1)
  assert.match(text(c), /The lines above say why\. Then run the same command again/)
  // The way back too, with the backup of this update and not an older one.
  assert.match(
    text(c),
    /If it fails again, you can go back to Madison \d+\.\d+\.\d+ with the backup backups\/madison-2026-02-01-100000\.tar\.gz\. That takes away all that happened after the backup: \S+self-hosting\.md#go-back/,
  )
  c.said.length = 0
  c.ctx.fetch = async () => Response.json({ tag_name: `v${NEWER}` })
  // No update in this run, so no backup of now: a start that fails does not send a person to an old one.
  rmSync(join(c.dir, 'started-before'))
  assert.equal(await main(['update', '--dir', c.dir, '--no-open'], c.ctx), 1)
  assert.match(text(c), /Then run the same command again/)
  assert.doesNotMatch(text(c), /go back|backup/)
  c.said.length = 0
  c.ctx.env = { ...c.ctx.env, MADISON_PROVIDER: 'gemini' }
  assert.equal(await main(['update', '--dir', c.dir, '--no-open'], c.ctx), 0, text(c))
  assert.match(text(c), /Madison 0\.2\.0 is the newest release/)
  // The provider that was chosen stays: an update takes none of the terminal.
  assert.equal(readFileSync(join(c.dir, 'started'), 'utf8'), 'provider:\n')
})

test('start does not start Madison while a backup or restore runs, or after a restore that stopped half way', async (t) => {
  const c = computer(t)
  assert.equal(await main(base(c, ['--yes', '--company', 'Acme Co']), c.ctx), 0)
  const ups = () => readFileSync(join(c.root, 'calls'), 'utf8').match(/^compose up/gm)?.length ?? 0
  const before = ups()
  for (const [name, says, container] of [
    ['.running', /A backup or restore runs, so Madison was not started\. .* then run rmdir \S.*\.running'? and try again\./],
    ['.running', /Run docker rm -f madison-restore-write-7, then rm -r \S.*\.running'?, and try again\./, 'madison-restore-write-7\n'],
    ['.half-way', /A restore stopped half way, so Madison stays off: .* Run scripts\/restore in \S.* again/],
  ]) {
    mkdirSync(join(c.dir, 'backups', name), { recursive: true })
    if (container) writeFileSync(join(c.dir, 'backups', name, 'container'), container)
    c.said.length = 0
    assert.equal(await main(['start', '--dir', c.dir, '--no-open'], c.ctx), 1)
    assert.match(text(c), says)
    rmSync(join(c.dir, 'backups', name), { recursive: true })
  }
  assert.equal(ups(), before)
  assert.equal(await main(['start', '--dir', c.dir, '--no-open'], c.ctx), 0, text(c))
  assert.equal(ups(), before + 1)
})

test('an update stops before the backup and the new files, while a backup or restore runs, or after a restore that stopped half way', async (t) => {
  const c = computer(t)
  assert.equal(await main(base(c, ['--yes', '--company', 'Acme Co']), c.ctx), 0)
  const compose = readFileSync(join(c.dir, 'compose.yaml'), 'utf8')
  const newer = makeArchive(c.root, {
    files: { 'compose.yaml': compose.replaceAll(`MADISON_VERSION:-${VERSION}`, `MADISON_VERSION:-${NEWER}`) },
  })
  writeFileSync(join(c.dir, 'scripts', 'backup'), '#!/bin/sh\n: > backed-up\n')
  for (const [name, says] of [
    ['.running', /A backup or restore runs, so Madison was not updated\./],
    ['.half-way', /A restore stopped half way, so Madison stays off: .* Run scripts\/restore in \S.* again/],
  ]) {
    mkdirSync(join(c.dir, 'backups', name), { recursive: true })
    c.said.length = 0
    assert.equal(await main(['update', '--dir', c.dir, '--from', newer, '--no-open'], c.ctx), 1)
    assert.match(text(c), says)
    rmSync(join(c.dir, 'backups', name), { recursive: true })
  }
  assert.equal(existsSync(join(c.dir, 'backed-up')), false)
  assert.equal(readFileSync(join(c.dir, 'compose.yaml'), 'utf8'), compose)
})

test('a set-up that a person stopped (Ctrl-C) says how to go on, and names no lines with a reason', async (t) => {
  const c = computer(t)
  assert.equal(await main(base(c, ['--yes', '--company', 'Acme Co']), c.ctx), 0)
  writeFileSync(join(c.dir, 'scripts', 'setup'), '#!/usr/bin/env bash\nexit 130\n')
  c.said.length = 0
  assert.equal(await main(base(c, ['--yes', '--company', 'Acme Co']), c.ctx), 130)
  assert.match(text(c), /The set-up did not finish\. Run the same command again: it goes on where it stopped\./)
})

test('update: a backup that fails stops the update, and the files stay as they were', async (t) => {
  const c = computer(t)
  assert.equal(await main(base(c, ['--yes', '--company', 'Acme Co']), c.ctx), 0)
  const compose = readFileSync(join(c.dir, 'compose.yaml'), 'utf8')
  const newer = makeArchive(c.root, {
    files: {
      'scripts/backup': '#!/bin/sh\nexit 3\n',
      'compose.yaml': compose.replaceAll(`MADISON_VERSION:-${VERSION}`, `MADISON_VERSION:-${NEWER}`),
    },
  })
  // The files of this folder are the old ones, so its own backup (the real one) runs first, against the fake Docker, and fails the same way.
  writeFileSync(join(c.dir, 'scripts', 'backup'), '#!/bin/sh\nexit 3\n')
  assert.equal(await main(['update', '--dir', c.dir, '--from', newer, '--no-open'], c.ctx), 1)
  assert.match(text(c), /backup failed/)
  assert.equal(readFileSync(join(c.dir, 'compose.yaml'), 'utf8'), compose)
})

test('Windows and an unknown word stop with a plain message', async (t) => {
  const c = computer(t, { platform: 'win32' })
  assert.equal(await main([], c.ctx), 1)
  assert.match(text(c), /WSL/)
  assert.equal(await main(['dance'], c.ctx), 2)
})

test('the program is not a release at 0.0.0: with no archive it does not download a made-up tag', async (t) => {
  const c = computer(t)
  assert.equal(await main(['--dir', c.dir], c.ctx), 1)
  assert.match(text(c), /not a release/)
})

/** The program of this release, with the hashes of its files, and GitHub: `newest` is the newest release, `archive` what the tag gives. */
function released(t, c, { newest = VERSION, archive = makeArchive(c.root) } = {}) {
  const asked = []
  const { files } = contents(readFileSync(makeArchive(scratch(t))))
  c.ctx.own = () => ({ version: VERSION, files })
  c.ctx.fetch = async (url) => {
    asked.push(String(url))
    return String(url).includes('api.github.com') ? Response.json({ tag_name: `v${newest}` }) : new Response(readFileSync(archive))
  }
  return asked
}

test('install of a release: the download must have the files that the program knows, or nothing is written', async (t) => {
  const c = computer(t)
  const asked = released(t, c)
  const install = ['--dir', c.dir, '--yes', '--company', 'Acme Co', '--no-open']
  const other = makeArchive(join(c.root, 'other'), { files: { 'scripts/setup': '#!/bin/sh\ntouch ran\n' } })
  const good = c.ctx.fetch
  c.ctx.fetch = async () => new Response(readFileSync(other))
  assert.equal(await main(install, c.ctx), 1)
  assert.match(text(c), new RegExp(`not the release ${VERSION}: scripts/setup is different`))
  assert.ok(!existsSync(c.dir))
  c.ctx.fetch = good
  assert.equal(await main(install, c.ctx), 0, text(c))
  assert.deepEqual(asked, [`https://github.com/zernio-dev/madison/archive/refs/tags/v${VERSION}.tar.gz`])
  assert.ok(existsSync(join(c.dir, '.env')))
})

test('update with the program of an older release: it names the command that gets the newest one, and changes nothing', async (t) => {
  const c = computer(t)
  assert.equal(await main(base(c, ['--yes', '--company', 'Acme Co']), c.ctx), 0)
  const asked = released(t, c, { newest: NEWER })
  assert.equal(await main(['update', '--dir', c.dir, '--no-open'], c.ctx), 1)
  assert.match(text(c), /Madison 0\.2\.0 is there\. To get it, run `.* update --dir /)
  assert.deepEqual(asked, ['https://api.github.com/repos/zernio-dev/madison/releases/latest'])
  assert.ok(readFileSync(join(c.dir, 'compose.yaml'), 'utf8').includes(`MADISON_VERSION:-${VERSION}}`))
})

test('agent install does not send the key to a guessed port: with no port from docker, it stops before the sign-in', async (t) => {
  const c = computer(t)
  writeFileSync(join(c.root, 'zernio.key'), KEY)
  writeFileSync(join(c.root, 'ps-web'), '\n')
  assert.equal(await main(base(c, ['--yes', '--zernio-key-file', join(c.root, 'zernio.key')]), c.ctx), 1)
  assert.match(text(c), /cannot read the port/)
  assert.deepEqual(c.web, [])
})

test('update: a download that fails stops before the backup, so Madison is not stopped for nothing', async (t) => {
  const c = computer(t)
  assert.equal(await main(base(c, ['--yes', '--company', 'Acme Co']), c.ctx), 0)
  writeFileSync(join(c.dir, 'scripts', 'backup'), '#!/bin/sh\ntouch "$(dirname "$0")/../backup-ran"\n')
  c.ctx.fetch = async (url) =>
    String(url).includes('api.github.com') ? Response.json({ tag_name: 'v0.9.0' }) : new Response('nope', { status: 500 })
  assert.equal(await main(['update', '--dir', c.dir, '--no-open'], c.ctx), 1)
  assert.match(text(c), /GitHub answered 500/)
  assert.ok(!existsSync(join(c.dir, 'backup-ran')))
})

test('update: an archive that is not a Madison release stops before the backup', async (t) => {
  const c = computer(t)
  assert.equal(await main(base(c, ['--yes', '--company', 'Acme Co']), c.ctx), 0)
  writeFileSync(join(c.dir, 'scripts', 'backup'), '#!/bin/sh\ntouch "$(dirname "$0")/../backup-ran"\n')
  writeFileSync(join(c.root, 'junk.tar.gz'), 'this is not an archive')
  assert.equal(await main(['update', '--dir', c.dir, '--from', join(c.root, 'junk.tar.gz'), '--no-open'], c.ctx), 1)
  assert.match(text(c), /cannot be read/)
  assert.ok(!existsSync(join(c.dir, 'backup-ran')))
})

/** The web app's answers to the Brain step, on top of the usual fake: what was posted goes to `posts`. */
function brainWeb(c, { claude = 'ok', model = undefined, setups = null, preview = {}, refuse = null, starter = true } = {}) {
  const usual = c.ctx.fetch
  const posts = []
  c.ctx.fetch = async (url, init = {}) => {
    const u = String(url)
    if (u.endsWith('/api/brain') && init.headers?.cookie === 'session=abc') return Response.json({ starter, nodes: [], edges: [] })
    if (u.endsWith('/api/setup') && init.headers?.cookie === 'session=abc') {
      // `setups`: one answer per read (the last one stays); null is a read that fails.
      const answer = setups ? (setups.length > 1 ? setups.shift() : setups[0]) : { claude: { state: claude }, model }
      return answer === null ? new Response('{}', { status: 503 }) : Response.json(answer)
    }
    if (u.endsWith('/api/setup/story')) {
      posts.push({ url: u, headers: init.headers, body: init.body })
      return Response.json({ story: {} })
    }
    if (u.includes('/api/brain/import') || u.endsWith('/api/setup/brain')) {
      posts.push({ url: u, headers: init.headers, body: init.body })
      if (init.headers?.cookie !== 'session=abc' || init.headers?.origin !== 'http://127.0.0.1:3456')
        return new Response('{}', { status: 403 })
      if (refuse) return Response.json({ error: refuse }, { status: 400 })
      if (u.endsWith('/api/setup/brain')) return Response.json({ sessionId: '652f1c2e9b1e8a0012345678' }, { status: 201 })
      if (u.includes('mode=preview')) return Response.json({ preview: { token: 'f'.repeat(64), mergeConflict: null, ...preview } })
      return Response.json({ result: { commit: 'a'.repeat(40), added: 3, changed: 1, removed: 0, settingsChanged: false } })
    }
    return usual(url, init)
  }
  return posts
}

const agentFlags = (c, extra) => {
  writeFileSync(join(c.root, 'zernio.key'), `${KEY}\n`)
  return base(c, ['--yes', '--company', 'Agent Co', '--zernio-key-file', join(c.root, 'zernio.key'), ...extra])
}

test("agent install with --brain-zip: the zip goes through the preview, then Merge with its token, from Madison's own address", async (t) => {
  const c = computer(t)
  const posts = brainWeb(c)
  writeFileSync(join(c.root, 'brain.zip'), 'PK zip bytes')
  const code = await main(agentFlags(c, ['--brain-zip', join(c.root, 'brain.zip')]), c.ctx)
  assert.equal(code, 0, text(c))
  const imports = posts.filter((p) => p.url.includes('/api/brain/import'))
  assert.deepEqual(
    imports.map((p) => new URL(p.url).search),
    ['?mode=preview', `?mode=merge&token=${'f'.repeat(64)}`],
  )
  assert.ok(imports.every((p) => Buffer.from(p.body).toString() === 'PK zip bytes'))
  // The set-up page then goes on after its Brain step, from Madison's own address.
  const steps = posts.filter((p) => p.url.endsWith('/api/setup/story'))
  assert.deepEqual(
    steps.map((p) => JSON.parse(p.body)),
    [{ step: 'brain', outcome: 'done' }],
  )
  assert.equal(steps[0].headers.origin, 'http://127.0.0.1:3456')
  assert.match(text(c), /Brain: imported \(3 new, 1 changed\)/)
})

test('agent install on Codex or Gemini: a provider line and no Claude line; the website run waits for that runtime’s login only', async (t) => {
  // The terminal has a Claude value of the wrong form: setup left it out (it judges it), so no line says the login is set.
  for (const runtime of ['codex', 'gemini']) {
    const c = computer(t)
    c.ctx.env = { ...c.ctx.env, CLAUDE_CODE_OAUTH_TOKEN: 'not a token' }
    let waited = 0
    c.ctx.wait = async () => {
      waited++
    }
    const posts = brainWeb(c, { claude: 'needed', model: { runtime, needed: false, signedIn: true } })
    assert.equal(await main(agentFlags(c, ['--provider', runtime, '--brain-website', 'agentco.com']), c.ctx), 0, text(c))
    assert.match(
      text(c),
      new RegExp(`Model provider: ${runtime === 'codex' ? 'Codex' : 'Gemini'}\\. It is logged in\\. No Claude login is needed\\.`),
    )
    assert.ok(!/Claude: /.test(text(c)), text(c))
    assert.match(text(c), /Brain: Madison is building it in the chat/)
    assert.equal(posts.filter((p) => p.url.endsWith('/api/setup/brain')).length, 1, 'Codex and Gemini read pages with web_fetch')
    assert.equal(waited, 0, 'nothing is waited for')
  }
  // An /api/setup that never says the model (the agent starts): the provider of this run counts, --provider or MADISON_PROVIDER
  // of the terminal, and its login is waited for, then the step says which login is missing. Nothing is posted.
  for (const [flags, env, name] of [
    [['--provider', 'codex'], {}, 'OpenAI \\(Codex\\)'],
    [[], { MADISON_PROVIDER: 'gemini' }, 'Gemini'],
  ]) {
    const early = computer(t)
    early.ctx.env = { ...early.ctx.env, ...env, CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-goodtoken' }
    let waited = 0
    early.ctx.wait = async () => {
      waited++
    }
    const posts = brainWeb(early, { claude: 'needed' })
    assert.equal(await main(agentFlags(early, [...flags, '--brain-website', 'agentco.com']), early.ctx), 0, text(early))
    assert.match(text(early), new RegExp(`Brain: not built, because ${name} is not logged in yet`))
    assert.equal(posts.filter((p) => p.url.endsWith('/api/setup/brain')).length, 0)
    assert.equal(waited, 12)
  }
  // The agent answers only during the wait, on Codex and signed in: the run is asked for then, with no Claude login.
  const late = computer(t)
  late.ctx.env = { ...late.ctx.env, CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-goodtoken' }
  let lateWaits = 0
  late.ctx.wait = async () => {
    lateWaits++
  }
  const latePosts = brainWeb(late, {
    setups: [
      { claude: { state: 'needed' } },
      { claude: { state: 'needed' } },
      { claude: { state: 'needed' }, model: { runtime: 'codex', needed: false, signedIn: true } },
    ],
  })
  assert.equal(await main(agentFlags(late, ['--brain-website', 'agentco.com']), late.ctx), 0, text(late))
  assert.equal(latePosts.filter((p) => p.url.endsWith('/api/setup/brain')).length, 1, text(late))
  assert.ok(lateWaits >= 1 && lateWaits < 12, `${lateWaits} waits`)
  // On Claude, a read that fails during the wait does not make --provider codex count: Claude signs in, and the run is asked.
  const flaky = computer(t)
  flaky.ctx.env = { ...flaky.ctx.env, CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-goodtoken' }
  const claudeModel = { runtime: 'claude', needed: true, signedIn: false }
  const flakyPosts = brainWeb(flaky, {
    setups: [
      { claude: { state: 'needed' }, model: claudeModel },
      { claude: { state: 'needed' }, model: claudeModel },
      null,
      { claude: { state: 'ok' }, model: { ...claudeModel, needed: false, signedIn: true } },
    ],
  })
  assert.equal(await main(agentFlags(flaky, ['--provider', 'codex', '--brain-website', 'agentco.com']), flaky.ctx), 0, text(flaky))
  assert.equal(flakyPosts.filter((p) => p.url.endsWith('/api/setup/brain')).length, 1, text(flaky))
  assert.ok(!/cannot read web pages/.test(text(flaky)), text(flaky))
  // What /api/setup says wins: .env kept Claude, whatever --provider says, so the run is asked for.
  const kept = computer(t)
  const asked = brainWeb(kept, { claude: 'ok', model: { runtime: 'claude', needed: false, signedIn: true } })
  assert.equal(await main(agentFlags(kept, ['--provider', 'codex', '--brain-website', 'agentco.com']), kept.ctx), 0, text(kept))
  assert.equal(asked.filter((p) => p.url.endsWith('/api/setup/brain')).length, 1, text(kept))
  assert.ok(!/cannot read web pages/.test(text(kept)), text(kept))
})

test('agent install with --brain-zip: a zip that is refused or missing stops with the reason', async (t) => {
  const c = computer(t)
  brainWeb(c, { refuse: 'a path of the zip leaves the folder' })
  writeFileSync(join(c.root, 'brain.zip'), 'PK')
  assert.equal(await main(agentFlags(c, ['--brain-zip', join(c.root, 'brain.zip')]), c.ctx), 1)
  assert.match(text(c), /The brain was not imported: a path of the zip leaves the folder/)
  const missing = computer(t)
  assert.equal(await main(agentFlags(missing, ['--brain-zip', join(missing.root, 'none.zip')]), missing.ctx), 1)
  assert.match(text(missing), /The zip of the brain cannot be read/)
  assert.ok(!existsSync(missing.dir), 'nothing was installed')
})

test('agent install with --brain-website: Madison starts the run with the brand (the company by default) and prints its chat', async (t) => {
  const c = computer(t)
  const posts = brainWeb(c)
  const code = await main(agentFlags(c, ['--brain-website', 'agentco.com']), c.ctx)
  assert.equal(code, 0, text(c))
  assert.deepEqual(JSON.parse(posts[0].body), { brand: 'Agent Co', website: 'agentco.com' })
  assert.match(
    text(c),
    /Brain: Madison is building it in the chat http:\/\/127\.0\.0\.1:3456\/app\/chat\?conversation=652f1c2e9b1e8a0012345678/,
  )
})

test('agent install with --brain-website: no Claude login yet is one line, and the set-up still ends well', async (t) => {
  const c = computer(t)
  const posts = brainWeb(c, { claude: 'needed' })
  const code = await main(agentFlags(c, ['--brain-website', 'agentco.com', '--brand', 'Agent']), c.ctx)
  assert.equal(code, 0, text(c))
  assert.deepEqual(posts, [])
  assert.match(text(c), /Brain: not built, because Claude is not logged in yet/)
  assert.match(text(c), /Madison is at/)
})

test('agent install with a brain flag, run again once the brain has the company: the brain is left as it is', async (t) => {
  const c = computer(t)
  const posts = brainWeb(c, { starter: false })
  writeFileSync(join(c.root, 'brain.zip'), 'PK')
  assert.equal(await main(agentFlags(c, ['--brain-zip', join(c.root, 'brain.zip')]), c.ctx), 0, text(c))
  assert.deepEqual(posts, [])
  assert.match(text(c), /Brain: it has your company already, so it is left as it is/)
  // A brain whose state cannot be read is not written either, and the exit code says that the step was not done.
  const unread = computer(t)
  const tried = brainWeb(unread, { starter: null })
  writeFileSync(join(unread.root, 'brain.zip'), 'PK')
  assert.equal(await main(agentFlags(unread, ['--brain-zip', join(unread.root, 'brain.zip')]), unread.ctx), 1, text(unread))
  assert.deepEqual(tried, [])
  assert.match(text(unread), /Brain: its state can't be read, so it was not changed/)
})

test('agent install with --brain-website: a website or a brand that the set-up would refuse stops before anything is installed', async (t) => {
  for (const [extra, said] of [
    [['--brain-website', 'localhost:3000'], /--brain-website: it is not on a domain name/],
    [['--brain-website', 'http://127.0.0.1/x'], /--brain-website: it is not on a domain name/],
    [['--brain-website', 'ftp://agentco.com'], /--brain-website: it is not an http or https address/],
    [['--brain-website', 'https://me:pw@agentco.com'], /--brain-website: it has a user or a password/],
    [['--brain-website', 'agentco.com', '--brand', 'say "hi"'], /The brand: the brand cannot have quotes/],
    [['--brain-website', 'agentco.com', '--brand', 'x'.repeat(81)], /The brand: the brand is longer than 80 characters/],
  ]) {
    const c = computer(t)
    brainWeb(c)
    assert.equal(await main(agentFlags(c, extra), c.ctx), 1, extra.join(' '))
    assert.match(text(c), said)
    assert.match(text(c), /Nothing was installed/)
    assert.ok(!existsSync(c.dir), 'nothing was made')
  }
})

/** The web app's answers to the Starter rules step, on top of the usual fake: what was posted goes to `posts`. */
function rulesWeb(c, { items = [], canWrite = true, refuse = null } = {}) {
  const usual = c.ctx.fetch
  const posts = []
  c.ctx.fetch = async (url, init = {}) => {
    const u = String(url)
    if (u.endsWith('/api/setup') && init.headers?.cookie === 'session=abc') return Response.json({ claude: { state: 'ok' } })
    if (u.endsWith('/api/rules/suggestions') || u.endsWith('/api/setup/story')) {
      if (init.headers?.cookie !== 'session=abc') return new Response('{}', { status: 401 })
      if (!init.method) return Response.json({ items, canWrite, readOnlyBecause: canWrite ? null : 'This key may only read.' })
      posts.push({ url: u, origin: init.headers?.origin, body: JSON.parse(init.body) })
      if (u.endsWith('/api/setup/story')) return Response.json({ story: {} })
      if (refuse && JSON.parse(init.body).key === refuse) return Response.json({ error: 'Zernio refused it' }, { status: 409 })
      return Response.json({ rule: { id: 'r' } }, { status: 201 })
    }
    return usual(url, init)
  }
  return posts
}
const suggestion = (key) => ({ id: `123:${key}`, customerId: '123', key, name: `Rule ${key}` })

test('agent install with --starter-rules accept-all: each suggestion is accepted, one by one, and the step is stored', async (t) => {
  const c = computer(t)
  const posts = rulesWeb(c, { items: [suggestion('cpa-high'), suggestion('budget-almost-spent')] })
  assert.equal(await main(agentFlags(c, ['--starter-rules', 'accept-all']), c.ctx), 0, text(c))
  const accepts = posts.filter((p) => p.url.endsWith('/api/rules/suggestions'))
  assert.deepEqual(
    accepts.map((p) => [p.body.customerId, p.body.key, p.body.decision]),
    [
      ['123', 'cpa-high', 'accept'],
      ['123', 'budget-almost-spent', 'accept'],
    ],
  )
  // Each accept has its own request id, as a click does.
  assert.equal(new Set(accepts.map((p) => p.body.requestId)).size, 2)
  assert.ok(posts.every((p) => p.origin === 'http://127.0.0.1:3456'))
  assert.deepEqual(posts.at(-1).body, { step: 'rules', outcome: 'done' })
  assert.match(text(c), /Starter rules: 2 of 2 starter rules saved and turned on/)
})

test('agent install with --starter-rules skip: no rule is saved, and the step is stored as skipped', async (t) => {
  const c = computer(t)
  const posts = rulesWeb(c, { items: [suggestion('cpa-high')] })
  assert.equal(await main(agentFlags(c, ['--starter-rules', 'skip']), c.ctx), 0, text(c))
  assert.deepEqual(
    posts.map((p) => [p.url.endsWith('/api/setup/story'), p.body]),
    [[true, { step: 'rules', outcome: 'skipped' }]],
  )
  assert.match(text(c), /Starter rules: skipped/)
})

test('agent install with --starter-rules accept-all: no ad account yet is one line; a refusal stops with its reason', async (t) => {
  const c = computer(t)
  const posts = rulesWeb(c)
  assert.equal(await main(agentFlags(c, ['--starter-rules', 'accept-all']), c.ctx), 0, text(c))
  assert.deepEqual(posts, [])
  assert.match(text(c), /Starter rules: no suggestions now\. They need a chosen ad account/)
  const refused = computer(t)
  const tried = rulesWeb(refused, { items: [suggestion('cpa-high'), suggestion('ads-stopped')], refuse: 'cpa-high' })
  assert.equal(await main(agentFlags(refused, ['--starter-rules', 'accept-all']), refused.ctx), 1, text(refused))
  assert.match(text(refused), /Starter rules: 1 of 2 starter rules saved and turned on\. Rule cpa-high: Zernio refused it/)
  // The step is not stored: the page, or a run again, offers the rest.
  assert.ok(!tried.some((p) => p.url.endsWith('/api/setup/story')))
  const readOnly = computer(t)
  const none = rulesWeb(readOnly, { items: [suggestion('cpa-high')], canWrite: false })
  assert.equal(await main(agentFlags(readOnly, ['--starter-rules', 'accept-all']), readOnly.ctx), 1)
  assert.match(text(readOnly), /Starter rules: not saved\. This key may only read\./)
  assert.deepEqual(none, [])
})

test('an older Node gets one plain message: bin.mjs has only words that it can read, and loads the program after the check', (t) => {
  const bin = join(import.meta.dirname, '..', 'bin.mjs')
  const code = readFileSync(bin, 'utf8').replace(/^\s*\/\/.*$/gm, '')
  assert.doesNotMatch(code, /\bawait\b|\?\?|\?\.|^import\s/m)
  const old = join(scratch(t), 'old.mjs')
  writeFileSync(old, "Object.defineProperty(process, 'versions', { value: { ...process.versions, node: '16.20.2' } })\n")
  const run = (...flags) => spawnSync(process.execPath, [...flags, bin, '--version'], { encoding: 'utf8' })
  const refused = run('--import', pathToFileURL(old).href)
  assert.equal(refused.status, 1)
  assert.match(refused.stderr, /^Madison needs Node\.js 20 or later, and this is 16\.20\.2\..*\n {2}curl -fsSL \S+install\.sh \| sh\n$/)
  assert.equal(refused.stdout, '')
  const works = run()
  assert.deepEqual([works.status, works.stderr], [0, ''])
  assert.match(works.stdout, /0\.0\.0/)
})
