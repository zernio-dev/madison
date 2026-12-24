import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createApp } from '../src/app.ts'
import {
  CodexLoginWatch,
  codexHome,
  codexLoginStatus,
  codexStatusEnv,
  loginFileStamp,
  readCodexStatus,
  signInCommand,
} from '../src/codex-login.ts'
import type { Config } from '../src/config.ts'
import { childEnv } from '../src/guard.ts'
import { ModelChoiceWatch, parseChoice, resolveChoice, RUNTIME_PROVIDERS } from '../src/model-choice.ts'

const TOKEN = 't'.repeat(32)
const target = { baseUrl: 'http://web:3000', token: 'callback-token' }
const quiet = () => {}

const answer = (body: unknown, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })

test('the choice: Claude while nothing is chosen, and the settings as config.ts reads them', () => {
  const { report, defaultModel, jobModel } = resolveChoice(null, {})
  assert.deepEqual(report, {
    chosen: 'claude',
    chosenFrom: null,
    running: 'claude',
    available: ['claude'],
    model: null,
    modelFrom: null,
    keysInSettings: { openai: false, gemini: false, endpoint: false },
    canSwitch: false,
    switchNeeds: 'OpenAI and Gemini need AGENT_MCP_PROXY=on and AGENT_USER in .env (docs/user/agent-user.md).',
    startFailed: null,
    starting: null,
  })
  assert.equal(defaultModel, null)
  assert.equal(jobModel, null)
  const settings = resolveChoice(null, { DEFAULT_MODEL: 'claude-opus-5-5', JOB_MODEL: 'claude-haiku-5-5' })
  assert.equal(settings.defaultModel, 'claude-opus-5-5')
  assert.equal(settings.jobModel, 'claude-haiku-5-5')
  assert.equal(settings.report.modelFrom, 'settings')
})

test('the choice: a Claude model of the page goes to new chats and jobs, unless the settings have one', () => {
  const choice = { provider: 'claude' as const, model: 'claude-sonnet-5-5', endpointUrl: null }
  const page = resolveChoice(choice, {})
  assert.equal(page.defaultModel, 'claude-sonnet-5-5')
  assert.equal(page.jobModel, 'claude-sonnet-5-5')
  assert.equal(page.report.modelFrom, 'app')
  assert.equal(page.report.chosenFrom, 'app')
  const settings = resolveChoice(choice, { DEFAULT_MODEL: 'claude-opus-5-5' })
  assert.equal(settings.defaultModel, 'claude-opus-5-5')
  assert.equal(resolveChoice(choice, { JOB_MODEL: 'claude-haiku-5-5' }).jobModel, 'claude-haiku-5-5')
})

test('the choice: a provider that cannot run yet is reported, Claude runs, and its model never goes to Claude', () => {
  const { report, defaultModel } = resolveChoice({ provider: 'codex', model: 'gpt-5.2', endpointUrl: null }, {})
  assert.equal(report.chosen, 'codex')
  assert.equal(report.running, 'claude')
  assert.equal(report.model, 'gpt-5.2')
  assert.equal(defaultModel, null)
  // MADISON_PROVIDER=codex or gemini of the settings runs it (its runtime reads only that setting); a page's choice keeps Claude.
  assert.equal(resolveChoice(null, { MADISON_PROVIDER: 'codex' }).report.running, 'codex')
  assert.equal(resolveChoice(null, { MADISON_PROVIDER: 'gemini' }).report.running, 'gemini')
  assert.equal(resolveChoice({ provider: 'gemini', model: null, endpointUrl: null }, {}).report.running, 'claude')
  // With Codex from the settings, the page's Codex model does not run: CODEX_MODEL does, or Codex's own default.
  const fromSettings = resolveChoice({ provider: 'codex', model: 'gpt-5.2', endpointUrl: null }, { MADISON_PROVIDER: 'codex' })
  assert.deepEqual([fromSettings.report.model, fromSettings.report.modelFrom, fromSettings.defaultModel], [null, null, null])
  // CODEX_MODEL is Codex's model, and DEFAULT_MODEL stays Claude's: neither reaches the other.
  const settings = resolveChoice(null, { MADISON_PROVIDER: 'codex', CODEX_MODEL: 'gpt-5.2-codex', DEFAULT_MODEL: 'claude-opus-5-5' })
  assert.equal(settings.report.model, 'gpt-5.2-codex')
  assert.equal(settings.report.modelFrom, 'settings')
  assert.equal(settings.defaultModel, 'claude-opus-5-5')
  assert.equal(resolveChoice(null, { MADISON_PROVIDER: 'codex', CODEX_MODEL: 'gpt-5.2-codex' }).defaultModel, null)
  const gemini = resolveChoice(null, { MADISON_PROVIDER: 'gemini', GEMINI_MODEL: 'gemini-3-flash', CODEX_MODEL: 'gpt-5.2' })
  assert.deepEqual([gemini.report.model, gemini.report.modelFrom, gemini.defaultModel], ['gemini-3-flash', 'settings', null])
  // A Claude model of the page stays out while another provider is chosen in the settings.
  const page = resolveChoice({ provider: 'claude', model: 'claude-sonnet-5-5', endpointUrl: null }, { MADISON_PROVIDER: 'codex' })
  assert.equal(page.defaultModel, null)
  assert.equal(page.report.model, null)
  // Once the runtime lands, the same choice runs.
  const later = resolveChoice({ provider: 'codex', model: 'gpt-5.2', endpointUrl: null }, {}, ['claude', 'codex'])
  assert.equal(later.report.running, 'codex')
  assert.equal(later.report.model, 'gpt-5.2')
})

test('the choice: MADISON_PROVIDER of the settings wins, and the keys of the settings are reported, never their value', () => {
  const env = { MADISON_PROVIDER: 'gemini', OPENAI_API_KEY: 'sk-settings-key-value', GEMINI_API_KEY: ' ' }
  const { report } = resolveChoice({ provider: 'claude', model: 'claude-opus-5-5', endpointUrl: null }, env)
  assert.equal(report.chosen, 'gemini')
  assert.equal(report.chosenFrom, 'settings')
  assert.equal(report.model, null)
  assert.deepEqual(report.keysInSettings, { openai: true, gemini: false, endpoint: false })
  assert.equal(resolveChoice(null, { OPENAI_BASE_URL: 'https://gw.example.com/v1' }).report.keysInSettings.endpoint, true)
  assert.ok(!JSON.stringify(report).includes('sk-settings'))
  // A word that is no provider is no setting.
  assert.equal(resolveChoice(null, { MADISON_PROVIDER: 'mistral' }).report.chosen, 'claude')
})

test('an answer of the web app in another form is no choice', () => {
  assert.deepEqual(parseChoice({ provider: 'codex', model: 'gpt-5.2', endpointUrl: 'https://gw.example.com/v1' }), {
    provider: 'codex',
    model: 'gpt-5.2',
    endpointUrl: 'https://gw.example.com/v1',
  })
  for (const bad of [
    null,
    'claude',
    { provider: 'mistral' },
    { provider: 'codex', model: 'gpt 5; rm' },
    { provider: 'codex', endpointUrl: 'http://gw.example.com' },
    { provider: 'claude', endpointUrl: 'https://gw.example.com' },
  ])
    assert.equal(parseChoice(bad), null, JSON.stringify(bad))
})

test('the watch asks the web app with the callback token, applies the choice to the config, and renews the processes', async () => {
  const cfg = { defaultModel: null, jobModel: null } as Pick<Config, 'defaultModel' | 'jobModel'>
  const asked: { url: string; auth: string | null; redirect?: RequestInit['redirect'] }[] = []
  let body: unknown = { choice: { provider: 'claude', model: 'claude-sonnet-5-5', endpointUrl: null } }
  const fetchImpl = (async (url: string, init: RequestInit) => {
    asked.push({ url, auth: new Headers(init.headers).get('authorization'), redirect: init.redirect })
    return answer(body)
  }) as unknown as typeof fetch
  let renewed = 0
  const lines: string[] = []
  const watch = new ModelChoiceWatch({ target, cfg, env: {}, log: (line) => lines.push(line), fetchImpl, onChange: () => renewed++ })
  try {
    assert.equal(await watch.ask(), true)
    assert.deepEqual(asked, [
      { url: 'http://web:3000/api/internal/madison/model-choice', auth: 'Bearer callback-token', redirect: 'error' },
    ])
    assert.equal(cfg.defaultModel, 'claude-sonnet-5-5')
    assert.equal(renewed, 1)
    // The same answer again changes nothing.
    await watch.ask()
    assert.equal(renewed, 1)
    // Another provider: reported, not run, and the Claude model goes back to the default.
    body = { choice: { provider: 'codex', model: 'gpt-5.2', endpointUrl: 'https://gw.example.com/v1' } }
    await watch.ask()
    assert.equal(watch.report().chosen, 'codex')
    assert.equal(watch.report().running, 'claude')
    assert.equal(cfg.defaultModel, null)
    assert.equal(renewed, 2)
    assert.ok(lines.some((line) => line.includes('not available yet')))
    assert.ok(!lines.join('\n').includes('gw.example.com'))
  } finally {
    watch.stop()
  }
})

test('the watch keeps its choice when the web app gives no answer, and takes "stores no choice" as none', async () => {
  const cfg = { defaultModel: null, jobModel: null } as Pick<Config, 'defaultModel' | 'jobModel'>
  let reply: () => Response = () => answer({ choice: { provider: 'claude', model: 'claude-opus-5-5', endpointUrl: null } })
  const fetchImpl = (async () => reply()) as unknown as typeof fetch
  const lines: string[] = []
  const watch = new ModelChoiceWatch({ target, cfg, env: {}, log: (line) => lines.push(line), fetchImpl })
  try {
    await watch.ask()
    assert.equal(cfg.defaultModel, 'claude-opus-5-5')
    for (const next of [
      () => answer('{', 200),
      () => answer({}, 500),
      () => answer({ choice: { provider: 'x' } }),
      () => answer('gone', 404),
    ]) {
      reply = next
      assert.equal(await watch.ask(), false)
      assert.equal(cfg.defaultModel, 'claude-opus-5-5')
    }
    // Said once, not on each question.
    assert.equal(lines.filter((line) => line.includes('no answer')).length, 1)
    reply = () => answer({ error: { message: 'This Madison stores no choice' } }, 404)
    assert.equal(await watch.ask(), true)
    assert.equal(cfg.defaultModel, null)
  } finally {
    watch.stop()
  }
})

test('codex login status: only the kind of sign-in, never the line that Codex prints', async () => {
  assert.equal(readCodexStatus('Logged in using ChatGPT', 0), 'chatgpt')
  assert.equal(readCodexStatus('Logged in using an API key - sk-proj-***ABCD', 0), 'api_key')
  assert.equal(readCodexStatus('Not logged in', 1), 'none')
  assert.equal(readCodexStatus('', 'ENOENT'), 'missing')
  assert.equal(readCodexStatus('env: codex: No such file or directory', 127), 'missing')
  assert.equal(readCodexStatus('something else', 2), 'unknown')
  const runs: { command: string; args: string[]; env: NodeJS.ProcessEnv }[] = []
  const exec = async (command: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }) => {
    runs.push({ command, args, env: opts.env })
    return { stdout: '', stderr: 'Logged in using ChatGPT\n' }
  }
  const env = { PATH: '/usr/bin', HOME: '/home/agent', OPENAI_API_KEY: 'sk-secret', MADISON_AGENT_TOKEN: 'x', CODEX_HOME: '/data/codex' }
  assert.equal(await codexLoginStatus('codex', '/tmp', env, exec), 'chatgpt')
  assert.deepEqual(runs, [
    { command: 'codex', args: ['login', 'status'], env: { PATH: '/usr/bin', HOME: '/home/agent', CODEX_HOME: '/data/codex' } },
  ])
  assert.deepEqual(codexStatusEnv({ OPENAI_API_KEY: 'sk-secret' }), {})
  const failing = async () => {
    throw Object.assign(new Error('Command failed: codex login status\nNot logged in'), { code: 1, stdout: '', stderr: 'Not logged in' })
  }
  assert.equal(await codexLoginStatus('codex', '/tmp', env, failing), 'none')
  const missing = async () => {
    throw Object.assign(new Error('spawn codex ENOENT'), { code: 'ENOENT' })
  }
  assert.equal(await codexLoginStatus('codex', '/tmp', env, missing), 'missing')
  const slow = async () => {
    throw Object.assign(new Error('timeout'), { killed: true, code: null })
  }
  assert.equal(await codexLoginStatus('codex', '/tmp', env, slow), 'unknown')
})

test('a refused login of codex login: the watch says which one, its ChatGPT sign-in or the key that it saved', async () => {
  let look: 'chatgpt' | 'api_key' = 'api_key'
  const watch = new CodexLoginWatch(async () => look, 'cmd', {
    access: () => ({ kind: 'login', id: 'login' }),
    stamp: () => 'file-1',
  })
  await watch.check()
  assert.equal(watch.refusedLogin(), null)
  watch.refused()
  await watch.check()
  assert.equal(watch.report(), 'refused')
  assert.equal(watch.refusedLogin(), 'api_key')
  look = 'chatgpt'
  await watch.check()
  assert.equal(watch.refusedLogin(), 'chatgpt')
  watch.worked()
  assert.equal(watch.refusedLogin(), null)
})

test('an expired ChatGPT sign-in: Codex refused it, so /health says refused until a turn works or a sign-in changes the file', async () => {
  let look: 'chatgpt' | 'none' = 'chatgpt'
  let stamp: string | null = 'file-1'
  let access: 'login' | 'key' = 'login'
  let keyId = 'key-1'
  const watch = new CodexLoginWatch(async () => look, 'cmd', {
    access: () => (access === 'key' ? { kind: 'key', id: keyId } : { kind: 'login', id: 'chatgpt' }),
    stamp: () => stamp,
  })
  await watch.check()
  assert.equal(watch.report(), 'chatgpt')
  // Unauthorized on the ChatGPT login: refused, and `codex login status`, which still says ChatGPT, does not clear it.
  watch.refused()
  assert.equal(watch.report(), 'refused')
  await watch.check()
  assert.equal(watch.report(), 'refused')
  assert.equal(watch.keyRefused(), false, 'never the key')
  // A turn that works clears it.
  watch.worked()
  assert.equal(watch.report(), 'chatgpt')
  // A sign-in in a terminal rewrites the login file: the next look clears it, with no turn first.
  watch.refused()
  stamp = 'file-2'
  await watch.check()
  assert.equal(watch.report(), 'chatgpt')
  // No login file at all, then one: the same.
  stamp = null
  watch.refused()
  stamp = 'file-3'
  await watch.check()
  assert.equal(watch.report(), 'chatgpt')
  // Signed out after a refusal: 'none' says it, not 'refused'. (refused() starts a look: a check joins it, so wait for it.)
  watch.refused()
  await watch.check()
  look = 'none'
  await watch.check()
  assert.equal(watch.report(), 'none')
  // Unauthorized on an API key: the key is refused, never the ChatGPT sign-in; a new key clears it.
  look = 'chatgpt'
  watch.worked()
  await watch.check()
  access = 'key'
  watch.refused()
  await watch.check()
  assert.equal(watch.report(), 'chatgpt')
  assert.equal(watch.keyRefused(), true)
  // Another key (typed, or another endpoint's) is another access: the refusal does not name it, and comes back with the old one.
  keyId = 'key-2'
  assert.equal(watch.keyRefused(), false)
  keyId = 'key-1'
  assert.equal(watch.keyRefused(), true)
  // A device sign-in clears the login's refusal only: a refused key wins over the login, so it stays.
  watch.signedIn()
  assert.equal(watch.keyRefused(), true)
  watch.worked()
  assert.equal(watch.keyRefused(), false, 'a turn that works clears it')
  // A turn that started on another access (a key typed while it ran) says nothing of the one in use now: neither its
  // refusal nor its success. One that started on this access does.
  assert.equal(watch.accessKind(), 'key')
  const old = watch.accessId()
  assert.equal(old, 'key-1')
  keyId = 'key-2'
  watch.refused(old)
  assert.equal(watch.keyRefused(), false, 'a late refusal of the old key')
  watch.refused('key-2')
  assert.equal(watch.keyRefused(), true)
  watch.worked(old)
  assert.equal(watch.keyRefused(), true, 'a success on the old access does not clear the new one')
  watch.worked('key-2')
  assert.equal(watch.keyRefused(), false)
  // The login's id has the stamp of its file: a turn that started before a sign-in, and fails after it, says nothing of it.
  access = 'login'
  stamp = 'file-4'
  assert.equal(watch.accessKind(), 'login')
  const before = watch.accessId()
  assert.equal(before, 'chatgpt:file-4')
  stamp = 'file-5'
  watch.refused(before)
  await watch.check()
  assert.equal(watch.report(), 'chatgpt', 'the new sign-in is not marked expired')
  watch.refused(watch.accessId())
  await watch.check()
  assert.equal(watch.report(), 'refused')
  // A look at the file that fails for a moment (undefined) keeps the last stamp: no clear, no new id.
  const id = watch.accessId()
  stamp = undefined as unknown as string | null
  assert.equal(watch.accessId(), id)
  await watch.check()
  assert.equal(watch.report(), 'refused')
  stamp = 'file-5'
  // A key's turn that works says nothing of the login: its refusal stays.
  access = 'key'
  watch.worked(watch.accessId())
  access = 'login'
  assert.equal(watch.report(), 'refused')
  // And a login's turn that works leaves a refused key refused.
  access = 'key'
  watch.refused(watch.accessId())
  access = 'login'
  watch.worked(watch.accessId())
  assert.equal(watch.report(), 'chatgpt')
  access = 'key'
  assert.equal(watch.keyRefused(), true)
})

test('a new login file (a sign-in) is told once per change: main.ts renews the Codex chats then', async () => {
  let stamp: string | null | undefined = 'file-1'
  const changes: number[] = []
  const watch = new CodexLoginWatch(async () => 'chatgpt', 'cmd', {
    access: () => ({ kind: 'login', id: 'chatgpt' }),
    stamp: () => stamp,
    onLoginFile: () => changes.push(1),
  })
  await watch.check()
  assert.equal(changes.length, 0, 'the first look is no change')
  await watch.check()
  assert.equal(changes.length, 0)
  stamp = 'file-2'
  watch.signedIn()
  await watch.check()
  assert.equal(changes.length, 1, 'once for one change')
  stamp = undefined
  await watch.check()
  stamp = 'file-2'
  await watch.check()
  assert.equal(changes.length, 1, 'a failed look is no change')
  stamp = null
  await watch.check()
  assert.equal(changes.length, 2, 'a signed-out file is one')
})

test('the stamp of the login file: its time, size and inode, never its content; null with no file', async () => {
  const home = mkdtempSync(join(tmpdir(), 'madison-codex-stamp-'))
  try {
    assert.equal(loginFileStamp(home), null)
    writeFileSync(join(home, 'auth.json'), '{"x":"secret-token-a"}')
    const first = loginFileStamp(home)!
    assert.match(first, /^[\d.]+:\d+:\d+$/)
    assert.ok(!first.includes('secret'))
    writeFileSync(join(home, 'auth.json'), '{"x":"a-longer-secret-token-b"}')
    assert.notEqual(loginFileStamp(home), first)
    // A look that fails for another reason than no file: undefined (the watch keeps its last stamp).
    assert.equal(loginFileStamp(join(home, 'auth.json')), undefined)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('the Codex watch runs one look at a time, and keeps the last state', async () => {
  let looks = 0
  const watch = new CodexLoginWatch(async () => {
    looks++
    return 'none'
  }, 'codex login --device-auth')
  assert.equal(watch.report(), 'unknown')
  const [a, b] = await Promise.all([watch.check(), watch.check()])
  assert.deepEqual([a, b, looks, watch.report()], ['none', 'none', 1, 'none'])
  const broken = new CodexLoginWatch(async () => {
    throw new Error('boom')
  }, 'codex login --device-auth')
  assert.equal(await broken.check(), 'unknown')
})

test('the routes: /health reports the provider and the Codex sign-in, and the two routes need the token', async () => {
  let codexState: 'none' | 'chatgpt' | 'refused' = 'none'
  let keyRefused = false
  let endpoint = false
  let asks = 0
  let checks = 0
  let keyAsks = 0
  const report = resolveChoice({ provider: 'codex', model: 'gpt-5.2', endpointUrl: null }, { OPENAI_API_KEY: 'sk-in-settings' }).report
  const app = createApp({
    store: {} as never,
    manager: { liveCount: 0, queuedTurns: 0 } as never,
    jobs: {} as never,
    cfg: { token: TOKEN } as unknown as Config,
    version: 'test',
    log: quiet,
    titles: {} as never,
    modelChoice: { report: () => report, ask: async () => (asks++, true) },
    codexLogin: {
      report: () => codexState,
      check: async () => (checks++, (codexState = 'chatgpt')),
      keyRefused: () => keyRefused,
      refusedLogin: () => (codexState === 'refused' ? 'api_key' : null),
      signInCommand: 'CODEX_HOME=/d/codex codex login --device-auth',
    },
    codexKey: () => 'app',
    codexEndpoint: () => endpoint,
    codexKeys: { ask: async () => (keyAsks++, true) },
  })
  // While Codex is not started, /health has no codexKey and no geminiKey (null is the ChatGPT login, or no Gemini key).
  const idle = createApp({
    store: {} as never,
    manager: { liveCount: 0, queuedTurns: 0 } as never,
    jobs: {} as never,
    cfg: { token: TOKEN } as unknown as Config,
    version: 'test',
    log: quiet,
    titles: {} as never,
    codexKey: () => undefined,
    geminiKey: () => undefined,
  })
  const idleHealth = (await (await idle.request('/health')).json()) as Record<string, unknown>
  assert.ok(!('codexKey' in idleHealth) && !('geminiKey' in idleHealth))
  const health = (await (await app.request('/health')).json()) as Record<string, unknown>
  assert.deepEqual(health.provider, report)
  assert.equal(health.codexLogin, 'none')
  // Where Codex's key comes from, for the login gate of the web app: a key typed in the page counts.
  assert.equal(health.codexKey, 'app')
  assert.ok(!JSON.stringify(health).includes('sk-in-settings'))
  assert.ok(!JSON.stringify(health).includes('/d/codex'), 'the folder is for the authed routes only')
  for (const path of ['/model-choice/changed', '/codex-login/check'])
    assert.equal((await app.request(path, { method: 'POST' })).status, 401)
  assert.equal((await app.request('/codex-login')).status, 401)
  const auth = { authorization: `Bearer ${TOKEN}` }
  assert.deepEqual(await (await app.request('/model-choice/changed', { method: 'POST', headers: auth })).json(), { ok: true, taken: true })
  assert.deepEqual(await (await app.request('/codex-login/check', { method: 'POST', headers: auth })).json(), {
    ok: true,
    codexLogin: 'chatgpt',
    signInCommand: 'CODEX_HOME=/d/codex codex login --device-auth',
  })
  assert.deepEqual(await (await app.request('/codex-login', { headers: auth })).json(), {
    ok: true,
    codexLogin: 'chatgpt',
    signInCommand: 'CODEX_HOME=/d/codex codex login --device-auth',
  })
  // A key typed or removed in the page: the same route asks for the keys again too, at once.
  assert.deepEqual([asks, checks, keyAsks], [1, 1, 1])
  // Codex refused the key in use: /health says so, never which key.
  assert.ok(!('codexKeyRefused' in health))
  keyRefused = true
  const refused = (await (await app.request('/health')).json()) as Record<string, unknown>
  assert.equal(refused.codexKeyRefused, true)
  assert.ok(!('codexKeyRefused' in ((await (await idle.request('/health')).json()) as Record<string, unknown>)))
  // A refused login of codex login: which one. Missing while not refused.
  assert.ok(!('codexLoginRefused' in health))
  codexState = 'refused'
  const loginRefused = (await (await app.request('/health')).json()) as Record<string, unknown>
  assert.equal(loginRefused.codexLogin, 'refused')
  assert.equal(loginRefused.codexLoginRefused, 'api_key')
  // A custom endpoint: true, never its address; missing without one, and while Codex is not started.
  assert.ok(!('codexEndpoint' in health))
  endpoint = true
  assert.equal(((await (await app.request('/health')).json()) as Record<string, unknown>).codexEndpoint, true)
  assert.ok(!('codexEndpoint' in idleHealth))
})

test('a Gemini install: /health says where its key comes from, never the key; a change in the page asks for it again', async () => {
  let keyAsks = 0
  let source: 'settings' | 'app' | null = null
  const app = createApp({
    store: {} as never,
    manager: { liveCount: 0, queuedTurns: 0 } as never,
    jobs: {} as never,
    cfg: { token: TOKEN } as unknown as Config,
    version: 'test',
    log: quiet,
    titles: {} as never,
    modelChoice: { report: () => ({}) as never, ask: async () => true },
    geminiKey: () => source,
    geminiKeys: { ask: async () => (keyAsks++, true) },
  })
  const health = async () => (await (await app.request('/health')).json()) as Record<string, unknown>
  // No key: the web app's gate holds the work that needs one.
  assert.equal((await health()).geminiKey, null)
  source = 'app'
  assert.equal((await health()).geminiKey, 'app')
  assert.equal('codexKey' in (await health()), false)
  const auth = { authorization: `Bearer ${TOKEN}` }
  assert.deepEqual(await (await app.request('/model-choice/changed', { method: 'POST', headers: auth })).json(), { ok: true, taken: true })
  assert.equal(keyAsks, 1)
})

test('without the watches, /health says nothing of them and the routes do not exist', async () => {
  const app = createApp({
    store: {} as never,
    manager: { liveCount: 0, queuedTurns: 0 } as never,
    jobs: {} as never,
    cfg: { token: TOKEN } as unknown as Config,
    version: 'test',
    log: quiet,
    titles: {} as never,
  })
  const health = (await (await app.request('/health')).json()) as Record<string, unknown>
  assert.equal('provider' in health, false)
  assert.equal('codexLogin' in health, false)
  assert.equal('codexKey' in health, false)
  assert.equal('geminiKey' in health, false)
  const auth = { authorization: `Bearer ${TOKEN}` }
  assert.equal((await app.request('/model-choice/changed', { method: 'POST', headers: auth })).status, 404)
  assert.equal((await app.request('/codex-login/check', { method: 'POST', headers: auth })).status, 404)
})

test('the keys of the other providers never reach Claude Code or its shell', () => {
  const env = childEnv({
    PATH: '/bin',
    OPENAI_API_KEY: 'sk-openai-in-settings',
    GEMINI_API_KEY: 'gemini-in-settings',
    MADISON_PROVIDER: 'codex',
  })
  assert.equal(env.OPENAI_API_KEY, undefined)
  assert.equal(env.GEMINI_API_KEY, undefined)
  assert.equal(env.PATH, '/bin')
})

test('the ChatGPT sign-in command: Codex as the service user, with the CODEX_HOME of Madison', () => {
  const home = codexHome('/data/service/.local/share/madison-agentd')
  assert.equal(home, '/data/service/.local/share/madison-agentd/codex')
  assert.equal(signInCommand('computer', '/home/me/data/codex', 'codex'), 'CODEX_HOME=/home/me/data/codex codex login --device-auth')
  // CODEX_BIN: the same program as the check.
  assert.equal(
    signInCommand('computer', '/d/codex', '/opt/codex/bin/codex'),
    'CODEX_HOME=/d/codex /opt/codex/bin/codex login --device-auth',
  )
  // In the image `docker compose exec` runs as the service's user: never as the agent user, which can read its own home.
  assert.equal(signInCommand('docker', home), `docker compose exec agent env CODEX_HOME=${home} codex login --device-auth`)
  assert.equal(
    signInCommand('docker', '/d/codex', '/opt/codex'),
    'docker compose exec agent env CODEX_HOME=/d/codex /opt/codex login --device-auth',
  )
  // A folder with a space or a quote: only the value is quoted, so the copied line stays a setting.
  assert.equal(signInCommand('computer', "/home/a b/it's/codex"), `CODEX_HOME='/home/a b/it'\\''s/codex' codex login --device-auth`)
  // The status check gets Madison's folder, the one of the command and of the runtime.
  assert.equal(codexStatusEnv({ PATH: '/bin' }, home).CODEX_HOME, home)
  assert.equal(codexStatusEnv({ PATH: '/bin', CODEX_HOME: '/own' }, home).CODEX_HOME, home)
})

test('the endpoint chosen with Codex is kept, never reported, and a new one renews the processes', async () => {
  let renewed = 0
  let answer: unknown = { choice: { provider: 'codex', model: null, endpointUrl: 'https://gw.example/v1' } }
  const fetchImpl = (async () => Response.json(answer)) as typeof fetch
  const watch = new ModelChoiceWatch({
    target: { baseUrl: 'https://app.test', token: 'cb' } as never,
    cfg: { defaultModel: null, jobModel: null },
    log: quiet,
    env: { MADISON_PROVIDER: 'codex' },
    fetchImpl,
    onChange: () => renewed++,
  })
  await watch.ask()
  assert.equal(watch.endpointUrl(), 'https://gw.example/v1')
  assert.ok(!JSON.stringify(watch.report()).includes('gw.example'))
  assert.equal(renewed, 1)
  await watch.ask()
  assert.equal(renewed, 1, 'the same endpoint: nothing to renew')
  // Another provider chosen: Codex still runs (MADISON_PROVIDER), and its chats stay on the endpoint, never on OpenAI.
  answer = { choice: { provider: 'claude', model: null, endpointUrl: null } }
  await watch.ask()
  assert.equal(watch.endpointUrl(), 'https://gw.example/v1')
  assert.equal(renewed, 1)
  // Codex chosen with no endpoint: the person chose OpenAI itself.
  answer = { choice: { provider: 'codex', model: null, endpointUrl: null } }
  await watch.ask()
  assert.equal(watch.endpointUrl(), null)
  assert.equal(renewed, 2)
  watch.stop()
})

test('on a Claude install the endpoint chosen with Codex is not kept and ends no process', async () => {
  let renewed = 0
  let answer: unknown = { choice: { provider: 'codex', model: null, endpointUrl: 'https://gw.example/v1' } }
  const watch = new ModelChoiceWatch({
    target: { baseUrl: 'https://app.test', token: 'cb' } as never,
    cfg: { defaultModel: null, jobModel: null },
    log: quiet,
    env: {},
    fetchImpl: (async () => Response.json(answer)) as typeof fetch,
    onChange: () => renewed++,
  })
  await watch.ask()
  answer = { choice: { provider: 'codex', model: null, endpointUrl: 'https://other.example/v1' } }
  await watch.ask()
  assert.equal(watch.endpointUrl(), null)
  assert.equal(renewed, 0)
  watch.stop()
})

test('with the runtimes (MCP proxy on), the provider of the page runs: the switch hears each change, the settings win', async () => {
  const heard: string[] = []
  let renewed = 0
  let answer: unknown = { choice: { provider: 'codex', model: 'gpt-x', endpointUrl: 'https://gw.example/v1' } }
  const make = (env: NodeJS.ProcessEnv, available?: typeof RUNTIME_PROVIDERS) =>
    new ModelChoiceWatch({
      target: { baseUrl: 'https://app.test', token: 'cb' } as never,
      cfg: { defaultModel: null, jobModel: null },
      log: quiet,
      env,
      fetchImpl: (async () => Response.json(answer)) as typeof fetch,
      onChange: () => renewed++,
      onProvider: (p) => heard.push(p),
      available,
    })
  const watch = make({}, RUNTIME_PROVIDERS)
  await watch.ask()
  assert.equal(watch.report().running, 'codex')
  assert.equal(watch.report().model, 'gpt-x')
  assert.equal(watch.endpointUrl(), 'https://gw.example/v1', 'the endpoint of a Codex chosen in the page')
  answer = { choice: { provider: 'gemini', model: null, endpointUrl: null } }
  await watch.ask()
  answer = { choice: { provider: 'claude', model: null, endpointUrl: null } }
  await watch.ask()
  assert.deepEqual(heard, ['codex', 'gemini', 'claude'])
  assert.equal(watch.endpointUrl(), 'https://gw.example/v1', 'kept for the chats that run on Codex')
  assert.equal(watch.report().canSwitch, true)
  assert.equal(watch.report().switchNeeds, null)
  watch.stop()

  // MADISON_PROVIDER wins: the page's choice changes nothing that runs.
  heard.length = 0
  answer = { choice: { provider: 'codex', model: null, endpointUrl: null } }
  const locked = make({ MADISON_PROVIDER: 'claude' }, RUNTIME_PROVIDERS)
  await locked.ask()
  assert.equal(locked.report().running, 'claude')
  assert.equal(locked.report().chosenFrom, 'settings')
  assert.deepEqual(heard, [])
  assert.equal(locked.report().canSwitch, false)
  assert.match(locked.report().switchNeeds!, /^MADISON_PROVIDER in \.env chooses the provider/)
  locked.stop()

  // Without the MCP proxy, Codex and Gemini cannot run: Claude runs, and the page's choice is reported.
  const noProxy = make({})
  await noProxy.ask()
  assert.equal(noProxy.report().chosen, 'codex')
  assert.equal(noProxy.report().running, 'claude')
  assert.deepEqual(heard, [])
  assert.equal(noProxy.report().canSwitch, false)
  assert.match(noProxy.report().switchNeeds!, /AGENT_MCP_PROXY=on and AGENT_USER/)
  // A new model of a provider that does not run ends no Claude process.
  const before = renewed
  answer = { choice: { provider: 'codex', model: 'gpt-other', endpointUrl: null } }
  await noProxy.ask()
  assert.equal(renewed, before)
  noProxy.stop()
  assert.ok(renewed >= 1)
})

test('a Claude chat keeps the Claude model of the page while another provider is chosen; MADISON_PROVIDER takes no page model', async () => {
  let renewed = 0
  let answer: unknown = { choice: { provider: 'claude', model: 'claude-opus-5-5', endpointUrl: null } }
  const cfg = { defaultModel: null as string | null, jobModel: null as string | null }
  const make = (env: NodeJS.ProcessEnv) =>
    new ModelChoiceWatch({
      target: { baseUrl: 'https://app.test', token: 'cb' } as never,
      cfg,
      log: quiet,
      env,
      fetchImpl: (async () => Response.json(answer)) as typeof fetch,
      onChange: () => renewed++,
      available: RUNTIME_PROVIDERS,
    })
  const watch = make({})
  await watch.ask()
  assert.equal(cfg.defaultModel, 'claude-opus-5-5')
  assert.equal(renewed, 1)
  answer = { choice: { provider: 'codex', model: 'gpt-x', endpointUrl: null } }
  await watch.ask()
  assert.equal(cfg.defaultModel, 'claude-opus-5-5', 'the Claude chats that still run keep their model')
  assert.equal(watch.appModel('codex'), 'gpt-x')
  assert.equal(watch.appModel('claude'), 'claude-opus-5-5')
  watch.stop()

  // MADISON_PROVIDER=codex: Codex takes CODEX_MODEL or its default, never the page's model (as /health says).
  answer = { choice: { provider: 'codex', model: 'gpt-x', endpointUrl: null } }
  const locked = make({ MADISON_PROVIDER: 'codex' })
  await locked.ask()
  assert.equal(locked.appModel('codex'), null)
  assert.equal(locked.report().model, null)
  locked.stop()

  // MADISON_PROVIDER=codex and a Claude model stored in the page from before: the Claude chats keep the default, as on main.
  cfg.defaultModel = null
  cfg.jobModel = null
  answer = { choice: { provider: 'claude', model: 'claude-opus-5-5', endpointUrl: null } }
  const before = make({ MADISON_PROVIDER: 'codex' })
  await before.ask()
  answer = { choice: { provider: 'gemini', model: null, endpointUrl: null } }
  await before.ask()
  assert.equal(cfg.defaultModel, null)
  assert.equal(cfg.jobModel, null)
  before.stop()
})
