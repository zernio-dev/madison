import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { createSignInApp, readSignInSettings } from '../src/claude-sign-in-app.ts'
import {
  CallbackRelay,
  ClaudeSignIn,
  type ClaudeSignInOptions,
  isCallback,
  readSignInLink,
  signInEnv,
  type SignInState,
} from '../src/claude-sign-in.ts'

const ROOT = join(import.meta.dirname, '../../..')
const PORTS = { first: 28470, last: 28477 }
const link = (redirect: string, host = 'claude.com') =>
  `https://${host}/cai/oauth/authorize?code=true&redirect_uri=${encodeURIComponent(redirect)}&state=s`

test('only the link of the program itself is taken', () => {
  assert.equal(readSignInLink(link('http://localhost:28473/callback'), PORTS)?.port, 28473)
  assert.ok(readSignInLink(link('http://localhost:28470/callback', 'claude.ai'), PORTS))
  for (const wrong of [
    '',
    'not a link',
    link('http://localhost:28473/callback').replace('https:', 'http:'),
    link('http://localhost:28473/callback', 'claude.com.example.com'),
    link('http://localhost:28473/callback', 'example.com'),
    link('http://localhost:28473/callback', 'a@claude.com'),
    link('http://localhost:28478/callback'),
    link('http://localhost:28469/callback'),
    link('http://localhost/callback'),
    link('http://127.0.0.1:28473/callback'),
    link('http://localhost:28473/other'),
    link('https://platform.claude.com/oauth/code/callback'),
    'https://claude.com/cai/oauth/authorize',
  ])
    assert.equal(readSignInLink(wrong, PORTS), null, wrong)
})

test('the relay passes on only a browser that opens the callback', () => {
  const head = (first: string, ...lines: string[]) => [first, ...lines].join('\r\n')
  const good = 'GET /callback?code=a&state=b HTTP/1.1'
  assert.ok(isCallback(head(good, 'Host: localhost:28473'), 28473))
  assert.ok(isCallback(head(good, 'host: localhost:28473', 'Sec-Fetch-Dest: document'), 28473))
  for (const wrong of [
    head(good),
    head(good, 'Host: localhost:28474'),
    head(good, 'Host: evil.example:28473'),
    head(good, 'Host: localhost:28473', 'Host: evil.example'),
    head(good, 'Host: localhost:28473', 'Sec-Fetch-Dest: image'),
    head(good, 'Host: localhost:28473', 'Sec-Fetch-Dest: iframe'),
    head(good, 'Host: localhost:28473', 'Content-Length: 4'),
    head(good, 'Host: localhost:28473', 'Transfer-Encoding: chunked'),
    head(good.replace('GET', 'POST'), 'Host: localhost:28473'),
    head('GET /callback HTTP/1.1', 'Host: localhost:28473'),
    head('GET / HTTP/1.1', 'Host: localhost:28473'),
    head('GET /callback?a b HTTP/1.1', 'Host: localhost:28473'),
    head('GET /other?code=a HTTP/1.1', 'Host: localhost:28473'),
    head('GET http://claude.ai/callback?code=a HTTP/1.1', 'Host: localhost:28473'),
  ])
    assert.equal(isCallback(wrong, 28473), false, wrong)
})

test('the program gets none of the settings of Madison', () => {
  const given = { MADISON_AGENT_TOKEN: 'made-up', ANTHROPIC_API_KEY: 'made-up', DATABASE_URL: 'made-up', HTTPS_PROXY: 'http://proxy:1' }
  const passed = signInEnv(given, '/data/claude', '/app/claude-login-browser', '/tmp/x/link')
  assert.equal(passed.HTTPS_PROXY, 'http://proxy:1')
  assert.equal(passed.HOME, '/data/claude')
  assert.ok(!Object.values(passed).includes('made-up'))
})

// ---- With a stand-in for the program (.github/fake-model/claude)

/** With the node of this test: the program gets the PATH of the image, where node is in another folder than on some computers. */
const STAND_IN = join(mkdtempSync(join(tmpdir(), 'claude-login-test-')), 'claude')
writeFileSync(STAND_IN, `#!/bin/sh\nexec '${process.execPath}' '${join(ROOT, '.github/fake-model/claude')}' "$@"\n`)
chmodSync(STAND_IN, 0o755)

const open = new Set<ClaudeSignIn>()
after(() => {
  for (const signIn of open) signIn.close()
})

/** Linux answers on every address of 127.0.0.0/8, so 127.0.0.2 is "the address of the container" here. */
const OUTSIDE = '127.0.0.2'

function made(opts: Partial<ClaudeSignInOptions> = {}) {
  const home = mkdtempSync(join(tmpdir(), 'claude-login-test-'))
  const lines: string[] = []
  const signIn = new ClaudeSignIn({
    executable: STAND_IN,
    browser: join(ROOT, 'infra/docker/claude-login-browser'),
    home,
    env: { MADISON_AGENT_TOKEN: 'made-up' },
    ports: { first: 1024, last: 65_535 },
    log: (line) => lines.push(line),
    addresses: () => [OUTSIDE],
    ...opts,
  })
  open.add(signIn)
  return { signIn, home, lines, loggedIn: () => existsSync(join(home, '.claude')) }
}

const waitingOf = (state: SignInState) => {
  assert.equal(state.state, 'waiting', JSON.stringify(state))
  const { url } = state as Extract<SignInState, { state: 'waiting' }>
  const { port } = new URL(new URL(url).searchParams.get('redirect_uri')!)
  return { port: Number(port), key: new URL(url).searchParams.get('state')! }
}

const ended = (state: SignInState) => state.state !== 'waiting'
async function until(signIn: ClaudeSignIn, done: (state: SignInState) => boolean): Promise<SignInState> {
  for (let i = 0; i < 100; i++) {
    const state = signIn.report()
    if (done(state)) return state
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('the login did not end')
}

/** What a browser gets that opens `path`, or null when nothing answers. Raw, so that the host name is the one of the link. */
const visit = (port: number, path: string, headers: string[] = [], host = OUTSIDE, named = port) =>
  new Promise<string | null>((resolve) => {
    let answer = ''
    const socket = net.connect(port, host, () =>
      socket.write([`GET ${path} HTTP/1.1`, `Host: localhost:${named}`, ...headers, '', ''].join('\r\n')),
    )
    socket.on('data', (chunk) => (answer += chunk))
    socket.on('error', () => resolve(answer || null))
    socket.on('close', () => resolve(answer || null))
  })

test('a login: the link, the way back through the relay, and nothing of it in the log', async () => {
  const { signIn, lines, loggedIn } = made()
  assert.deepEqual(signIn.report(), { state: 'idle' })
  const { port, key } = waitingOf(await signIn.start())
  // A second press, or another tab, gets the login that runs.
  assert.equal(waitingOf(await signIn.start()).key, key)
  assert.match((await visit(port, '/callback?code=x&state=y', ['Sec-Fetch-Dest: image'])) ?? '', /^HTTP\/1\.1 404 /)
  assert.match((await visit(port, '/favicon.ico')) ?? '', /^HTTP\/1\.1 404 /)
  assert.equal(signIn.report().state, 'waiting')

  const answer = await visit(port, `/callback?code=good-code&state=${key}`, ['Sec-Fetch-Dest: document'])
  assert.match(answer ?? '', /^HTTP\/1\.1 200 [^]*https:\/\/platform\.claude\.com\/oauth\/code\/success/)
  assert.deepEqual(await until(signIn, ended), { state: 'signed_in' })
  assert.ok(loggedIn())
  assert.equal(await visit(port, `/callback?code=good-code&state=${key}`), null, 'the relay is closed after the login')
  assert.deepEqual(lines, ['claude login: signed_in'])
})

for (const [name, query, reason] of [
  ['a refusal at Anthropic', (key: string) => `error=access_denied&state=${key}`, 'refused'],
  ['a code that Anthropic does not take', (key: string) => `code=other&state=${key}`, 'ended'],
  ['a wrong state', () => 'code=good-code&state=wrong', 'ended'],
] as const)
  test(`${name} ends the login, and a new one works`, async () => {
    const { signIn, lines, loggedIn } = made()
    const { port, key } = waitingOf(await signIn.start())
    await visit(port, `/callback?${query(key)}`)
    assert.deepEqual(await until(signIn, ended), { state: 'failed', reason })
    assert.equal(loggedIn(), false)
    assert.deepEqual(lines, [`claude login: ${reason}`])
    const again = waitingOf(await signIn.start())
    await visit(again.port, `/callback?code=good-code&state=${again.key}`)
    assert.deepEqual(await until(signIn, ended), { state: 'signed_in' })
  })

test('a cancel closes the way back and ends the program; a start right after it is a new login', async () => {
  const { signIn } = made()
  const first = waitingOf(await signIn.start())
  assert.deepEqual(signIn.cancel(), { state: 'idle' })
  const second = waitingOf(await signIn.start())
  assert.notEqual(second.key, first.key)
  assert.equal(await visit(first.port, '/callback?code=good-code&state=x'), null)
  assert.equal(await visit(first.port, '/callback?code=good-code&state=x', [], '127.0.0.1'), null, 'the program of before has ended')
  assert.equal(signIn.report().state, 'waiting')
})

test('a cancel while the program still starts answers idle', async () => {
  const { signIn } = made()
  const starting = signIn.start()
  signIn.cancel()
  assert.deepEqual(await starting, { state: 'idle' })
  assert.deepEqual(signIn.report(), { state: 'idle' })
})

test('the login ends at its time limit, and when no page looks at it any more', async () => {
  const late = made({ signInMs: 700 })
  const { port } = waitingOf(await late.signIn.start())
  assert.deepEqual(await until(late.signIn, ended), { state: 'failed', reason: 'expired' })
  assert.equal(await visit(port, '/callback?code=good-code&state=x'), null)

  const left = made({ unwatchedMs: 300 })
  await left.signIn.start()
  await new Promise((resolve) => setTimeout(resolve, 1_200))
  assert.deepEqual(left.signIn.report(), { state: 'failed', reason: 'expired' })
})

test('a program that ignores the stop is ended all the same', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'claude-login-test-'))
  const stubborn = join(folder, 'claude')
  writeFileSync(stubborn, `#!/bin/sh\ntrap '' TERM\necho $$ > "$HOME/pid"\nwhile :; do sleep 0.1; done\n`)
  chmodSync(stubborn, 0o755)
  const { signIn, home } = made({ executable: stubborn, linkMs: 200 })
  assert.deepEqual(await signIn.start(), { state: 'failed', reason: 'no_link' })
  const pid = Number(readFileSync(join(home, 'pid'), 'utf8'))
  assert.throws(() => process.kill(pid, 0), 'the program is gone')
})

test('a start right after the time limit is a new login, also while the old program still ends', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'claude-login-test-'))
  const stubborn = join(folder, 'claude')
  writeFileSync(stubborn, `#!/bin/sh\ntrap '' TERM\n"$BROWSER" '${link('http://localhost:28476/callback')}'\nwhile :; do sleep 0.1; done\n`)
  chmodSync(stubborn, 0o755)
  const { signIn } = made({ executable: stubborn, signInMs: 700 })
  waitingOf(await signIn.start())
  assert.deepEqual(await until(signIn, ended), { state: 'failed', reason: 'expired' })
  waitingOf(await signIn.start())
})

test('no program, and a program with a link that is not its own', async () => {
  assert.deepEqual(await made({ executable: '/nowhere/claude' }).signIn.start(), { state: 'failed', reason: 'missing' })
  assert.deepEqual(await made({ ports: { first: 1, last: 2 } }).signIn.start(), { state: 'failed', reason: 'no_link' })
})

test('the relay takes one request at a time, no long headers, and no port that is taken', async () => {
  let asked = 0
  const got: string[] = []
  const program = net.createServer((socket) => {
    asked += 1
    socket.on('error', () => undefined)
    socket.on('data', (chunk) => got.push(String(chunk)))
    socket.once('data', () => setTimeout(() => socket.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok'), 300))
  })
  await new Promise<void>((resolve) => program.listen(0, '127.0.0.1', resolve))
  const { port } = program.address() as net.AddressInfo
  const relay = await CallbackRelay.open(port, [OUTSIDE])
  await assert.rejects(CallbackRelay.open(port, [OUTSIDE]))
  await assert.rejects(CallbackRelay.open(port, []))
  assert.match((await visit(port, '/callback?a=b', [`X-Long: ${'x'.repeat(20_000)}`])) ?? '404', /404/)
  assert.equal(asked, 0)
  const cookie = ['Cookie: madison.session_token=made-up', 'Authorization: made-up', 'User-Agent: made-up']
  const answers = await Promise.all([visit(port, '/callback?a=b', cookie), visit(port, '/callback?a=b', cookie)])
  assert.deepEqual(answers.map((answer) => answer?.slice(9, 12)).sort(), ['200', '404'])
  assert.equal(asked, 1)
  // The cookie of Madison's own login, which the browser sends to every port of `localhost`, does not reach the program.
  assert.equal(got.join(''), `GET /callback?a=b HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: close\r\n\r\n`)
  assert.equal(await visit(port, '/callback?a=b'), null)
  relay.close()

  // As in the container: Docker sends what arrives at the program's port to another one.
  const other = await CallbackRelay.open(port, [OUTSIDE], port === 65_535 ? port - 1 : port + 1)
  const sent = await visit(port === 65_535 ? port - 1 : port + 1, '/callback?a=b', [], OUTSIDE, port)
  assert.equal(sent?.slice(9, 12), '200')
  other.close()
  program.close()
})

// ---- The service

test('the service answers only with its token', async () => {
  const calls: string[] = []
  const idle: SignInState = { state: 'idle' }
  const app = createSignInApp(
    {
      report: () => (calls.push('report'), idle),
      start: async () => (calls.push('start'), idle),
      cancel: () => (calls.push('cancel'), idle),
    },
    'made-up-token',
  )
  assert.equal((await app.request('/health')).status, 200)
  for (const [method, path] of [
    ['GET', '/sign-in'],
    ['POST', '/sign-in'],
    ['POST', '/sign-in/cancel'],
  ] as const) {
    assert.equal((await app.request(path, { method })).status, 401)
    assert.equal((await app.request(path, { method, headers: { authorization: 'Bearer other' } })).status, 401)
    const answer = await app.request(path, { method, headers: { authorization: 'Bearer made-up-token' } })
    assert.deepEqual(await answer.json(), { ok: true, signIn: { state: 'idle' } })
  }
  assert.deepEqual(calls, ['report', 'start', 'cancel'])
})

test('the service runs only on a self-hosted Madison, with its token and its ports', () => {
  const good = {
    MADISON_AUTH: 'local',
    MADISON_AGENT_TOKEN: 'made-up',
    MADISON_LOGIN_PORT_FIRST: '28470',
    MADISON_LOGIN_PORT_LAST: '28477',
  }
  assert.deepEqual(readSignInSettings(good), { token: 'made-up', port: 8789, ports: PORTS })
  for (const wrong of [
    { MADISON_AUTH: '' },
    { MADISON_AUTH: 'zernio' },
    { MADISON_AGENT_TOKEN: '' },
    { MADISON_LOGIN_PORT_FIRST: '' },
    { MADISON_LOGIN_PORT_FIRST: '80' },
    { MADISON_LOGIN_PORT_LAST: '28471' },
    { MADISON_LOGIN_PORT_LAST: '28478' },
  ])
    assert.throws(() => readSignInSettings({ ...good, ...wrong }), JSON.stringify(wrong))
})
