import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { type ChildProcess, spawn, type SpawnOptions } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { createApp } from '../src/app.ts'
import {
  CodexDeviceSignIn,
  CodexLoginWatch,
  codexLoginStatus,
  type DeviceSignInOptions,
  type DeviceSignInState,
  readDeviceAuth,
} from '../src/codex-login.ts'
import type { Config } from '../src/config.ts'

const TOKEN = 't'.repeat(32)
// The fake of `codex` (.github/fake-model/codex): a link and a code, then a login file, as Codex's device flow.
const FAKE = resolve(import.meta.dirname, '../../../.github/fake-model/codex')
const SECRET_ENV = { OPENAI_API_KEY: 'sk-never-for-codex', MADISON_AGENT_TOKEN: 'service-token' }

/** A fresh CODEX_HOME, with what the fake must do. */
function fakeHome(files: Record<string, string> = {}): string {
  const home = mkdtempSync(join(tmpdir(), 'codex-device-'))
  for (const [name, text] of Object.entries(files)) writeFileSync(join(home, name), text)
  return home
}

async function until<T>(what: string, read: () => T | null | undefined | false, ms = 10_000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
    const found = read()
    if (found) return found
  }
  throw new Error(`gave up waiting for ${what}`)
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function setUp(files: Record<string, string> = {}, extra: Partial<DeviceSignInOptions> = {}) {
  const home = fakeHome(files)
  const lines: string[] = []
  const spawns: { args: string[]; env: NodeJS.ProcessEnv | undefined }[] = []
  const env = { PATH: process.env.PATH, HOME: home, ...SECRET_ENV }
  const watch = new CodexLoginWatch(() => codexLoginStatus(FAKE, home, env, undefined, home), 'cmd')
  const signIn = new CodexDeviceSignIn({
    executable: FAKE,
    cwd: home,
    env,
    home,
    watch,
    log: (line) => lines.push(line),
    spawn: (command: string, args: string[], opts: SpawnOptions): ChildProcess => {
      spawns.push({ args, env: opts.env })
      return spawn(command, args, opts)
    },
    ...extra,
  })
  return { home, lines, spawns, watch, signIn, done: () => (signIn.close(), rmSync(home, { recursive: true, force: true })) }
}

test('a ChatGPT sign-in that Codex refused (expired): the button signs in again, and the refusal is gone', async () => {
  const s = setUp({ 'fake-wait-ms': '50' })
  try {
    await s.signIn.start()
    await until('signed in', () => s.signIn.report().state === 'signed_in')
    s.watch.refused()
    await s.watch.check()
    assert.equal(s.watch.report(), 'refused', '`codex login status` still says ChatGPT')
    s.signIn.cancel()
    await s.signIn.start()
    await until('signed in again', () => s.signIn.report().state === 'signed_in' && s.watch.report() === 'chatgpt')
  } finally {
    s.done()
  }
})

test('the link and the code, from what Codex prints, and nothing else', () => {
  const printed =
    '\nWelcome to Codex [v\x1b[90m0.179.0\x1b[0m]\n1. Open this link in your browser and sign in to your account\n   \x1b[94mhttps://auth.openai.com/codex/device\x1b[0m\n\n2. Enter this one-time code \x1b[90m(expires in 15 minutes)\x1b[0m\n   \x1b[94mAB12-CD345\x1b[0m\n'
  assert.deepEqual(readDeviceAuth(printed), { url: 'https://auth.openai.com/codex/device', code: 'AB12-CD345' })
  // Not yet a code: the page waits.
  assert.equal(readDeviceAuth(printed.slice(0, printed.indexOf('2. Enter'))), null)
  // Only OpenAI's own https hosts, with no user, password or port.
  for (const link of [
    'http://auth.openai.com/codex/device',
    'https://auth.openai.com.evil.example/codex',
    'https://evil.example/?https://auth.openai.com',
    'https://user:pw@auth.openai.com/codex/device',
    'https://auth.openai.com:8443/codex/device',
  ])
    assert.equal(readDeviceAuth(`1. Open ${link}\n2. Enter this code\n   AB12-CD345\n`), null, link)
  assert.deepEqual(readDeviceAuth('https://chatgpt.com/device\n  WXYZ-1234\n'), { url: 'https://chatgpt.com/device', code: 'WXYZ-1234' })
  // The link is the one before the code, not an earlier one of OpenAI.
  assert.deepEqual(
    readDeviceAuth('News: https://chatgpt.com/codex/changelog\n1. Open https://auth.openai.com/codex/device\n   AB12-CD345\n'),
    {
      url: 'https://auth.openai.com/codex/device',
      code: 'AB12-CD345',
    },
  )
  // A code that is still arriving (no end of line yet) is not taken, and a link after the code does not count.
  assert.equal(readDeviceAuth('https://auth.openai.com/codex/device\n   AB12-CD34'), null)
  assert.equal(readDeviceAuth('   AB12-CD345\nhttps://auth.openai.com/codex/device\n'), null)
  // A word in a sentence is not a code.
  assert.equal(readDeviceAuth('https://auth.openai.com/codex/device\nsee ABCD-EFGH for help\n'), null)
})

test('the button: Codex gives a link and a code, then `codex login status` says signed in; no key reaches Codex', async () => {
  const s = setUp({ 'fake-wait-ms': '400' })
  try {
    const started = await s.signIn.start()
    assert.equal(started.state, 'waiting')
    assert.deepEqual(
      { url: (started as Extract<DeviceSignInState, { state: 'waiting' }>).url, code: (started as { code: string }).code },
      { url: 'https://auth.openai.com/codex/device', code: 'FAKE-C0DE7' },
    )
    assert.ok(Date.parse((started as { expiresAt: string }).expiresAt) > Date.now() + 14 * 60_000)
    await until('signed in', () => s.signIn.report().state === 'signed_in')
    assert.equal(s.watch.report(), 'chatgpt')
    // Codex wrote its login; nothing of it is in a state, an answer or a log.
    assert.ok(existsSync(join(s.home, 'auth.json')))
    const said = JSON.stringify([started, s.signIn.report(), s.lines])
    assert.ok(!said.includes('fake-codex-token'))
    assert.ok(!s.lines.join('\n').includes('FAKE-C0DE7'), 'the code goes to no log')
    // Only PATH, HOME and Madison's CODEX_HOME reach Codex.
    const [first] = s.spawns
    assert.deepEqual(first?.args, ['login', '--device-auth'])
    assert.deepEqual(Object.keys(first?.env ?? {}).sort(), ['CODEX_HOME', 'HOME', 'PATH'])
    assert.equal(first?.env?.CODEX_HOME, s.home)
  } finally {
    s.done()
  }
})

test('one sign-in at a time: a second start gives the one that runs', async () => {
  const s = setUp({ 'fake-mode': 'hang' })
  try {
    const [a, b] = await Promise.all([s.signIn.start(), s.signIn.start()])
    const c = await s.signIn.start()
    assert.deepEqual([a, b], [c, c])
    assert.equal(s.spawns.length, 1)
  } finally {
    s.done()
  }
})

test('cancel stops Codex, and the page shows the button again', async () => {
  const s = setUp({ 'fake-mode': 'hang' })
  try {
    assert.equal((await s.signIn.start()).state, 'waiting')
    const pid = Number(readFileSync(join(s.home, 'fake-pid'), 'utf8'))
    assert.ok(alive(pid))
    assert.deepEqual(s.signIn.cancel(), { state: 'idle' })
    await until('Codex stopped', () => !alive(pid))
    assert.deepEqual(s.signIn.report(), { state: 'idle' })
    assert.ok(!existsSync(join(s.home, 'auth.json')))
    // A new start runs a new Codex.
    assert.equal((await s.signIn.start()).state, 'waiting')
    assert.equal(s.spawns.length, 2)
  } finally {
    s.done()
  }
})

test('a start right after a cancel runs a new Codex, and never gives the old code', async () => {
  const s = setUp({ 'fake-mode': 'hang' })
  try {
    assert.equal((await s.signIn.start()).state, 'waiting')
    const old = Number(readFileSync(join(s.home, 'fake-pid'), 'utf8'))
    s.signIn.cancel()
    // At once, while the old Codex may still be ending.
    assert.deepEqual(s.signIn.report(), { state: 'idle' })
    const again = await s.signIn.start()
    assert.equal(again.state, 'waiting')
    assert.equal(s.spawns.length, 2)
    const fresh = Number(readFileSync(join(s.home, 'fake-pid'), 'utf8'))
    assert.notEqual(fresh, old)
    await until('the old Codex stopped', () => !alive(old))
    // The old one's end changes nothing of the new one.
    assert.equal(s.signIn.report().state, 'waiting')
    assert.ok(alive(fresh))
  } finally {
    s.done()
  }
})

test('the service stop kills every Codex that has not ended, also one just cancelled', async () => {
  // A Codex that does not take SIGTERM: only SIGKILL ends it.
  const s = setUp({ 'fake-mode': 'hang' })
  const real = s.spawns
  try {
    assert.equal((await s.signIn.start()).state, 'waiting')
    const first = Number(readFileSync(join(s.home, 'fake-pid'), 'utf8'))
    process.kill(first, 'SIGSTOP')
    s.signIn.cancel()
    assert.equal((await s.signIn.start()).state, 'waiting')
    const second = Number(readFileSync(join(s.home, 'fake-pid'), 'utf8'))
    s.signIn.close()
    await until('both stopped', () => !alive(first) && !alive(second), 1_500)
    assert.equal(real.length, 2)
  } finally {
    s.done()
  }
})

test('a cancel while Codex has not printed its code yet, then a start, runs a new Codex', async () => {
  const s = setUp({ 'fake-mode': 'silent' }, { startMs: 5_000 })
  try {
    const first = s.signIn.start()
    await until('Codex started', () => existsSync(join(s.home, 'fake-pid')))
    s.signIn.cancel()
    assert.deepEqual(await first, { state: 'idle' })
    writeFileSync(join(s.home, 'fake-mode'), 'hang')
    assert.equal((await s.signIn.start()).state, 'waiting')
    assert.equal(s.spawns.length, 2)
  } finally {
    s.done()
  }
})

test('a refused sign-in, a code that ran out, no code, and no Codex each say why', async () => {
  const denied = setUp({ 'fake-mode': 'deny', 'fake-wait-ms': '100' })
  try {
    assert.equal((await denied.signIn.start()).state, 'waiting')
    await until('failed', () => denied.signIn.report().state === 'failed')
    assert.deepEqual(denied.signIn.report(), { state: 'failed', reason: 'ended' })
  } finally {
    denied.done()
  }

  // A refused sign-in over an older login that still works: it failed, and the page still knows that Codex is signed in.
  const over = setUp({ 'fake-mode': 'deny', 'fake-wait-ms': '100', 'auth.json': '{"tokens":{}}' })
  try {
    assert.equal((await over.signIn.start()).state, 'waiting')
    await until('failed', () => over.signIn.report().state === 'failed')
    assert.deepEqual(over.signIn.report(), { state: 'failed', reason: 'ended' })
    await until('the login state renewed', () => over.watch.report() === 'chatgpt')
  } finally {
    over.done()
  }

  const late = setUp({ 'fake-mode': 'hang' }, { timeoutMs: 600 })
  try {
    assert.equal((await late.signIn.start()).state, 'waiting')
    await until('expired', () => late.signIn.report().state === 'failed')
    assert.deepEqual(late.signIn.report(), { state: 'failed', reason: 'expired' })
  } finally {
    late.done()
  }

  const silent = setUp({ 'fake-mode': 'silent' }, { startMs: 500 })
  try {
    assert.deepEqual(await silent.signIn.start(), { state: 'failed', reason: 'no_code' })
  } finally {
    silent.done()
  }

  const missing = setUp({}, { executable: join(tmpdir(), 'no-such-codex-here') })
  try {
    assert.deepEqual(await missing.signIn.start(), { state: 'failed', reason: 'missing' })
  } finally {
    missing.done()
  }
})

test('the routes need the service token, and give the state of the sign-in only', async () => {
  const calls: string[] = []
  const waiting: DeviceSignInState = { state: 'waiting', url: 'https://auth.openai.com/codex/device', code: 'AB12-CD345', expiresAt: 'x' }
  const app = createApp({
    store: {} as never,
    manager: { liveCount: 0, queuedTurns: 0 } as never,
    jobs: {} as never,
    cfg: { token: TOKEN } as unknown as Config,
    version: 'test',
    log: () => {},
    titles: {} as never,
    env: { MADISON_AUTH: 'local' },
    codexDeviceSignIn: {
      report: () => (calls.push('report'), { state: 'idle' }),
      start: async () => (calls.push('start'), waiting),
      cancel: () => (calls.push('cancel'), { state: 'idle' }),
    },
  })
  assert.equal((await app.request('/codex-login/device')).status, 401)
  for (const path of ['/codex-login/device', '/codex-login/device/cancel'])
    assert.equal((await app.request(path, { method: 'POST' })).status, 401)
  assert.deepEqual(calls, [])
  const auth = { authorization: `Bearer ${TOKEN}` }
  assert.deepEqual(await (await app.request('/codex-login/device', { headers: auth })).json(), { ok: true, signIn: { state: 'idle' } })
  assert.deepEqual(await (await app.request('/codex-login/device', { method: 'POST', headers: auth })).json(), {
    ok: true,
    signIn: waiting,
  })
  assert.deepEqual(await (await app.request('/codex-login/device/cancel', { method: 'POST', headers: auth })).json(), {
    ok: true,
    signIn: { state: 'idle' },
  })
  assert.deepEqual(calls, ['report', 'start', 'cancel'])

  const without = createApp({
    store: {} as never,
    manager: {} as never,
    cfg: { token: TOKEN } as unknown as Config,
    version: 't',
    log: () => {},
  } as never)
  assert.equal((await without.request('/codex-login/device', { headers: auth })).status, 404)

  // The hosted Madison has no such routes, as the web app.
  const hosted = createApp({
    store: {} as never,
    manager: {} as never,
    cfg: { token: TOKEN } as unknown as Config,
    version: 't',
    log: () => {},
    env: {},
    codexDeviceSignIn: { report: () => ({ state: 'idle' }), start: async () => waiting, cancel: () => ({ state: 'idle' }) },
  } as never)
  for (const [path, method] of [
    ['/codex-login/device', 'GET'],
    ['/codex-login/device', 'POST'],
    ['/codex-login/device/cancel', 'POST'],
  ] as const)
    assert.equal((await hosted.request(path, { method, headers: auth })).status, 404)
})
