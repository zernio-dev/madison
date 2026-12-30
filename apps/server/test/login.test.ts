import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { claudeChatMessage, SessionManager } from '../src/agent.ts'
import { UNATTENDED_MARK } from '@madison/chat-tools'
import type { AgentUser, ClaudeLogin } from '../src/agent-user.ts'
import { agentStatusExec, claudeLogin } from '../src/agent-user.ts'
import { createApp, type Deps } from '../src/app.ts'
import type { Config } from '../src/config.ts'
import { SHELL_TOOLS, WRITE_TOOLS } from '../src/guard.ts'
import { JobRunner } from '../src/jobs.ts'
import { withoutLogins } from '../src/anthropic-key.ts'
import { createLoginWatch, isLoginError, type LoginProof, LoginWatch, proveLogin, readSetup } from '../src/login.ts'
import { Store } from '../src/store.ts'

const FAKE = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url))
const TOKEN = 't'.repeat(32)
const SESSION = 'a'.repeat(24)
const JOB = 'b'.repeat(24)

/** The service's parts on a fake claude CLI, whose login `signIn` changes. No real credential and no network. */
function service(t: TestContext, login: string) {
  const dir = mkdtempSync(join(tmpdir(), 'madison-login-test-'))
  const claude = join(dir, 'claude')
  writeFileSync(claude, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 })
  writeFileSync(join(dir, 'calls'), '')
  const signIn = (state: string) => writeFileSync(join(dir, 'login'), state)
  signIn(login)
  process.env.FAKE_CLAUDE_DIR = dir
  process.env.AGENT_ENV_PASS = 'FAKE_CLAUDE_DIR'
  const logs: string[] = []
  const log = (line: string) => logs.push(line)
  const cfg = {
    token: TOKEN,
    agentCwd: dir,
    worktreesDir: join(dir, 'worktrees'),
    claudeExecutable: claude,
    agentUser: null,
    mcp: { servers: {}, skipped: {} },
    callbackApps: {},
    callbackUrl: 'https://app.test',
    callbackToken: 'callback',
    maxLiveSessions: 2,
    sessionIdleMs: 60_000,
    jobTimeoutMs: 20_000,
    workMode: 'default',
    titleModel: 'small',
    defaultModel: null,
    jobModel: null,
    zernioApiKey: null,
  } as unknown as Config
  const store = new Store(':memory:')
  const watch = createLoginWatch(cfg, log)
  const workspaces = { ensure: () => dir, sync: async () => {}, status: async () => [], remove: async () => {} }
  const manager = new SessionManager(store, cfg, log, workspaces as never, watch)
  const reported: string[] = []
  const input = async () => Response.json({ findings: [{ id: 'f1' }] })
  const jobs = new JobRunner(
    store,
    manager,
    { notifyJob: async (id: string) => reported.push(id) } as never,
    cfg,
    log,
    input as never,
    watch,
  )
  const app = createApp({ store, manager, jobs, cfg, version: 't', log, login: watch } as unknown as Deps)
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    return { status: res.status, body: (await res.json()) as any }
  }
  t.after(() => {
    watch.stop()
    manager.shutdown()
    rmSync(dir, { recursive: true, force: true })
  })
  const calls = (kind: string) =>
    readFileSync(join(dir, 'calls'), 'utf8')
      .split('\n')
      .filter((line) => line === kind).length
  return { store, manager, jobs, watch, call, signIn, logs, reported, calls, dir }
}

async function until(what: string, done: () => boolean): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (done()) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  assert.fail(`timed out waiting for: ${what}`)
}

const turns = (store: Store) => store.eventsAfter(SESSION, 0, 500).filter((e) => e.type === 'turn.completed')

async function say(s: ReturnType<typeof service>, messageId: string, text = 'hi', more: { fromApp?: string } = {}): Promise<void> {
  const before = turns(s.store).length
  assert.equal(
    (await s.call('POST', `/sessions/${SESSION}/messages`, { messageId, text, userEmail: 'a@example.com', ...more })).status,
    202,
  )
  await until('the turn to end', () => turns(s.store).length > before && s.store.getSession(SESSION)!.status === 'idle')
}

for (const [name, login, kind, setting] of [
  ['no login', 'none', null, null],
  ['an expired login', 'expired', 'login', null],
  ['a wrong API key', 'bad-key', 'api_key', 'ANTHROPIC_API_KEY'],
] as const) {
  test(`a chat with ${name} asks for a sign-in in place of the CLI's text, and the same message works after it`, async (t) => {
    const s = service(t, login)
    await s.watch.check()
    await s.call('POST', '/sessions', { id: SESSION, userEmail: 'a@example.com' })
    await say(s, 'c'.repeat(24))

    const events = s.store.eventsAfter(SESSION, 0, 500)
    const errors = events.filter((e) => e.type === 'error')
    assert.equal(errors.length, 1)
    assert.equal(errors[0]!.payload.code, 'login_needed')
    const { setup: _setup, ...report } = errors[0]!.payload.login as Record<string, unknown>
    assert.deepEqual(report, { state: 'needed', kind, setting, loginSource: null, proven: false })
    assert.equal(events.filter((e) => e.type === 'assistant.message').length, 0)
    assert.equal(turns(s.store)[0]!.payload.status, 'error')
    assert.equal(turns(s.store)[0]!.payload.result, null)
    assert.doesNotMatch(JSON.stringify(events), /\/login|API key ·|OAuth session/)
    assert.equal(s.manager.liveCount, 0, 'the process with the old login is closed')

    // "Try again" while nothing changed: the check says so, and the web app does not send the message.
    assert.equal((await s.call('POST', '/login/check')).body.login.state, 'needed')

    s.signIn('ok')
    assert.equal((await s.call('POST', '/login/check')).body.login.state, 'ok')
    assert.equal((await s.call('POST', `/sessions/${SESSION}/rewind`, { messageId: 'c'.repeat(24) })).status, 200)
    await say(s, 'd'.repeat(24))
    assert.equal(turns(s.store).at(-1)!.payload.status, 'success')
    assert.equal(turns(s.store).at(-1)!.payload.result, 'Hello.')
    assert.equal((await s.call('GET', '/health')).body.login.state, 'ok')
  })
}

test('a scheduled run in a Claude chat on a Codex install, with no Claude login: one plain line, no sign-in card; staff still get the card', async (t) => {
  const s = service(t, 'none')
  await s.watch.check()
  await s.call('POST', '/sessions', { id: SESSION, userEmail: 'a@example.com' })
  assert.equal((await s.call('GET', `/sessions/${SESSION}`)).body.runtime, 'claude')
  // The chat's conversation is Claude's; then the install starts Codex and new chats run there.
  s.store.updateSession(SESSION, { sdkSessionId: 'a-claude-conversation' })
  s.manager.useCodex({ server: {} as never, imageDir: join(s.dir, 'no-images') })
  s.manager.setNewRuntime('codex')
  assert.equal((await s.call('GET', `/sessions/${SESSION}`)).body.runtime, 'claude')

  const before = turns(s.store).length
  const routine = { messageId: 'c'.repeat(24), text: `Check CPA\n\n${UNATTENDED_MARK} do not ask questions.`, userEmail: 'a@example.com' }
  assert.equal((await s.call('POST', `/sessions/${SESSION}/messages`, routine)).status, 202)
  await until('the turn to end', () => turns(s.store).length > before && s.store.getSession(SESSION)!.status === 'idle')
  let errors = s.store.eventsAfter(SESSION, 0, 500).filter((e) => e.type === 'error')
  assert.deepEqual(
    errors.map((e) => e.payload),
    [{ code: 'notice', message: claudeChatMessage('codex') }],
  )
  assert.match(
    claudeChatMessage('codex'),
    /^This chat runs on Claude, .* New chats run on OpenAI: set the routine to "A new chat each run", or ask for the follow-up again in a new chat\./,
  )
  assert.equal(turns(s.store).at(-1)!.payload.status, 'error')
  assert.equal(s.manager.liveCount, 0)
  assert.match(claudeChatMessage('gemini'), / New chats run on Gemini: /)

  // A staff member's own message in the same chat: the card, as before.
  await say(s, 'd'.repeat(24))
  errors = s.store.eventsAfter(SESSION, 0, 500).filter((e) => e.type === 'error')
  assert.equal(errors.at(-1)!.payload.code, 'login_needed')

  // New chats back on Claude (the page chose Claude again), Codex still started; then Codex set but not started: new chats
  // run on Claude in both, so a scheduled run gets the card, as before this change.
  const n0 = turns(s.store).length
  for (const [i, back] of [
    () => s.manager.setNewRuntime('claude'),
    () => (s.manager.setNewRuntime('codex'), s.manager.useCodex(null)),
  ].entries()) {
    back()
    const n = n0 + i
    const again = { ...routine, messageId: (i ? 'f' : 'e').repeat(24) }
    assert.equal((await s.call('POST', `/sessions/${SESSION}/messages`, again)).status, 202)
    await until('the turn to end', () => turns(s.store).length > n && s.store.getSession(SESSION)!.status === 'idle')
    errors = s.store.eventsAfter(SESSION, 0, 500).filter((e) => e.type === 'error')
    assert.equal(errors.at(-1)!.payload.code, 'login_needed')
  }
})

test('the service answers health with the login it needs, and no path, value or host', async (t) => {
  const s = service(t, 'none')
  await s.watch.check()
  const health = await s.call('GET', '/health')
  assert.equal(health.status, 200)
  assert.equal(health.body.ok, true)
  assert.deepEqual(Object.keys(health.body.login).sort(), ['kind', 'loginSource', 'proven', 'setting', 'setup', 'state'])
  assert.equal(health.body.login.state, 'needed')
  assert.ok(!JSON.stringify(health.body).includes(s.dir))
})

test('health names the version of Claude Code when the service knows it', async (t) => {
  const s = service(t, 'none')
  const app = createApp({
    ...s,
    cfg: { token: TOKEN, agentCwd: s.dir },
    version: 't',
    log: () => {},
    login: s.watch,
    claudeCode: { installed: true, version: '2.1.346' },
  } as unknown as Deps)
  const body = (await (await app.request('/health')).json()) as { claudeCode?: unknown }
  assert.deepEqual(body.claudeCode, { installed: true, version: '2.1.346' })
})

test('after a sign-in in the terminal, the login must answer too: the status alone says "logged in" for an expired one', async (t) => {
  const s = service(t, 'none')
  assert.equal((await s.call('POST', '/login/check')).body.login.state, 'needed')
  s.signIn('expired')
  const refused = (await s.call('POST', '/login/check?prove=1')).body
  assert.deepEqual([refused.login.state, refused.proof], ['needed', 'refused'])
  assert.equal(s.calls('message'), 1)
  s.signIn('ok')
  const { login, proof } = (await s.call('POST', '/login/check?prove=1')).body
  assert.deepEqual([login.state, login.kind, proof], ['ok', 'login', 'works'])
  assert.equal(s.calls('message'), 2)
  // No login at all: there is nothing to try.
  s.signIn('none')
  const none = (await s.call('POST', '/login/check?prove=1')).body
  assert.deepEqual([none.login.state, none.proof], ['needed', null])
  assert.equal(s.calls('message'), 2)
})

test('before setup turns a key off, it asks only whether Claude accepts the subscription', async (t) => {
  const s = service(t, 'none')
  await s.watch.check()
  s.signIn('expired')
  assert.deepEqual((await s.call('POST', '/login/check?prove=subscription')).body, { proof: 'refused' })
  s.signIn('ok')
  assert.deepEqual((await s.call('POST', '/login/check?prove=subscription')).body, { proof: 'works' })
  assert.equal(s.watch.report().state, 'needed', 'the login in use is another one')
})

test('a check of the login needs the service token', async (t) => {
  const s = service(t, 'none')
  const app = createApp({ ...s, cfg: { token: TOKEN, agentCwd: s.dir }, version: 't', log: () => {}, login: s.watch } as unknown as Deps)
  assert.equal((await app.request('/login/check', { method: 'POST' })).status, 401)
  assert.equal(s.calls('status'), 0)
})

test('a job with no login waits in the queue: no failure, no report, no CLI, and it runs once after the sign-in', async (t) => {
  const s = service(t, 'none')
  await s.watch.check()
  s.store.insertJob({ id: JOB, kind: 'hourly-triage', params: {} })
  s.jobs.enqueue(JOB)
  await until('the log line', () => s.logs.some((line) => /job b+ \(hourly-triage\): waits for a Claude login/.test(line)))
  assert.equal(s.store.getJob(JOB)!.status, 'queued')
  assert.equal(s.calls('start'), 0)
  assert.deepEqual(s.reported, [])

  s.signIn('ok')
  await s.watch.check()
  await until('the job to end', () => s.store.getJob(JOB)!.finishedAt !== null)
  assert.equal(s.calls('start'), 2, 'the message that tries the new login, and the job')
  assert.deepEqual(s.reported, [JOB])
})

test('a job that meets an expired login goes back to the queue and is not tried again until the login works', async (t) => {
  const s = service(t, 'expired')
  await s.watch.check()
  assert.equal(s.watch.report().state, 'ok', 'the CLI calls an expired login "logged in"')
  s.store.insertJob({ id: JOB, kind: 'hourly-triage', params: {} })
  s.jobs.enqueue(JOB)
  await until('the job to wait', () => s.logs.some((line) => /waits for a Claude login/.test(line)))
  assert.equal(s.store.getJob(JOB)!.status, 'queued')
  assert.equal(s.store.getJob(JOB)!.startedAt, null)
  assert.equal(s.calls('message'), 1)

  await s.watch.check()
  assert.equal(s.watch.needed, true, 'only a call that works clears a refused login')
  assert.equal(s.store.getJob(JOB)!.status, 'queued')
  assert.deepEqual(s.reported, [])

  s.signIn('ok')
  await s.watch.check()
  await until('the job to end', () => s.store.getJob(JOB)!.finishedAt !== null)
  assert.deepEqual(s.reported, [JOB])
})

// ---- the watch alone

function watchOn(status: ClaudeLogin[], proofs: LoginProof[] = [], recheckMs: number[] = [60_000]) {
  let asked = 0
  let proved = 0
  const logs: string[] = []
  const watch = new LoginWatch({
    status: async () => status[Math.min(asked++, status.length - 1)]!,
    prove: async () => proofs[Math.min(proved++, proofs.length - 1)]!,
    log: (line) => logs.push(line),
    recheckMs,
  })
  return { watch, logs, asked: () => asked, proved: () => proved }
}
const IN: ClaudeLogin = { state: 'in', method: 'oauth_token' }

test('a login that works costs no test call', async () => {
  const { watch, proved } = watchOn([IN])
  assert.deepEqual(await watch.check(), {
    state: 'ok',
    setup: 'computer',
    kind: 'token',
    setting: 'CLAUDE_CODE_OAUTH_TOKEN',
    loginSource: null,
    proven: false,
  })
  assert.equal(proved(), 0)
})

test('a recheck after a change of the credential starts after the check that runs, and does not take its old answer', async () => {
  const { watch, asked } = watchOn([{ state: 'out' }, IN], ['works'])
  const running = watch.check()
  const fresh = watch.recheck()
  assert.equal((await running).state, 'needed')
  assert.equal((await fresh).state, 'ok')
  assert.equal(asked(), 2)
  watch.stop()
})

test('a test call with no clear answer keeps the login needed', async () => {
  const { watch } = watchOn([IN], ['unclear', 'works'])
  watch.refused()
  assert.equal((await watch.check()).state, 'needed')
  assert.equal((await watch.check()).state, 'ok')
  watch.stop()
})

test('a changed credential is not refused for the one before it: only its own refusal counts', async () => {
  // The test call of the new one has no clear answer: its status counts, and nothing is proven.
  const { watch } = watchOn([IN], ['unclear'])
  watch.refused()
  const fresh = await watch.recheck()
  assert.deepEqual([fresh.state, fresh.proven], ['ok', false])
  watch.stop()
  const second = watchOn([IN], ['refused', 'unclear'])
  second.watch.refused()
  assert.equal((await second.watch.recheck()).state, 'needed')
  // The same credential now: its refusal stays until an answer that is clear.
  assert.equal((await second.watch.check()).state, 'needed')
  second.watch.stop()
})

test('a CLI that does not answer changes nothing while a login is needed', async () => {
  const { watch } = watchOn([{ state: 'out' }, { state: 'unknown', reason: 'timeout' }])
  await watch.check()
  assert.equal((await watch.check()).state, 'needed')
  watch.stop()
})

test('while a login is needed the watch checks again by itself, logs the need once, and stops when the login works', async () => {
  const { watch, logs, asked } = watchOn([{ state: 'out' }, { state: 'out' }, { state: 'out' }, IN], ['works'], [1, 5])
  let working = 0
  watch.onWorking(() => working++)
  await watch.check()
  // The timers do not keep the process alive, so the test waits with one that does.
  await until('the login to work', () => working === 1)
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(asked(), 4)
  assert.equal(logs.filter((line) => /needed/.test(line)).length, 1)
})

test('a login that comes after a missing one is tried: a refused one stays needed, and only an answer of Claude proves it', async () => {
  const refused = watchOn([{ state: 'out' }, IN], ['refused', 'works'])
  await refused.watch.check()
  assert.equal((await refused.watch.check()).state, 'needed')
  const good = await refused.watch.check()
  assert.deepEqual([good.state, good.proven], ['ok', true])
  refused.watch.stop()
  // No clear answer: the status counts, but nothing is proven, so the page sends nothing by itself.
  const unclear = watchOn([{ state: 'out' }, IN], ['unclear'])
  await unclear.watch.check()
  const maybe = await unclear.watch.check()
  assert.deepEqual([maybe.state, maybe.proven], ['ok', false])
  // A turn that gets an answer proves it, and another credential starts with no proof.
  unclear.watch.worked()
  assert.equal(unclear.watch.report().proven, true)
  assert.equal((await unclear.watch.recheck()).proven, false)
  unclear.watch.stop()
})

test('the subscription is tried with none of the other logins', async () => {
  const cfg = { claudeExecutable: 'claude', agentUser: null, titleModel: 'small', agentCwd: '/srv/company' } as unknown as Config
  const had = process.env.ANTHROPIC_API_KEY
  const seen: (string | undefined)[] = []
  const run = ((call: { options: { env: Record<string, string | undefined> } }) => {
    seen.push(call.options.env.ANTHROPIC_API_KEY)
    return (async function* () {
      yield { type: 'result', subtype: 'success', is_error: false }
    })()
  }) as never
  process.env.ANTHROPIC_API_KEY = 'made-up'
  try {
    assert.equal(await proveLogin(cfg, () => {}, run, 'subscription'), 'works')
    assert.equal(await proveLogin(cfg, () => {}, run), 'works')
  } finally {
    if (had === undefined) delete process.env.ANTHROPIC_API_KEY
    else process.env.ANTHROPIC_API_KEY = had
  }
  assert.deepEqual(seen, [undefined, 'made-up'])
  assert.deepEqual(withoutLogins({ CLAUDE_CODE_OAUTH_TOKEN: 'a', ANTHROPIC_AUTH_TOKEN: 'b', CLAUDE_CODE_USE_BEDROCK: '1', LANG: 'C' }), {
    LANG: 'C',
  })
})

test('a try of the subscription leaves the state of the login in use', async () => {
  const asked: unknown[] = []
  const watch = new LoginWatch({
    status: async () => IN,
    prove: async (which) => {
      asked.push(which)
      return 'refused'
    },
    log: () => {},
  })
  await watch.check()
  assert.equal(await watch.proveSubscription(), 'refused')
  assert.deepEqual(asked, ['subscription'])
  assert.equal(watch.report().state, 'ok')
})

test('checks at the same time are one check', async () => {
  const { watch, asked } = watchOn([IN])
  await Promise.all([watch.check(), watch.check(), watch.check()])
  assert.equal(asked(), 1)
})

test('only errors that a login fixes count as login errors', () => {
  for (const error of ['authentication_failed', 'oauth_org_not_allowed', 'cloud_credential_error']) assert.equal(isLoginError(error), true)
  for (const error of ['rate_limit', 'billing_error', 'server_error', 'unknown', undefined]) assert.equal(isLoginError(error), false)
})

test('a rate limit proves the login; a server error and a dead CLI prove nothing', async () => {
  const cfg = { claudeExecutable: 'claude', agentUser: null, titleModel: 'small', agentCwd: '/srv/company' } as unknown as Config
  const answering = (error: string) =>
    (() =>
      (async function* () {
        yield { type: 'assistant', error }
        yield { type: 'result', subtype: 'success', is_error: true }
      })()) as never
  assert.equal(await proveLogin(cfg, () => {}, answering('rate_limit')), 'works')
  assert.equal(await proveLogin(cfg, () => {}, answering('authentication_failed')), 'refused')
  assert.equal(await proveLogin(cfg, () => {}, answering('server_error')), 'unclear')
  assert.equal(
    await proveLogin(cfg, () => {}, (() => {
      throw new Error('spawn failed')
    }) as never),
    'unclear',
  )
})

test('the test call loads the settings that chats and jobs load, because those can name the credential', async () => {
  const cfg = { claudeExecutable: 'claude', agentUser: null, titleModel: 'small', agentCwd: '/srv/company' } as unknown as Config
  let used: Record<string, unknown> = {}
  const run = ((call: { options: Record<string, unknown> }) => {
    used = call.options
    return (async function* () {
      yield { type: 'result', subtype: 'success', is_error: false }
    })()
  }) as never
  assert.equal(await proveLogin(cfg, () => {}, run), 'works')
  assert.deepEqual(used.settingSources, ['project'])
  assert.equal(used.cwd, '/srv/company')
  assert.deepEqual(used.tools, [])
  assert.equal(used.persistSession, false)
})

test('a credential from a settings script is a login of its own kind, not a missing one', async () => {
  const watch = new LoginWatch({
    status: async () => ({ state: 'in', method: 'api_key_helper' }),
    prove: async () => 'refused',
    log: () => {},
  })
  watch.refused()
  assert.deepEqual(await watch.check(), {
    state: 'needed',
    setup: 'computer',
    kind: 'other',
    setting: null,
    loginSource: null,
    proven: false,
  })
  watch.stop()
})

test('the report names the plan only when Claude Code does', async () => {
  const status = async (json: object) => claudeLogin('claude', '/', {}, async () => ({ stdout: JSON.stringify(json) }))
  assert.deepEqual(await status({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max' }), {
    state: 'in',
    method: 'claude.ai',
    plan: 'max',
  })
  assert.deepEqual(await status({ loggedIn: true, authMethod: 'api_key', subscriptionType: null }), { state: 'in', method: 'api_key' })
  const watch = new LoginWatch({
    status: async () => ({ state: 'in', method: 'claude.ai', plan: 'max' }),
    prove: async () => 'works',
    log: () => {},
  })
  assert.deepEqual(await watch.check(), {
    state: 'ok',
    setup: 'computer',
    kind: 'login',
    setting: null,
    loginSource: null,
    proven: false,
    plan: 'max',
  })
})

test('a container is found by the file its runtime makes', () => {
  assert.equal(
    readSetup((path) => path === '/.dockerenv'),
    'docker',
  )
  assert.equal(
    readSetup((path) => path === '/run/.containerenv'),
    'docker',
  )
  assert.equal(
    readSetup(() => false),
    'computer',
  )
})

test("with an agent user, its own CLI is asked through sudo, without the service's tokens", async () => {
  const agent: AgentUser = {
    user: 'agent',
    home: '/home/agent',
    claudeExecutable: '/home/agent/claude',
    path: '/usr/bin',
    runDir: '/run',
    login: 'own',
    shellUser: null,
  }
  const seen: unknown[][] = []
  const exec = (async (...args: unknown[]) => {
    seen.push(args)
    return { stdout: '{}' }
  }) as never
  await agentStatusExec(agent, exec)('/home/agent/claude', ['auth', 'status'], {
    cwd: '/srv/company',
    env: { CLAUDE_CODE_OAUTH_TOKEN: 'secret-value' },
  })
  const [command, args] = seen[0] as [string, string[]]
  assert.equal(command, 'sudo')
  assert.deepEqual(args.slice(0, 3), ['-n', '-u', 'agent'])
  assert.deepEqual(args.slice(-3), ['/home/agent/claude', 'auth', 'status'])
  assert.ok(!JSON.stringify(seen).includes('secret-value'))

  // The container: the CLI uses the service's login, so the check must hand it on as the chats do.
  await agentStatusExec({ ...agent, login: 'service', shellUser: 'shell' }, exec)('/home/agent/claude', ['auth', 'status'], {
    cwd: '/srv/company',
    env: { CLAUDE_CODE_OAUTH_TOKEN: 'secret-value', MADISON_AGENT_TOKEN: 'of-the-service' },
  })
  const [, shared, opts] = seen[1] as [string, string[], { env: Record<string, string> }]
  assert.ok(shared.includes('--preserve-env=CLAUDE_CODE_OAUTH_TOKEN'))
  assert.ok(!shared.join(' ').includes('secret-value'), 'never on the command line')
  assert.equal(opts.env.CLAUDE_CODE_OAUTH_TOKEN, 'secret-value')
  assert.ok(!JSON.stringify(seen).includes('of-the-service'))
})

test('a job that waits for a Claude login runs when new work goes to another runtime (runtime/switch.ts onRuntime)', async (t) => {
  const s = service(t, 'none')
  await s.watch.check()
  s.store.insertJob({ id: JOB, kind: 'hourly-triage', params: {} })
  s.jobs.enqueue(JOB)
  await until('the job to wait', () => s.logs.filter((line) => /waits for a Claude login/.test(line)).length === 1)
  // Here the login is still missing, so the job waits again: it was taken from the waiting list and run once more.
  s.jobs.retryWaiting()
  await until('the job to be tried again', () => s.logs.filter((line) => /waits for a Claude login/.test(line)).length === 2)
  assert.equal(s.store.getJob(JOB)!.status, 'queued')
})

test('a chat that an app started runs with no shell and no web tool, also for a person after it; an app does not write in the chat of a person', async (t) => {
  const s = service(t, 'ok')
  await s.watch.check()
  await s.call('POST', '/sessions', { id: SESSION, userEmail: 'a@example.com' })
  await say(s, 'a'.repeat(24), 'read @/made/up.txt', { fromApp: 'Laptop' })
  await say(s, 'b'.repeat(24), 'read @/made/up.txt')
  await say(s, 'c'.repeat(24), 'read @/made/up.txt', { fromApp: 'Laptop' })
  // Claude Code would open a file by its @ before any hook sees it, so none comes to it, whoever wrote the message.
  const said = readFileSync(join(s.dir, 'said'), 'utf8').trim().split('\n')
  assert.equal(said.length, 3)
  for (const line of said) assert.match(line, /read @ \/made\/up\.txt/)
  const starts = readFileSync(join(s.dir, 'starts'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => (JSON.parse(line) as string[]).find((arg) => arg.startsWith('--tools=')))
  assert.deepEqual(starts, ['--tools=Read,Glob,Grep,Skill,ToolSearch'], 'one process for all three messages')

  const person = 'd'.repeat(24)
  await s.call('POST', '/sessions', { id: person, userEmail: 'a@example.com' })
  const body = { messageId: 'e'.repeat(24), text: 'hi', images: [], userEmail: 'a@example.com' }
  s.store.append(person, 'user.message', body)
  const refused = await s.call('POST', `/sessions/${person}/messages`, { ...body, messageId: 'f'.repeat(24), fromApp: 'Laptop' })
  assert.equal(refused.status, 409)
  assert.match(JSON.stringify(refused.body), /A person started this chat/)
  assert.equal(s.store.eventsAfter(person, 0, 500).length, 1, 'nothing of the message is kept')
})

test('a scheduled run has no tool that runs a command or changes a file, and the messages of staff in the same chat have both', async (t) => {
  const s = service(t, 'ok')
  await s.watch.check()
  await s.call('POST', '/sessions', { id: SESSION, userEmail: 'a@example.com' })
  const routine = `Check CPA\n\n${UNATTENDED_MARK} do not ask questions.`
  await say(s, 'a'.repeat(24))
  await say(s, 'b'.repeat(24))
  await say(s, 'c'.repeat(24), routine)
  await say(s, 'd'.repeat(24), routine)
  await say(s, 'e'.repeat(24))
  const starts = readFileSync(join(s.dir, 'starts'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as string[])
  const gone = (args: string[]) =>
    args
      .find((arg) => arg.startsWith('--disallowedTools='))!
      .split('=')[1]!
      .split(',')
  assert.deepEqual(
    starts.map((args) => gone(args).includes('Bash')),
    [false, true, false],
    'staff, the routine, staff again: a process for each, and one process for messages of the same kind',
  )
  for (const tool of [...SHELL_TOOLS, ...WRITE_TOOLS]) {
    assert.ok(gone(starts[1]!).includes(tool), tool)
    assert.ok(!gone(starts[2]!).includes(tool), tool)
  }
  assert.deepEqual(
    starts.map((args) => args.find((arg) => arg.startsWith('--tools='))),
    [undefined, '--tools=Read,Glob,Grep,Skill,ToolSearch,WebFetch,WebSearch', undefined],
  )
  assert.match(starts[1]!.join(' '), /"disableSkillShellExecution":true/)
  // The conversation goes on in the new process.
  assert.ok(starts[1]!.join(' ').includes('sdk-1') && starts[2]!.join(' ').includes('sdk-1'))
})
