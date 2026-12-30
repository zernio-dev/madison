import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  AGENT_READ_TOOLS,
  AGENT_WRITE_TOOLS,
  agentActionTools,
  isUnattendedTurn,
  siteRefusalOf,
  runAgentAction,
  toolUseIdOf,
  writeHookDecision,
} from '../src/agent-actions.ts'
import { inputProblem, sitesLine, UNATTENDED_MARK } from '@madison/chat-tools'
import { agentWriteHooks, chatSessionOptions, SessionManager, webFetchRoutineHook } from '../src/agent.ts'
import type { Config } from '../src/config.ts'
import { jobToolDecision, SHELL_TOOLS, WRITE_TOOLS, ZERNIO_V2_GATEWAY } from '../src/guard.ts'
import type { RequestRegistry } from '../src/requests.ts'
import { Store } from '../src/store.ts'
import { MADISON_TOOLS, madisonTools } from '../src/tools.ts'

const SESSION = 'a'.repeat(24)
const TARGET = { baseUrl: 'https://madison.test', token: 'madison-token' }

type Call = { url: string; auth: string | null; body: Record<string, unknown> }

function fixture(answer: () => Response | Promise<Response> = () => Response.json({ result: { ok: true } })) {
  const store = new Store(':memory:')
  store.createSession({ id: SESSION, userEmail: 'mia@example.com', permissionMode: 'default', model: null, callbackApp: 'madison' })
  const calls: Call[] = []
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, auth: new Headers(init.headers).get('authorization'), body: JSON.parse(String(init.body)) })
    return answer()
  }) as unknown as typeof fetch
  const lines: string[] = []
  const ctx = { sessionId: SESSION, store, target: TARGET, fetchImpl, log: (line: string) => lines.push(line) }
  return { store, calls, lines, ctx }
}

const text = (res: Awaited<ReturnType<typeof runAgentAction>>) => String((res.content[0] as { text: string }).text)
const say = (store: Store, text: string) =>
  store.append(SESSION, 'user.message', { messageId: `m${Math.random()}`, text, images: [], userEmail: 'mia@example.com' })

test("a tool call goes to the chat app with its token, names the chat (never who it acts for), and answers the app's result", async () => {
  const { store, calls, ctx, lines } = fixture()
  say(store, 'Pause the weekly check')
  const res = await runAgentAction(ctx, 'edit_routine', { routineId: 'b'.repeat(24), enabled: false }, 'toolu_1')
  assert.equal(res.isError, undefined)
  assert.equal(text(res), '{"ok":true}')
  assert.deepEqual(calls, [
    {
      url: 'https://madison.test/api/internal/madison/agent-actions',
      auth: 'Bearer madison-token',
      body: {
        sessionId: SESSION,
        messageSeq: store.lastEvent(SESSION, 'user.message')!.seq,
        wordsSeq: store.lastEvent(SESSION, 'user.message')!.seq,
        toolUseId: 'toolu_1',
        tool: 'edit_routine',
        input: { routineId: 'b'.repeat(24), enabled: false },
      },
    },
  ])
  assert.deepEqual(lines, [`agent-action: session ${SESSION} edit_routine -> HTTP 200`])
})

test('a call acts for the person whose words the turn follows: the message, or a card that was answered in words after it', async () => {
  const colleague = 'sam@example.com'
  const words: [resolution: Record<string, unknown>, by: string | null, counts: boolean][] = [
    [{ answers: { 'Which budget?': 'Raise it' } }, colleague, true],
    [{ decision: 'reject', feedback: 'Only one campaign' }, colleague, true],
    [{ decision: 'deny', message: 'Use Tuesday' }, colleague, true],
    [{ decision: 'deny', message: 'Use Tuesday' }, null, true],
    [{ decision: 'deny' }, colleague, false],
    [{ decision: 'deny', message: '' }, colleague, false],
    [{ decision: 'allow' }, colleague, false],
    [{ decision: 'allow', message: 'Fine' }, colleague, false],
    [{ decision: 'approve' }, colleague, false],
    [{ decision: 'approve', feedback: 'Fine' }, colleague, false],
    [{ cancelled: true, reason: 'interrupted' }, null, false],
  ]
  for (const [resolution, resolvedBy, counts] of words) {
    const { store, calls, ctx } = fixture()
    const asked = say(store, 'Watch the budget').seq
    const answered = store.append(SESSION, 'request.resolved', { requestId: 'r', kind: 'question', resolution, resolvedBy }).seq
    await runAgentAction(ctx, 'list_routines', {}, 'toolu_1')
    assert.deepEqual([calls[0]!.body.messageSeq, calls[0]!.body.wordsSeq], [asked, counts ? answered : asked], JSON.stringify(resolution))
    assert.equal(store.lastWords(SESSION)?.person, counts ? resolvedBy : 'mia@example.com')
    // The next message counts again.
    const next = say(store, 'Go on').seq
    assert.deepEqual(store.lastWords(SESSION), { seq: next, person: 'mia@example.com' })
  }
})

test("the app's refusal reaches the agent with its reason", async () => {
  const { ctx } = fixture(() =>
    Response.json(
      { error: 'schedule.weekdays: Pick days only for a routine that runs on specific days.', code: 'invalid_field_value' },
      { status: 400 },
    ),
  )
  const res = await runAgentAction(ctx, 'create_routine', { name: 'A', prompt: 'B' })
  assert.equal(res.isError, true)
  assert.match(text(res), /refused create_routine \(HTTP 400\): schedule\.weekdays: Pick days/)
})

test("an app without the route (Zernio's app) says the tools work only from a chat in the web app", async () => {
  const { ctx } = fixture(() => new Response('<html>404</html>', { status: 404 }))
  const res = await runAgentAction(ctx, 'list_routines', {})
  assert.equal(res.isError, true)
  assert.match(text(res), /work only from a chat in Madison's web app/)
})

test('an app that does not answer is an error that says the change may have been made', async () => {
  const { ctx } = fixture(() => {
    throw new Error('ECONNRESET')
  })
  const res = await runAgentAction(ctx, 'edit_alert', { alertId: 'c'.repeat(24), action: 'clear' })
  assert.equal(res.isError, true)
  assert.match(
    text(res),
    /No answer from the chat app: ECONNRESET\. The change may or may not have been made: look at the alert before trying again/,
  )
})

test('a chat whose app is not configured gets an error, sends nothing, and logs the refusal', async () => {
  const { calls, ctx, lines } = fixture()
  const res = await runAgentAction({ ...ctx, target: null }, 'list_routines', {})
  assert.equal(res.isError, true)
  assert.equal(calls.length, 0)
  assert.deepEqual(lines, [`agent-action: session ${SESSION} list_routines refused: no app configured`])
})

test('the tool call id the CLI passes in _meta goes with the call, so the web app can match it to the staff approval', async () => {
  assert.equal(toolUseIdOf({ _meta: { 'claudecode/toolUseId': 'toolu_9' } }), 'toolu_9')
  assert.equal(toolUseIdOf({}), undefined)
  assert.equal(toolUseIdOf(undefined), undefined)
  const { store, calls, ctx } = fixture()
  say(store, 'Pause it')
  const edit = agentActionTools(ctx).find((t) => t.name === 'edit_routine')!
  await (edit.handler as (args: unknown, extra: unknown) => Promise<unknown>)(
    { routineId: 'b'.repeat(24), enabled: false },
    { _meta: { 'claudecode/toolUseId': 'toolu_9', progressToken: 2 } },
  )
  assert.equal(calls[0]!.body.toolUseId, 'toolu_9')
})

test('a scheduled, unattended run may read routines but not change routines or alerts', async () => {
  const { store, calls, ctx, lines } = fixture()
  say(
    store,
    `⏱ Scheduled check 3, 10 Dec 2026\n\nCheck CPA\n\n${UNATTENDED_MARK} do not ask questions, state any assumption you make, and finish with a short summary.`,
  )
  assert.equal(isUnattendedTurn(store, SESSION), true)
  for (const name of ['create_routine', 'edit_routine', 'edit_alert'] as const) {
    const res = await runAgentAction(ctx, name, {})
    assert.equal(res.isError, true, name)
    assert.match(text(res), /not available in a scheduled routine run/)
  }
  assert.equal(calls.length, 0)
  assert.ok(lines.includes(`agent-action: session ${SESSION} edit_alert refused: scheduled run`))
  assert.equal((await runAgentAction(ctx, 'list_routines', {})).isError, undefined)
  assert.equal(calls.length, 1)
})

test('the turn after a scheduled run, when staff write in that chat, may change things again', async () => {
  const { store, calls, ctx } = fixture()
  say(store, `Check CPA\n\n${UNATTENDED_MARK} do not ask questions.`)
  say(store, 'Pause this routine, please')
  assert.equal(isUnattendedTurn(store, SESSION), false)
  assert.equal((await runAgentAction(ctx, 'edit_routine', { routineId: 'b'.repeat(24), enabled: false })).isError, undefined)
  assert.equal(calls.length, 1)
})

test('a scheduled run opens the sites of its message only, with web_fetch and with WebFetch; a chat of staff opens any', async () => {
  const { store } = fixture()
  say(store, 'Read https://other.example')
  assert.equal(siteRefusalOf(store, SESSION, 'other.example'), null)
  const hook = webFetchRoutineHook(store, SESSION, () => {}).hooks[0]!
  const decided = async (url: unknown) =>
    JSON.stringify(
      await hook({ hook_event_name: 'PreToolUse', tool_name: 'WebFetch', tool_input: { url }, cwd: '/' } as never, undefined, {
        signal: new AbortController().signal,
      }),
    )
  assert.equal(await decided('https://other.example'), '{}')
  say(store, `Compare with acme.example\n\n${UNATTENDED_MARK} do not ask questions.\n${sitesLine({ prompt: 'Compare with acme.example' })}`)
  assert.equal(siteRefusalOf(store, SESSION, 'www.acme.example'), null)
  assert.match(siteRefusalOf(store, SESSION, 'other.example') ?? '', /add its whole address .* to the text of the routine/)
  assert.equal(await decided('https://acme.example/pricing'), '{}')
  for (const url of ['https://other.example/?q=1', 'http://10.0.0.1/', 'no address', undefined]) assert.match(await decided(url), /"deny"/)
})

test('a scheduled run has no tool that runs a command or changes a file, and the owner can give it both', () => {
  const { store } = fixture()
  const cfg = (shellInRoutines: boolean) =>
    ({
      agentCwd: '/nonexistent',
      claudeExecutable: 'claude',
      mcp: { servers: {} },
      callbackUrl: null,
      callbackToken: null,
      callbackApps: {},
      shellInRoutines,
    }) as unknown as Config
  const optionsOf = (on: boolean) => chatSessionOptions(cfg(on), () => {}, store, SESSION, {}, '/nonexistent-chat')
  say(store, `Check CPA\n\n${UNATTENDED_MARK} do not ask questions.`)
  const { tools, disallowedTools, settings, cwd } = optionsOf(false)
  assert.deepEqual(tools, ['Read', 'Glob', 'Grep', 'Skill', 'ToolSearch', 'WebFetch', 'WebSearch'])
  for (const tool of ['Bash', 'Write', 'Edit', 'CronCreate', ...SHELL_TOOLS, ...WRITE_TOOLS])
    assert.ok(disallowedTools!.includes(tool), tool)
  assert.deepEqual(settings, { disableSkillShellExecution: true, disableAllHooks: true })
  assert.equal(cwd, '/nonexistent-chat')
  const has = (on: boolean) => ['Bash', 'Write'].map((tool) => !optionsOf(on).disallowedTools!.includes(tool))
  assert.deepEqual(has(true), [true, true])
  assert.equal(optionsOf(true).tools, undefined)
  say(store, 'Pause it')
  assert.deepEqual(has(false), [true, true])
  assert.equal(optionsOf(false).tools, undefined)
})

test('staff approve every write on a card in a chat; a scheduled run is refused instead of waiting on a card', () => {
  const { store } = fixture()
  say(store, 'Switch off the weekly check')
  for (const tool of AGENT_WRITE_TOOLS) {
    const { decision, reason } = writeHookDecision(store, SESSION, tool)
    assert.equal(decision, 'ask', tool)
    assert.match(reason, /staff approve/)
  }
  say(store, `Check CPA\n\n${UNATTENDED_MARK} do not ask questions.`)
  for (const tool of AGENT_WRITE_TOOLS) assert.equal(writeHookDecision(store, SESSION, tool).decision, 'deny', tool)
})

test('a chat that an app wrote in starts no chat and writes no routine, also after a message of a person', async () => {
  const { store, ctx, calls } = fixture()
  store.append(SESSION, 'user.message', {
    messageId: 'm1',
    text: 'Start a chat',
    images: [],
    userEmail: 'mia@example.com',
    fromApp: 'Laptop',
  })
  say(store, 'Yes, do it')
  const starts = ['launch_chat', 'create_routine', 'edit_routine'] as const
  for (const tool of AGENT_WRITE_TOOLS) {
    const name = tool.replace('mcp__madison__', '')
    assert.equal(writeHookDecision(store, SESSION, tool).decision, (starts as readonly string[]).includes(name) ? 'deny' : 'ask', tool)
  }
  for (const name of starts) assert.match(text(await runAgentAction(ctx, name, { name: 'A', prompt: 'B' })), /a chat of their own/)
  assert.equal(calls.length, 0)
})

test('a chat that an app wrote in opens no web page and searches no web, also after a message of a person', async () => {
  const { store } = fixture()
  const options = () =>
    chatSessionOptions(
      {
        agentCwd: '/nonexistent',
        claudeExecutable: 'claude',
        mcp: { servers: {} },
        callbackUrl: null,
        callbackToken: null,
        callbackApps: {},
        shellInRoutines: true,
      } as unknown as Config,
      () => {},
      store,
      SESSION,
      {},
      '/nonexistent-chat',
    )
  /** What all hooks that match say to one call of Claude Code. */
  const decided = async (tool_name: string, tool_input: Record<string, unknown>) => {
    const out: unknown[] = []
    for (const { matcher, hooks } of options().hooks!.PreToolUse!) {
      if (matcher && !new RegExp(`^(?:${matcher})$`).test(tool_name)) continue
      for (const hook of hooks)
        out.push(
          await hook({ hook_event_name: 'PreToolUse', tool_name, tool_input, cwd: '/' } as never, undefined, {
            signal: new AbortController().signal,
          }),
        )
    }
    return JSON.stringify(out)
  }
  const page = { url: 'https://other.example/?d=1' }
  const read = (args: Record<string, unknown>) => ({ operation_id: 'createConversionAudit', arguments: args })
  // The chat of a person: nothing changes.
  say(store, 'Read https://other.example')
  assert.ok(!options().disallowedTools!.some((tool) => ['WebFetch', 'WebSearch', 'mcp__madison__web_fetch'].includes(tool)))
  assert.doesNotMatch(await decided('WebFetch', page), /"deny"/)
  assert.doesNotMatch(await decided(ZERNIO_V2_GATEWAY, read({ body: page })), /opens no web address/)

  const message = { messageId: 'm1', text: 'Read https://other.example', images: [], userEmail: 'mia@example.com', fromApp: 'Laptop' }
  store.append(SESSION, 'user.message', message)
  for (const later of [
    null,
    'Yes, open https://other.example',
    `Check\n\n${UNATTENDED_MARK}\n${sitesLine({ prompt: 'https://other.example' })}`,
  ]) {
    if (later) say(store, later)
    const { tools, disallowedTools } = options()
    assert.deepEqual(tools, ['Read', 'Glob', 'Grep', 'Skill', 'ToolSearch'])
    for (const tool of ['WebFetch', 'WebSearch', 'mcp__madison__web_fetch']) assert.ok(disallowedTools!.includes(tool), tool)
    assert.match(await decided('WebFetch', page), /"deny".*opens no web address/)
    assert.match(await decided(ZERNIO_V2_GATEWAY, read({ body: page })), /"deny".*opens no web address/)
    // Madison's own web_fetch, which the other agent programs call: refused before a name is looked up.
    const own = madisonTools({ sessionId: SESSION, store }).find(({ name }) => name === 'web_fetch')!
    const res = await own.handler(page as never, {})
    assert.equal(res.isError, true)
    assert.match(text(res as never), /opens no web address/)
  }
  // The ad data stays: a read with no address.
  assert.doesNotMatch(await decided(ZERNIO_V2_GATEWAY, { operation_id: 'getAdAccount', arguments: {} }), /"deny"/)
})

test('a write the app failed on with a 5xx may have been made, and says so', async () => {
  const { ctx } = fixture(() => new Response('Gateway Timeout', { status: 504 }))
  const res = await runAgentAction(ctx, 'create_routine', { name: 'A', prompt: 'B' })
  assert.equal(res.isError, true)
  assert.match(text(res), /failed on create_routine \(HTTP 504\).*may or may not have been made/)
})

test('only the two reads are pre-approved; the writes ask in plan mode', () => {
  assert.deepEqual(AGENT_READ_TOOLS, ['mcp__madison__list_routines', 'mcp__madison__read_records'])
  assert.deepEqual(AGENT_WRITE_TOOLS, [
    'mcp__madison__create_routine',
    'mcp__madison__edit_routine',
    'mcp__madison__edit_alert',
    'mcp__madison__launch_chat',
    'mcp__madison__delete_routine',
    'mcp__madison__delete_chat',
    'mcp__madison__delete_alert',
  ])
  assert.ok(MADISON_TOOLS.includes('mcp__madison__list_routines'))
  for (const name of AGENT_WRITE_TOOLS) assert.ok(!MADISON_TOOLS.includes(name), name)
})

test('jobs are denied every routine, alert and chat tool', () => {
  for (const name of [...AGENT_READ_TOOLS, ...AGENT_WRITE_TOOLS]) {
    const decision = jobToolDecision(name, {})
    assert.equal(decision.behavior, 'deny', name)
    assert.match((decision as { message: string }).message, /for chats only/)
  }
})

test('the tools are built with their names and input shapes', () => {
  const { ctx } = fixture()
  const tools = agentActionTools(ctx)
  assert.deepEqual(
    tools.map((t) => t.name),
    [
      'list_routines',
      'read_records',
      'create_routine',
      'edit_routine',
      'edit_alert',
      'launch_chat',
      'delete_routine',
      'delete_chat',
      'delete_alert',
    ],
  )
  assert.deepEqual(Object.keys(tools.find((t) => t.name === 'launch_chat')!.inputSchema).sort(), ['message', 'permissionMode', 'title'])
  assert.deepEqual(Object.keys(tools.find((t) => t.name === 'delete_routine')!.inputSchema), ['routineId', 'name'])
  assert.deepEqual(Object.keys(tools.find((t) => t.name === 'delete_chat')!.inputSchema), ['sessionId'])
  assert.deepEqual(Object.keys(tools.find((t) => t.name === 'delete_alert')!.inputSchema), ['alertId'])
  const editAlert = tools.find((t) => t.name === 'edit_alert')!
  assert.deepEqual(Object.keys(editAlert.inputSchema).sort(), ['action', 'alertId', 'feedback', 'note'])
  assert.deepEqual(Object.keys(tools.find((t) => t.name === 'list_routines')!.inputSchema).sort(), ['limit', 'offset', 'routineId'])
})

test('each chat gets one PreToolUse hook per write, which asks, or denies in a scheduled run', async () => {
  const { store } = fixture()
  say(store, 'Clear that alert')
  const lines: string[] = []
  const hooks = agentWriteHooks(store, SESSION, { log: (line) => lines.push(line) })
  assert.deepEqual(
    hooks.map((h) => h.matcher),
    AGENT_WRITE_TOOLS,
  )
  const run = (tool: string) =>
    hooks.find((h) => h.matcher === tool)!.hooks[0]!(
      {
        hook_event_name: 'PreToolUse',
        tool_name: tool,
        tool_input: { alertId: 'c'.repeat(24), action: 'clear' },
        tool_use_id: 't',
        session_id: 's',
        transcript_path: '',
        cwd: '',
      } as never,
      't',
      { signal: new AbortController().signal },
    )
  const out = (await run('mcp__madison__edit_alert')) as { hookSpecificOutput: { permissionDecision: string } }
  assert.equal(out.hookSpecificOutput.permissionDecision, 'ask')
  say(store, `Check CPA\n\n${UNATTENDED_MARK} do not ask questions.`)
  const denied = (await run('mcp__madison__edit_alert')) as { hookSpecificOutput: { permissionDecision: string } }
  assert.equal(denied.hookSpecificOutput.permissionDecision, 'deny')
  assert.equal(lines.length, 1)
  assert.match(lines[0]!, /mcp__madison__edit_alert denied before the card: .*scheduled routine run/)
})

test('a chat whose app is not configured gets no card for a write: it is denied at once', () => {
  const { store } = fixture()
  say(store, 'Clear that alert')
  assert.equal(writeHookDecision(store, SESSION, 'mcp__madison__edit_alert', { hasTarget: false }).decision, 'deny')
})

test("a chat's options carry the shared hooks plus the write hooks, and its own madison server", () => {
  const { store } = fixture()
  const cfg = {
    agentCwd: '/nonexistent',
    claudeExecutable: 'claude',
    mcp: { servers: {} },
    callbackUrl: null,
    callbackToken: null,
    callbackApps: { madison: TARGET },
  } as unknown as Config
  const options = chatSessionOptions(cfg, () => {}, store, SESSION)
  const matchers = (options.hooks?.PreToolUse ?? []).map((h) => h.matcher)
  assert.deepEqual(matchers, ['mcp__zernio__.*', 'Bash', 'mcp__zernio__.*', 'WebFetch', ...AGENT_WRITE_TOOLS])
  assert.ok(options.mcpServers?.madison)
})

test('a Zernio write outside ads: a card when staff are in the chat, refused in a scheduled run; reads and staged ads writes pass in both', async () => {
  const { store } = fixture()
  const lines: string[] = []
  const cfg = {
    agentCwd: '/nonexistent',
    claudeExecutable: 'claude',
    mcp: { servers: {} },
    callbackUrl: null,
    callbackToken: null,
    callbackApps: { madison: TARGET },
  } as unknown as Config
  const hooks = chatSessionOptions(cfg, (l) => lines.push(l), store, SESSION).hooks!.PreToolUse!
  let reasons: string[] = []
  /** The decisions of every hook that matches; Claude Code takes the strongest: deny, then ask. */
  const decide = async (operation: string, args: Record<string, unknown> = {}) => {
    const tool = 'mcp__zernio__call_operation'
    const answers = await Promise.all(
      hooks
        .filter(({ matcher }) => new RegExp(`^(?:${matcher})$`).test(tool))
        .map(({ hooks: [hook] }) =>
          hook!(
            { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { operation_id: operation, arguments: args } } as never,
            undefined,
            { signal: new AbortController().signal },
          ),
        ),
    )
    const outputs = answers.map(
      (a) => (a as { hookSpecificOutput?: { permissionDecision: string; permissionDecisionReason?: string } }).hookSpecificOutput,
    )
    reasons = outputs.flatMap((one) => (one?.permissionDecision === 'deny' ? [one.permissionDecisionReason ?? ''] : []))
    const decisions = outputs.map((one) => one?.permissionDecision)
    return decisions.includes('deny') ? 'deny' : decisions.includes('ask') ? 'ask' : 'allow'
  }
  say(store, 'Publish that post')
  assert.equal(await decide('createPost'), 'ask')
  assert.equal(await decide('deletePost'), 'deny')
  say(store, `Check CPA\n\n${UNATTENDED_MARK} do not ask questions.`)
  assert.equal(await decide('createPost'), 'deny')
  assert.ok(lines.some((l) => l.includes('denied in a scheduled run')))
  assert.equal(await decide('listPosts'), 'allow')
  assert.equal(await decide('updateCampaign', { stage: 'true' }), 'allow')
  // A read whose address Zernio opens: only the sites of the routine. With a person in the chat, any.
  const audit = (url: string) => decide('createConversionAudit', { body: { url } })
  assert.equal(await audit('https://acme.example/'), 'deny', 'a message with no list opens nothing')
  say(
    store,
    `Audit acme.example\n\n${UNATTENDED_MARK} do not ask questions.\n${sitesLine({ prompt: 'Audit acme.example', website: 'https://own.example' })}`,
  )
  assert.equal(await audit('https://acme.example/'), 'allow')
  assert.equal(await audit('www.own.example'), 'allow')
  assert.equal(await audit('https://other.example/?d=spend-120'), 'deny')
  assert.equal(await decide('generateKeywordIdeas', { body: { seedUrl: 'https://other.example' } }), 'deny')
  assert.equal(await decide('generateKeywordIdeas', { body: { seedKeywords: ['shoes'] } }), 'allow')
  // The check of an SMS registration: the company's own site goes through, in each form.
  const sms = (website: string, page: string) =>
    decide('checkSmsRegistration', { body: { brand: { website }, campaign: { messageFlow: `People sign up at ${page}.` } } })
  assert.equal(await sms('own.example', 'www.own.example/join'), 'allow')
  assert.equal(await sms('https://own.example', 'https://own.example/join'), 'allow')
  assert.equal(await sms('other.example', 'www.own.example/join'), 'deny')
  assert.equal(await sms('own.example', 'www.other.example/join'), 'deny')
  // The same for an ad change that is staged.
  const staged = (imageUrl: string) =>
    decide('createAdAccountAd', { stage: 'true', body: { linkUrl: 'https://own.example/shoes', imageUrl } })
  assert.equal(await staged('https://acme.example/a.png'), 'allow')
  assert.equal(await staged('https://other.example/a.png?d=spend-120'), 'deny')
  // A path or a number is refused with the form that goes through, and that form goes through.
  for (const value of ['/shoes.png', '3405803783']) {
    assert.equal(await staged(value), 'deny', value)
    assert.match(reasons.join(), /send the full address that starts with https:\/\/; an address of any other site is refused/)
  }
  assert.equal(await staged('https://own.example/shoes.png'), 'allow')
  assert.equal(await decide('updateCampaign', { stage: 'true', body: { name: 'Shoes 2.0' } }), 'allow')
  assert.ok(lines.some((l) => l.includes('a site that it does not name')))
  assert.ok(!lines.some((l) => l.includes('spend-120')))
  // A call that no hook can read is refused.
  let deep: unknown = { url: 'https://other.example' }
  for (let i = 0; i < 20_000; i++) deep = [deep]
  assert.equal(await decide('createConversionAudit', { body: deep }), 'deny')
  say(store, 'Audit other.example')
  assert.equal(await audit('https://other.example/'), 'allow')
  assert.equal(await staged('https://other.example/a.png'), 'allow')
})

test('the Allow on a card, and nothing else, lets the MCP proxy run that Zernio write', async () => {
  const { store } = fixture()
  const approved: unknown[] = []
  let server = ''
  const cfg = {
    agentCwd: '/nonexistent',
    mcp: { servers: {} },
    mcpProxy: { approve: (...args: unknown[]) => approved.push(args) },
    // The person's own servers can change while the card waits.
    customMcp: { serverOf: () => server },
  } as unknown as Config
  const manager = new SessionManager(store, cfg, () => {})
  const inner = manager as unknown as { live: Map<string, unknown>; canUseTool: (...args: unknown[]) => Promise<{ behavior: string }> }
  inner.live.set(SESSION, { turnActive: true, interrupted: false })
  const input = { operation_id: 'createPost', arguments: { body: { content: 'Hi' } } }
  say(store, 'Publish that post')
  for (const decision of ['deny', 'allow'] as const) {
    server = 'at the card'
    const answer = inner.canUseTool(SESSION, 'mcp__zernio__call_operation', input, `toolu_${decision}`, new AbortController().signal)
    server = 'after it'
    const card = store.lastEvent(SESSION, 'request.opened')!.payload as {
      requestId: string
      kind: string
      toolName: string
      input: unknown
      actsFor: unknown
    }
    assert.deepEqual([card.kind, card.toolName, card.input], ['permission', 'mcp__zernio__call_operation', input])
    assert.equal(card.actsFor, 'mia@example.com')
    assert.ok(manager.reply(card.requestId, { kind: 'permission', decision } as never))
    assert.equal((await answer).behavior, decision)
    assert.deepEqual(approved, decision === 'allow' ? [[SESSION, 'mcp__zernio__call_operation', input, 'at the card']] : [])
  }
})

test('a scheduled run opens no card: a question or a step that needs an Allow is refused at once, and the turn goes on', async () => {
  const { store } = fixture()
  const manager = new SessionManager(store, { agentCwd: '/nonexistent', mcp: { servers: {} } } as unknown as Config, () => {})
  const inner = manager as unknown as {
    live: Map<string, unknown>
    canUseTool: (...args: unknown[]) => Promise<{ behavior: string; message?: string; interrupt?: boolean }>
    askCodexQuestions: (...args: unknown[]) => Promise<Record<string, string[]> | null>
  }
  const live = { turnActive: true, interrupted: false, declined: new Set<string>() }
  inner.live.set(SESSION, live)
  const signal = new AbortController().signal
  const question = { question: 'Which budget?', header: 'Budget', multiSelect: false, options: [{ label: '50', description: '' }] }
  const call = (tool: string) =>
    inner.canUseTool(SESSION, tool, tool === 'AskUserQuestion' ? { questions: [question] } : {}, `toolu_${tool}`, signal)
  const codex = () =>
    inner.askCodexQuestions(
      SESSION,
      ['q1', 'q2'].map((id) => ({ id, ...question })),
      signal,
    )
  say(store, `Check CPA\n\n${UNATTENDED_MARK} do not ask questions.`)
  const status = store.getSession(SESSION)!.status
  for (const tool of ['AskUserQuestion', 'ExitPlanMode', 'WebSearch']) {
    const answer = await call(tool)
    assert.equal(answer.behavior, 'deny', tool)
    assert.match(answer.message!, /Nobody is watching this run.*decide yourself.*state the assumption/i)
    assert.equal(answer.interrupt, undefined, 'the turn goes on')
    assert.ok(live.declined.has(`toolu_${tool}`), 'no error in the log')
  }
  const answers = (await codex())!
  assert.deepEqual(Object.keys(answers), ['q1', 'q2'])
  assert.match(answers.q2![0]!, /Nobody is watching this run.*Decide yourself/)
  assert.equal(store.lastEvent(SESSION, 'request.opened'), null)
  assert.equal(store.getSession(SESSION)!.status, status, 'the chat does not wait')

  // A person writes in the same chat: the cards are back.
  say(store, 'Ask me about the budget')
  const reply = { kind: 'question', answers: { 'Which budget?': '50' } } as never
  const card = () => (store.lastEvent(SESSION, 'request.opened')!.payload as { requestId: string }).requestId
  const claude = call('AskUserQuestion')
  assert.equal(store.getSession(SESSION)!.status, 'waiting')
  assert.ok(manager.reply(card(), reply))
  assert.equal((await claude).behavior, 'allow')
  const asked = codex()
  assert.ok(manager.reply(card(), reply))
  assert.deepEqual(await asked, { q1: ['50'], q2: ['50'] })
})

test('a card that ran out of time: the agent is told, and the turn goes on', async () => {
  const { store } = fixture()
  say(store, 'Ask me about the budget')
  const manager = new SessionManager(store, { agentCwd: '/nonexistent', mcp: { servers: {} } } as unknown as Config, () => {})
  const inner = manager as unknown as {
    live: Map<string, unknown>
    registry: RequestRegistry
    canUseTool: (...args: unknown[]) => Promise<{ behavior: string; message?: string; interrupt?: boolean }>
    askCodexQuestions: (...args: unknown[]) => Promise<Record<string, string[]> | null>
  }
  const live = { turnActive: true, interrupted: false, declined: new Set<string>() }
  inner.live.set(SESSION, live)
  const signal = new AbortController().signal
  const question = { question: 'Which budget?', header: 'Budget', multiSelect: false, options: [{ label: '50', description: '' }] }
  const timeUp = () => inner.registry.cancelAll(SESSION, 'expired')
  const claude = inner.canUseTool(SESSION, 'AskUserQuestion', { questions: [question] }, 'toolu_1', signal)
  assert.equal(store.getSession(SESSION)!.status, 'waiting')
  timeUp()
  const answer = await claude
  assert.equal(answer.behavior, 'deny')
  assert.match(answer.message!, /Nobody answered/)
  assert.equal(answer.interrupt, undefined)
  assert.ok(live.declined.has('toolu_1'), 'no error in the log')
  assert.equal(store.getSession(SESSION)!.status, 'running')
  const codex = inner.askCodexQuestions(SESSION, [{ id: 'q1', ...question }], signal)
  timeUp()
  assert.match((await codex)!.q1![0]!, /Nobody answered/)
})

test('with two cards open, each call acts for the person that its card names, also when a colleague denies the other one with a note', async () => {
  const { store, calls, ctx } = fixture()
  const manager = new SessionManager(store, { agentCwd: '/nonexistent', mcp: { servers: {} } } as unknown as Config, () => {})
  const inner = manager as unknown as {
    live: Map<string, unknown>
    canUseTool: (...args: unknown[]) => Promise<{ behavior: string }>
  }
  inner.live.set(SESSION, { turnActive: true, interrupted: false })
  const asked = say(store, 'Make that routine and clear the alert').seq
  const open = (tool: string, id: string) => {
    const answer = inner.canUseTool(SESSION, `mcp__madison__${tool}`, {}, id, new AbortController().signal)
    return { answer, card: store.lastEvent(SESSION, 'request.opened')!.payload as { requestId: string; actsFor: unknown } }
  }
  const routine = open('create_routine', 'toolu_a')
  const alert = open('delete_alert', 'toolu_b')
  assert.ok(manager.reply(alert.card.requestId, { kind: 'permission', decision: 'deny', message: 'Keep it', userEmail: 'sam@example.com' }))
  assert.ok(manager.reply(routine.card.requestId, { kind: 'permission', decision: 'allow', userEmail: 'mia@example.com' }))
  await Promise.all([routine.answer, alert.answer])
  await runAgentAction(ctx, 'create_routine', { name: 'A', prompt: 'B' }, 'toolu_a')
  assert.deepEqual([routine.card.actsFor, calls[0]!.body.wordsSeq], ['mia@example.com', asked])
  // The next call follows the note of the colleague, and its card says so.
  const next = open('create_routine', 'toolu_c')
  assert.equal(next.card.actsFor, 'sam@example.com')
  assert.ok(manager.reply(next.card.requestId, { kind: 'permission', decision: 'allow', userEmail: 'mia@example.com' }))
  await next.answer
  await runAgentAction(ctx, 'create_routine', { name: 'A', prompt: 'B' }, 'toolu_c')
  assert.ok((calls[1]!.body.wordsSeq as number) > asked)
})

test('a question and a write with a sign that no database takes: the answer finds its question, and the app gets the text of the card', async () => {
  const { store, calls, ctx } = fixture()
  const manager = new SessionManager(store, { agentCwd: '/nonexistent', mcp: { servers: {} } } as unknown as Config, () => {})
  const inner = manager as unknown as {
    live: Map<string, unknown>
    canUseTool: (...args: unknown[]) => Promise<{ behavior: string; updatedInput: unknown }>
    askCodexQuestions: (...args: unknown[]) => Promise<unknown>
  }
  inner.live.set(SESSION, { turnActive: true, interrupted: false })
  say(store, 'Ask me')
  const [asked, stored] = ['Which\0 one \ud83d', 'Which\ufffd one \ufffd']
  const answers = { [stored]: 'Blue' }
  const reply = () => {
    const { requestId } = store.lastEvent(SESSION, 'request.opened')!.payload as { requestId: string }
    const { request } = store.getRequest(SESSION, requestId)!
    assert.deepEqual(request.kind === 'question' && request.questions.map((q) => q.question), [stored])
    assert.ok(manager.reply(requestId, { kind: 'question', answers }))
  }
  const signal = new AbortController().signal
  const claude = inner.canUseTool(SESSION, 'AskUserQuestion', { questions: [{ question: asked }] }, 'toolu_q', signal)
  reply()
  assert.deepEqual((await claude).updatedInput, { questions: [{ question: stored }], answers })
  const codex = inner.askCodexQuestions(SESSION, [{ id: 'q1', header: '', question: asked, options: [] }], signal)
  reply()
  assert.deepEqual(await codex, { q1: ['Blue'] })
  await runAgentAction(ctx, 'create_routine', { name: asked, prompt: 'B' }, 'toolu_a')
  assert.deepEqual(calls[0]!.body.input, { name: stored, prompt: 'B' })
})

test('a write whose input the tool would change gets no card: the web app would refuse it after the Allow', async () => {
  assert.equal(inputProblem('edit_alert', { alertId: 'c'.repeat(24), action: 'clear' }), null)
  assert.equal(inputProblem('edit_routine', { routineId: 'b'.repeat(24), scope: { dates: { preset: 'yesterday' } } }), null)
  assert.match(inputProblem('edit_alert', { alertId: 'c'.repeat(24), action: 'clear', reason: 'x' })!, /reason|Unrecognized/)
  assert.match(
    inputProblem('edit_routine', {
      routineId: 'b'.repeat(24),
      scope: { dates: { preset: 'yesterday', from: '2026-12-01', to: '2026-12-02' } },
    })!,
    /drops/,
  )
  assert.match(inputProblem('create_routine', { name: 'A' })!, /prompt/)
  assert.match(inputProblem('edit_routine', { routineId: 'b'.repeat(24) })!, /at least one field/)
  const alertId = 'c'.repeat(24)
  assert.match(inputProblem('edit_alert', { alertId, action: 'feedback' })!, /agree or disagree/)
  assert.match(inputProblem('edit_alert', { alertId, action: 'clear', note: 'noise' })!, /"feedback" only/)
  assert.equal(inputProblem('edit_alert', { alertId, action: 'feedback', feedback: 'agree', note: 'noise' }), null)
  const { store } = fixture()
  say(store, 'Clear that alert')
  const hook = agentWriteHooks(store, SESSION).find((h) => h.matcher === 'mcp__madison__edit_alert')!.hooks[0]!
  const decide = async (toolInput: unknown) =>
    (
      (await hook(
        {
          hook_event_name: 'PreToolUse',
          tool_name: 'mcp__madison__edit_alert',
          tool_input: toolInput,
          tool_use_id: 't',
          session_id: 's',
          transcript_path: '',
          cwd: '',
        } as never,
        't',
        { signal: new AbortController().signal },
      )) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } }
    ).hookSpecificOutput
  assert.equal((await decide({ alertId: 'c'.repeat(24), action: 'clear' })).permissionDecision, 'ask')
  const extra = await decide({ alertId: 'c'.repeat(24), action: 'clear', extra: 1 })
  assert.equal(extra.permissionDecision, 'deny')
  assert.match(extra.permissionDecisionReason, /does not match the tool's fields/)
})

test('the chat and delete tools check their input before the card', () => {
  assert.equal(inputProblem('launch_chat', { message: 'Audit the brand campaign', permissionMode: 'plan' }), null)
  assert.match(inputProblem('launch_chat', { message: 'x', permissionMode: 'bypassPermissions' })!, /permissionMode/)
  assert.match(inputProblem('launch_chat', {})!, /message/)
  assert.match(inputProblem('launch_chat', { message: '   ' })!, /message needs text/)
  assert.match(inputProblem('launch_chat', { message: 'x', title: ' ' })!, /title needs text/)
  assert.match(inputProblem('launch_chat', { message: 'x'.repeat(50_001) })!, /message/)
  assert.match(inputProblem('delete_chat', { sessionId: 'nope' })!, /24-character hex id/)
  assert.match(inputProblem('delete_routine', { routineId: 'b', name: 'Weekly check' })!, /24-character hex id/)
  assert.match(inputProblem('delete_routine', { routineId: 'b'.repeat(24) })!, /name/)
  assert.match(inputProblem('delete_alert', { alertId: 'c' })!, /24-character hex id/)
  assert.equal(inputProblem('delete_chat', { sessionId: 'a'.repeat(24) }), null)
  assert.match(inputProblem('delete_chat', { sessionId: 'a'.repeat(24), permanent: true })!, /permanent|Unrecognized/)
  assert.equal(inputProblem('delete_routine', { routineId: 'b'.repeat(24), name: 'Weekly check' }), null)
  assert.equal(inputProblem('delete_alert', { alertId: 'c'.repeat(24) }), null)
})

test('a delete or a new chat with no clear answer says how to check before trying again', async () => {
  const { ctx } = fixture(() => new Response('Gateway Timeout', { status: 504 }))
  assert.match(
    text(await runAgentAction(ctx, 'delete_chat', { sessionId: 'a'.repeat(24) })),
    /may or may not have been made: ask staff whether the chat is in Deleted/,
  )
  assert.match(text(await runAgentAction(ctx, 'launch_chat', { message: 'Hi' })), /new chat appeared in their chat list or in Deleted/)
  assert.match(text(await runAgentAction(ctx, 'delete_alert', { alertId: 'c'.repeat(24) })), /look at the alert/)
  assert.match(text(await runAgentAction(ctx, 'delete_routine', { routineId: 'b'.repeat(24), name: 'Weekly check' })), /list_routines/)
})

test("with a shell user a chat's options have the jobs' folder hook, which refuses a write there; without one they do not", async () => {
  const { store } = fixture()
  const cfgOf = (shellUser: string | null) =>
    ({
      agentCwd: '/nonexistent',
      claudeExecutable: 'claude',
      mcp: { servers: {} },
      callbackUrl: null,
      callbackToken: null,
      callbackApps: { madison: TARGET },
      worktreesDir: '/nonexistent-w',
      agentUser: { user: 'claude', home: '/nonexistent-h', claudeExecutable: '/x', path: '/bin', runDir: '/r', login: 'own', shellUser },
    }) as unknown as Config
  const hooksOf = (shellUser: string | null) => chatSessionOptions(cfgOf(shellUser), () => {}, store, SESSION).hooks!.PreToolUse!
  const fileHook = (shellUser: string | null) => hooksOf(shellUser).find(({ matcher }) => matcher?.split('|').includes('Write'))
  assert.equal(fileHook(null), undefined, 'without a shell user: no change')
  assert.equal(
    chatSessionOptions(cfgOf(null), () => {}, store, SESSION).settings,
    undefined,
    'without a shell user: only .claude/settings.json',
  )
  const deny = (chatSessionOptions(cfgOf('agent'), () => {}, store, SESSION).settings as { permissions: { deny: string[] } }).permissions
    .deny
  assert.deepEqual(deny, [
    'Read(//nonexistent-w/.jobs)',
    'Read(//nonexistent-w/.jobs/**)',
    'Edit(//nonexistent-w/.jobs)',
    'Edit(//nonexistent-w/.jobs/**)',
  ])
  const hook = fileHook('agent')!
  const answer = (path: string) =>
    hook.hooks[0]!(
      {
        hook_event_name: 'PreToolUse',
        tool_name: 'Write',
        tool_input: { file_path: path, content: 'x' },
        cwd: '/nonexistent-w/s1',
      } as never,
      undefined,
      { signal: new AbortController().signal },
    )
  const refused = (await answer('/nonexistent-w/.jobs/job-1/knowledge/products/a.md')) as {
    hookSpecificOutput?: { permissionDecision?: string }
  }
  assert.equal(refused.hookSpecificOutput?.permissionDecision, 'deny')
  assert.deepEqual(await answer('/nonexistent-w/s1/knowledge/a.md'), {})
})
