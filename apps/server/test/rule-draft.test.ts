import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApp, type Deps } from '../src/app.ts'
import type { Config } from '../src/config.ts'
import { RULE_DRAFT_PROMPT, ruleDraftAnswer, ruleDraftMessage } from '@madison/chat-tools'
import { NO_CLAUDE_LINE, RULE_DRAFT_SCHEMA, ruleDraftWriter } from '../src/rule-draft.ts'
import { HttpError } from '../src/types.ts'

const TOKEN = 't'.repeat(32)
const cfg = {
  token: TOKEN,
  agentCwd: '/srv/madison',
  zernioApiKey: null,
  claudeExecutable: '/bin/claude',
  titleModel: 'claude-haiku-5-5',
  jobModel: 'claude-sonnet-5-5',
} as unknown as Config

type Call = { prompt: unknown; options: Record<string, unknown> }

/** A stand-in for the SDK's `query`: records the call and yields the given messages, after `gate`. */
function fakeRun(messages: Record<string, unknown>[], calls: Call[] = [], gate?: Promise<void>) {
  return ((args: Call) => {
    calls.push(args)
    return (async function* () {
      await gate
      for (const m of messages) yield m
    })()
  }) as never
}
const rule = () => ({
  why: 'Your campaigns spend about 40 EUR a day.',
  customerId: 'act_999',
  name: 'Spend twice the usual',
  level: 'campaign',
  every: '1h',
  conditions: [{ metric: 'spend', window: 'today', op: '>', value: 2, compareTo: 'usual' }],
})
const answered = (structured_output: unknown) => ({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output })
const request = (over: Record<string, unknown> = {}) => ({
  text: 'tell me when a campaign spends twice its usual in a day',
  userEmail: 'person@example.test',
  customerId: 'act_1',
  context: { platform: 'meta', currency: 'EUR' },
  ...over,
})

test('a draft is one run with no tools but the structured answer, no MCP servers, settings or saved session', async () => {
  const calls: Call[] = []
  const write = ruleDraftWriter(
    cfg,
    () => {},
    null,
    fakeRun([{ type: 'system', subtype: 'init' }, answered({ rule: rule(), problem: null })], calls),
  )

  const answer = await write(request())
  // The account is the one the person chose, whatever the run wrote.
  assert.deepEqual(answer, { rule: { ...rule(), customerId: 'act_1' }, problem: null })

  const { prompt, options } = calls[0]!
  assert.equal(prompt, ruleDraftMessage(request()))
  assert.match(String(prompt), /<data>\n\{"platform":"meta","currency":"EUR","customerId":"act_1"\}\n<\/data>\n<words>\ntell me when/)
  assert.equal(options.systemPrompt, RULE_DRAFT_PROMPT)
  assert.equal(options.model, 'claude-sonnet-5-5')
  assert.deepEqual(options.tools, [])
  assert.deepEqual(options.mcpServers, {})
  assert.deepEqual(options.settingSources, [])
  assert.equal(options.strictMcpConfig, true)
  assert.equal(options.persistSession, false)
  assert.match(String(options.cwd), /madison-rule-draft-/)
  assert.deepEqual(options.outputFormat, { type: 'json_schema', schema: RULE_DRAFT_SCHEMA })
  const decide = options.canUseTool as (name: string, input: Record<string, unknown>) => Promise<{ behavior: string }>
  assert.equal((await decide('StructuredOutput', {})).behavior, 'allow')
  for (const name of ['Bash', 'Write', 'Edit', 'mcp__zernio__call_tool', 'WebFetch'])
    assert.equal((await decide(name, {})).behavior, 'deny')
})

test('the schema the model gets has the rule and the problem, without size keywords', () => {
  const text = JSON.stringify(RULE_DRAFT_SCHEMA)
  assert.doesNotMatch(text, /"(maxLength|minLength|maxItems|minItems|pattern|minimum|maximum|\$schema)"/)
  const { properties, required } = RULE_DRAFT_SCHEMA as { properties: Record<string, unknown>; required: string[] }
  assert.deepEqual(Object.keys(properties).sort(), ['problem', 'rule'])
  assert.deepEqual(required.sort(), ['problem', 'rule'])
  assert.match(text, /compareTo/)
})

test("words that make no rule answer the run's one line; a rule that fails the check never passes", () => {
  const lines: string[] = []
  const log = (line: string) => lines.push(line)
  assert.deepEqual(ruleDraftAnswer({ rule: null, problem: '  Madison cannot watch\nreach on Google Ads. ' }, 'act_1', log), {
    rule: null,
    problem: 'Madison cannot watch reach on Google Ads.',
  })
  const invalid = ruleDraftAnswer({ rule: { ...rule(), conditions: [] }, problem: null }, 'act_1', log)
  assert.equal(invalid.rule, null)
  assert.match(String(invalid.problem), /could not make a valid rule/)
  assert.match(lines.join('\n'), /conditions/)
  // A change that the words asked for passes the shape: the web app still shows the form before any save.
  const acting = { ...rule(), change: { step: { type: 'ads.pause' }, cooldown: '1d', maxChangesPerDay: 2 } }
  assert.equal(ruleDraftAnswer({ rule: acting, problem: null }, 'act_1', log).problem, null)
  assert.match(String(ruleDraftAnswer(null, 'act_1', log).problem), /could not make a valid rule/)
  assert.equal(ruleDraftAnswer({ rule: null, problem: 'x'.repeat(500) }, 'act_1', log).problem?.length, 200)
})

test('without a Claude login the draft says so in one line, and no run starts', async () => {
  const calls: Call[] = []
  const write = ruleDraftWriter(cfg, () => {}, { needed: true, refused: () => {} }, fakeRun([], calls))
  await assert.rejects(write(request()), { status: 409, code: 'login_needed', message: NO_CLAUDE_LINE })
  assert.equal(calls.length, 0)

  let refused = 0
  const refusing = ruleDraftWriter(
    cfg,
    () => {},
    { needed: false, refused: () => refused++ },
    fakeRun([{ type: 'assistant', error: 'authentication_failed', message: { content: [] } }]),
  )
  await assert.rejects(refusing(request()), { status: 409, code: 'login_needed' })
  assert.equal(refused, 1)
})

test('a run that fails, ends with nothing or throws is a 502 with a plain line', async () => {
  const failed = ruleDraftWriter(cfg, () => {}, null, fakeRun([{ type: 'result', subtype: 'error_max_turns', is_error: true, errors: [] }]))
  await assert.rejects(failed(request()), { status: 502, message: /could not write this rule now/ })
  await assert.rejects(ruleDraftWriter(cfg, () => {}, null, fakeRun([]))(request()), { status: 502 })
  const throwing = ruleDraftWriter(cfg, () => {}, null, (() => {
    throw new Error('spawn ENOENT')
  }) as never)
  await assert.rejects(throwing(request()), { status: 502 })
})

test('a run that takes too long is stopped, with a plain line', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let signal: AbortSignal | undefined
  const run = ((args: Call) => {
    signal = (args.options.abortController as AbortController).signal
    return (async function* () {
      await new Promise((resolve) => signal!.addEventListener('abort', resolve))
      // The stopped CLI ends with no result.
      yield { type: 'system', subtype: 'status' }
    })()
  }) as never
  const pending = ruleDraftWriter(cfg, () => {}, null, run)(request())
  await new Promise((resolve) => setImmediate(resolve))
  t.mock.timers.tick(60_000)
  await assert.rejects(pending, { status: 504, code: 'timeout', message: /took too long/ })
  assert.equal(signal?.aborted, true)
})

test('one draft at a time per person, two in all; the slot frees up after', async () => {
  let release = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const write = ruleDraftWriter(cfg, () => {}, null, fakeRun([answered({ rule: rule(), problem: null })], [], gate))

  const first = write(request())
  await assert.rejects(write(request({ userEmail: 'PERSON@example.test' })), { status: 409, code: 'conflict' })
  const second = write(request({ userEmail: 'other@example.test' }))
  await assert.rejects(write(request({ userEmail: 'third@example.test' })), { status: 503, code: 'busy' })
  release()
  await Promise.all([first, second])
  assert.equal((await write(request())).problem, null)
})

function appFixture(ruleDrafts: Deps['ruleDrafts']) {
  const app = createApp({ cfg, version: 't', log: () => {}, ruleDrafts } as unknown as Deps)
  return (body: unknown, auth = `Bearer ${TOKEN}`) =>
    app.request('/rules/draft', {
      method: 'POST',
      headers: { authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
}

test('POST /rules/draft answers the draft behind the bearer, and saves nothing', async () => {
  const asked: unknown[] = []
  const post = appFixture(async (body) => {
    asked.push(body)
    return { rule: rule(), problem: null }
  })
  const answer = await post(request())
  assert.equal(answer.status, 200)
  assert.deepEqual(await answer.json(), { rule: rule(), problem: null })
  assert.equal((await post(request(), 'Bearer wrong')).status, 401)
  assert.deepEqual(asked, [request()])
})

test('POST /rules/draft refuses empty, long or odd input without a run', async () => {
  const post = appFixture(async () => assert.fail('must not start a run'))
  assert.equal((await post(request({ text: '   ' }))).status, 400)
  assert.equal((await post(request({ text: 'x'.repeat(501) }))).status, 400)
  assert.equal((await post(request({ context: 'meta' }))).status, 400)
  assert.equal((await post(request({ context: { big: 'x'.repeat(40_001) } }))).status, 400)
  assert.equal((await post({ ...request(), extra: 1 })).status, 400)
  const { customerId: _gone, ...noAccount } = request()
  assert.equal((await post(noAccount)).status, 400)
})

test("POST /rules/draft passes the writer's statuses on, with their line", async () => {
  for (const [status, code] of [
    [409, 'login_needed'],
    [409, 'conflict'],
    [503, 'busy'],
    [504, 'timeout'],
  ] as const) {
    const answer = await appFixture(async () => {
      throw new HttpError(status, code, `line for ${code}`)
    })(request())
    assert.equal(answer.status, status)
    assert.deepEqual(await answer.json(), { error: { code, message: `line for ${code}` } })
  }
})
