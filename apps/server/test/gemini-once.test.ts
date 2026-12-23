// One-turn answers on Gemini: chat titles and rule drafts on a Gemini install run as one turn in a session
// with no tools, closed after it; a rule draft's answer is read as JSON and checked as Claude's and Codex's are.

import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mock, test } from 'node:test'
import { JOB_RUNTIME, JobRunner } from '../src/jobs.ts'
import { McpProxy } from '../src/mcp-proxy.ts'
import { Store } from '../src/store.ts'
import { NO_GEMINI_LINE, ruleDraftWriter } from '../src/rule-draft.ts'
import { type AcpMcpServer, GeminiHost, geminiOnce, geminiProcess, GeminiOnceError } from '../src/runtime/gemini.ts'
import { jsonAnswer } from '../src/runtime/job-answer.ts'
import { titleWriter } from '../src/titles.ts'
import { FakeAcpAgent, type FakeStep, text, toolCall, toolDone } from './gemini-fake-acp.ts'

function host(agent: FakeAcpAgent, apiKey: string | null = 'fake-gemini-key', root = mkdtempSync(join(tmpdir(), 'madison-gemini-once-'))) {
  return new GeminiHost({
    command: 'gemini',
    root,
    model: 'gemini-fake',
    servers: ['madison', 'zernio'],
    instructions: 'You are Madison.',
    apiKey: () => apiKey,
    log: () => {},
    spawn: agent.spawn,
  })
}
const answers = (agent: FakeAcpAgent, ...texts: string[]) => {
  agent.prompts = texts.map((t) => [text(t), { end: { stopReason: 'end_turn' } }])
}
const cfg = { agentCwd: mkdtempSync(join(tmpdir(), 'madison-gemini-once-cwd-')), jobModel: null } as any
const rule = () => ({
  why: 'Your campaigns spend about 40 EUR a day.',
  customerId: 'act_999',
  name: 'Spend twice the usual',
  level: 'campaign',
  every: '1h',
  conditions: [{ metric: 'spend', window: 'today', op: '>', value: 2, compareTo: 'usual' }],
})
const request = () => ({
  text: 'tell me when a campaign spends twice its usual in a day',
  userEmail: 'person@example.test',
  customerId: 'act_1',
  context: { platform: 'meta', currency: 'EUR' },
})

/** The CLI's file of fake session `sess-<n>`, as the CLI writes it under GEMINI_CLI_HOME. */
function sessionFile(root: string, n: number): string {
  const chats = join(root, '.gemini', 'tmp', 'work', 'chats')
  mkdirSync(chats, { recursive: true })
  const file = join(chats, `session-2026-12-20T10-00-sess-${n}.jsonl`)
  writeFileSync(file, JSON.stringify({ sessionId: `sess-${n}`, kind: 'main' }) + '\n')
  return file
}
const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms))

test('geminiOnce: one turn in a new session with no MCP servers, the task first in the message, the session and its file gone after it', async () => {
  const agent = new FakeAcpAgent()
  answers(agent, 'An answer')
  const root = mkdtempSync(join(tmpdir(), 'madison-gemini-once-'))
  const file = sessionFile(root, 1)
  const other = sessionFile(root, 2)
  const h = host(agent, 'fake-gemini-key', root)
  assert.equal(await geminiOnce(h, { instructions: 'Write a title.', text: 'hello' }), 'An answer')
  const created = agent.received.find((m) => m.method === 'session/new')!
  assert.deepEqual(created.params.mcpServers, [])
  const prompt = agent.received.find((m) => m.method === 'session/prompt')!
  assert.equal(prompt.params.prompt.at(-1).text, 'Write a title.\n\nhello')
  await settle()
  assert.equal(agent.received.filter((m) => m.method === 'session/close').length, 1)
  assert.equal(existsSync(file), false, 'the session file holds the text: it goes')
  assert.equal(existsSync(other), true, "another session's file stays")
  h.close()
})

test('geminiOnce: a file the CLI makes again after the close goes too; a chat keeps its file; a same-prefix file of another session stays', async () => {
  const agent = new FakeAcpAgent()
  answers(agent, 'An answer')
  const root = mkdtempSync(join(tmpdir(), 'madison-gemini-once-'))
  const file = sessionFile(root, 1)
  // Same name ending, another session in its first line.
  const otherFolder = join(root, '.gemini', 'tmp', 'other', 'chats')
  mkdirSync(otherFolder, { recursive: true })
  const lookalike = join(otherFolder, 'session-2026-12-20T10-00-sess-1.jsonl')
  writeFileSync(lookalike, JSON.stringify({ sessionId: 'sess-1-not-this-one' }) + '\n')
  const h = new GeminiHost({ ...host(agent, 'fake-gemini-key', root).opts, sweepMs: 30 })
  await geminiOnce(h, { instructions: 'x', text: 'y' })
  await settle()
  assert.equal(existsSync(file), false)
  // An aborted turn appends after the close: the CLI makes the file again, with no first line.
  writeFileSync(file, '{"type":"gemini","content":"late"}\n')
  await settle(60)
  assert.equal(existsSync(file), false, 'removed again')
  assert.equal(existsSync(lookalike), true)
  // Made again after the last timer (30 x sweepMs): the paths are kept while the CLI lives.
  await settle(30 * 30)
  writeFileSync(file, '{"type":"gemini","content":"later"}\n')
  // Madison ends the CLI; the process takes a while to end, and writes the file once more meanwhile.
  agent.exitAfterKillMs = 40
  h.close()
  await settle(5)
  writeFileSync(file, '{"type":"gemini","content":"while ending"}\n')
  await settle(80)
  assert.equal(existsSync(file), false, 'removed once the process has really ended')
  assert.equal(existsSync(lookalike), true)

  // A chat's session is not ephemeral: its file stays, to be resumed.
  const chatAgent = new FakeAcpAgent()
  answers(chatAgent, 'hi')
  const chatRoot = mkdtempSync(join(tmpdir(), 'madison-gemini-once-'))
  const chatFile = sessionFile(chatRoot, 1)
  const chatHost = host(chatAgent, 'fake-gemini-key', chatRoot)
  const proc = geminiProcess(chatHost, { mcp: { servers: [], bind: () => {}, unbind: () => {}, release: () => {} }, resumeId: null })
  proc.send({ text: 'hi', images: [] })
  for await (const batch of proc) if (batch.some((e) => e.type === 'result')) break
  proc.close()
  await settle(60)
  assert.equal(existsSync(chatFile), true)
  chatHost.close()
})

test('a chat that is deleted for good: a turn that still writes makes no file again, also after a second delete', async () => {
  const agent = new FakeAcpAgent()
  answers(agent, 'hi')
  const root = mkdtempSync(join(tmpdir(), 'madison-gemini-once-'))
  const file = sessionFile(root, 1)
  const other = sessionFile(root, 2)
  const h = new GeminiHost({ ...host(agent, 'fake-gemini-key', root).opts, sweepMs: 40 })
  const made: string[] = []
  const mcp = { servers: [], bind: () => {}, unbind: () => {}, release: () => {} }
  const proc = geminiProcess(h, { mcp, resumeId: null, onConversation: (id) => made.push(id) })
  proc.send({ text: 'hi', images: [] })
  for await (const batch of proc) if (batch.some((e) => e.type === 'result')) break
  proc.close()
  assert.deepEqual(made, ['gemini:sess-1'])
  const late = () => writeFileSync(file, '{"type":"gemini","content":"late"}\n')
  await h.forgetChat('sess-1')
  assert.equal(existsSync(file), false)
  late()
  await h.forgetChat('sess-1')
  assert.equal(existsSync(file), false, 'the second delete knows the path of the first')
  late()
  await settle(80)
  assert.equal(existsSync(file), false)
  assert.equal(existsSync(other), true)
  // Restored after a delete that failed: the chat goes on, and nothing removes its file any more.
  sessionFile(root, 1)
  const again = geminiProcess(h, { mcp, resumeId: 'gemini:sess-1' })
  await settle(280)
  assert.equal(existsSync(file), true)
  again.close()
  h.close()
  await settle()
  assert.equal(existsSync(file), true)

  // Closed while the CLI makes the session: its id is said all the same.
  const quick = geminiProcess(host(new FakeAcpAgent(), 'fake-gemini-key', root), {
    mcp,
    resumeId: null,
    onConversation: (id) => made.push(id),
  })
  quick.close()
  await settle(60)
  assert.deepEqual(made, ['gemini:sess-1', 'gemini:sess-1'])
})

test('geminiOnce: a stop before the start releases the given servers', async () => {
  let released = 0
  const abort = new AbortController()
  abort.abort()
  const mcp = { servers: [], bind: () => {}, unbind: () => {}, release: () => void released++ }
  await assert.rejects(geminiOnce(host(new FakeAcpAgent()), { instructions: 'x', text: 'y', signal: abort.signal, mcp }), /stopped/)
  assert.equal(released, 1)
})

test('geminiOnce: a refused key is a login error; a stop ends the session and rejects', async () => {
  const agent = new FakeAcpAgent()
  agent.newSessionError = { code: -32000, message: 'Gemini API key is missing or not configured.' }
  const err = await geminiOnce(host(agent, null), { instructions: 'x', text: 'y' }).catch((e) => e)
  assert.ok(err instanceof GeminiOnceError && err.login)

  const slow = new FakeAcpAgent()
  slow.prompts = [[{ waitForCancel: true }]]
  const root = mkdtempSync(join(tmpdir(), 'madison-gemini-once-'))
  const file = sessionFile(root, 1)
  const slowHost = host(slow, 'fake-gemini-key', root)
  const abort = new AbortController()
  const pending = geminiOnce(slowHost, { instructions: 'x', text: 'y', signal: abort.signal })
  await settle()
  abort.abort()
  await assert.rejects(pending, /^Error: stopped$/)
  await settle()
  assert.equal(slow.received.filter((m) => m.method === 'session/close').length, 1)
  assert.equal(existsSync(file), false)
  slowHost.close()
  const already = new AbortController()
  already.abort()
  await assert.rejects(geminiOnce(host(new FakeAcpAgent()), { instructions: 'x', text: 'y', signal: already.signal }), /stopped/)
})

test('jsonAnswer: the object of an answer, also in a fence or with words around it; null when there is none', () => {
  assert.deepEqual(jsonAnswer('{"a":1}'), { a: 1 })
  assert.deepEqual(jsonAnswer('```json\n{"a":{"b":[1]}}\n```'), { a: { b: [1] } })
  assert.deepEqual(jsonAnswer('Here it is: {"a":1} done'), { a: 1 })
  assert.equal(jsonAnswer('no json here'), null)
  assert.equal(jsonAnswer('{not json}'), null)
  // Two objects: no guess at which one is meant.
  assert.equal(jsonAnswer('{"a":1} or {"b":2}'), null)
})

test('a key removed from the settings is a login error, not a failure to try again', async () => {
  let key: string | null = 'fake-gemini-key'
  const agent = new FakeAcpAgent()
  answers(agent, 'first', 'second')
  const h = new GeminiHost({
    command: 'gemini',
    root: mkdtempSync(join(tmpdir(), 'madison-gemini-once-')),
    model: 'gemini-fake',
    servers: [],
    instructions: 'You are Madison.',
    apiKey: () => key,
    log: () => {},
    spawn: agent.spawn,
  })
  assert.equal(await geminiOnce(h, { instructions: 'x', text: 'y' }), 'first')
  key = null
  const err = await geminiOnce(h, { instructions: 'x', text: 'y' }).catch((e) => e)
  assert.ok(err instanceof GeminiOnceError && err.login, String(err))
  h.close()
})

test('a chat title on a Gemini install: written by the Gemini CLI with the title instructions, cleaned', async () => {
  const agent = new FakeAcpAgent()
  answers(agent, '"Budget alert for Meta"\n')
  const write = titleWriter(cfg, () => {}, undefined, null, host(agent))
  assert.equal(await write('tell me when a campaign spends too much'), 'Budget alert for Meta')
  const prompt = agent.received.find((m) => m.method === 'session/prompt')!
  // The message is marked as data, and the task comes again after it: the CLI's system prompt is the chat's.
  assert.match(prompt.params.prompt.at(-1).text, /<message>\ntell me when a campaign spends too much\n<\/message>\n\nReply with the title/)
})

test('a rule draft on a Gemini install: JSON asked for in the message, read and checked; no Claude login needed', async () => {
  const agent = new FakeAcpAgent()
  answers(
    agent,
    '```json\n' + JSON.stringify({ rule: rule(), problem: null }) + '\n```',
    'I cannot do that.',
    JSON.stringify({ rule: null, problem: 'Say which metric.' }),
  )
  const needsClaude = { needed: true, refused: () => {} }
  const write = ruleDraftWriter(cfg, () => {}, needsClaude, undefined, null, null, host(agent))
  assert.deepEqual(await write(request()), { rule: { ...rule(), customerId: 'act_1' }, problem: null })
  const prompt = agent.received.find((m) => m.method === 'session/prompt')!.params.prompt.at(-1).text as string
  assert.match(prompt, /Answer with one JSON object only/)
  assert.match(prompt, /<words>\ntell me when a campaign spends twice its usual in a day\n<\/words>$/)
  await assert.rejects(write(request()), (e: any) => e.status === 502 && e.code === 'draft_failed')
  assert.deepEqual(await write(request()), { rule: null, problem: 'Say which metric.' })
})

test('a rule draft on a Gemini install whose key is refused says what to do', async () => {
  const agent = new FakeAcpAgent()
  agent.newSessionError = { code: -32000, message: 'API key not valid. Please pass a valid API key.' }
  const write = ruleDraftWriter(cfg, () => {}, null, undefined, null, null, host(agent))
  await assert.rejects(write(request()), (e: any) => e.status === 409 && e.code === 'login_needed' && e.message === NO_GEMINI_LINE)
})

test('a rule draft on Gemini whose CLI ends mid-turn fails with 502', async () => {
  const agent = new FakeAcpAgent()
  agent.prompts = [[{ run: async () => agent.crash() }]]
  const write = ruleDraftWriter(cfg, () => {}, null, undefined, null, null, host(agent))
  await assert.rejects(write(request()), (e: any) => e.status === 502 && e.code === 'draft_failed')
})

// ---- jobs ------------------------------------------------------------------------------------------------------------

const AUDIT_INPUT = { audit: { id: 'a'.repeat(24) }, campaigns: [], items: [] }
const AUDIT_RESULT = { summary: 'Nothing worth an ad.', lostAmount: null, items: [], proposals: [], notes: [] }

/** Runs one job on Gemini to its end; the fake CLI first makes `call` through the proxy, then answers `answer`. */
async function geminiJob(
  answer: string,
  opts: {
    loginNeeded?: boolean
    calls?: { name: string; args: Record<string, unknown> }[]
    end?: 'hang' | 'crash'
    timeoutMs?: number
    /** Steps of the CLI before its answer. */
    before?: FakeStep[]
  } = {},
) {
  const sent: string[] = []
  const fetchFn = (async (url: string, init: RequestInit) => {
    sent.push(`${url} ${String(init.body)}`)
    return Response.json({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'ran' }] } })
  }) as unknown as typeof fetch
  const servers = { zernio: { type: 'http' as const, url: 'https://zernio.example/mcp', headers: { Authorization: 'Bearer REAL' } } }
  const proxy = new McpProxy(servers, 'http://127.0.0.1:8787', { fetch: fetchFn })
  proxy.setHost({ chat: () => null, folder: () => null, ask: async () => ({ allow: true }) })
  const agent = new FakeAcpAgent()
  const results: string[] = []
  const steps: FakeStep[] = []
  for (const { name, args } of opts.calls ?? []) {
    steps.push({
      run: async () => {
        const created = agent.received.filter((m) => m.method === 'session/new').at(-1)!
        const zernio = (created.params.mcpServers as AcpMcpServer[]).find((x) => x.name === 'zernio')!
        const res = await proxy.handle(
          new Request(zernio.url, {
            method: 'POST',
            headers: Object.fromEntries(zernio.headers.map((h) => [h.name, h.value])),
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
          }),
          'zernio',
        )
        results.push(JSON.parse(await res.text()).result?.content?.[0]?.text ?? '')
      },
    })
  }
  const ending: FakeStep[] =
    opts.end === 'hang'
      ? [{ waitForCancel: true }]
      : opts.end === 'crash'
        ? [{ run: async () => agent.crash() }]
        : [text(answer), { end: { stopReason: 'end_turn' } }]
  agent.prompts = [[...(opts.before ?? []), ...steps, ...ending]]
  const h = host(agent)
  const store = new Store(':memory:')
  const id = 'e'.repeat(24)
  store.insertJob({ id, kind: 'keyword-audit', params: {} })
  const folders: [string, boolean | null][] = []
  let slot: Promise<void> | undefined
  const manager = {
    withSlot: (run: () => Promise<void>) => void (slot = run()),
    codexServer: null,
    geminiHost: h,
    brainFolder: (dir: string, writable: boolean) => ({ dir, files: {}, writable }),
    setJobFolder: (jobId: string, folder: { writable: boolean } | null) => void folders.push([jobId, folder ? folder.writable : null]),
  }
  const settings = {
    callbackUrl: 'https://app.test',
    callbackToken: 'tok',
    agentCwd: mkdtempSync(join(tmpdir(), 'madison-gemini-job-')),
    mcp: { servers, own: {} },
    mcpProxy: proxy,
    jobTimeoutMs: opts.timeoutMs ?? 60_000,
    callbackApps: {},
  } as any
  const login = { needed: opts.loginNeeded === true, onWorking: () => {}, worked: () => {}, refused: () => {} }
  const claude = mock.fn(() => {
    throw new Error('no Claude on a Gemini install')
  })
  const runner = new JobRunner(
    store,
    manager as never,
    { notifyJob: async () => {} } as never,
    settings,
    () => {},
    (async () => new Response(JSON.stringify(AUDIT_INPUT), { status: 200 })) as typeof fetch,
    login as never,
    claude as never,
  )
  runner.enqueue(id)
  for (let i = 0; i < 200 && !slot; i++) await new Promise((r) => setTimeout(r, 5))
  await slot
  return { job: store.getJob(id)!, id, agent, folders, claude, sent, results, proxy }
}

test('a job on Gemini: its own key and thread bound to the job (reads only), JSON asked for, the same checks, no Claude', async () => {
  const t = await geminiJob('```json\n' + JSON.stringify(AUDIT_RESULT) + '\n```', {
    loginNeeded: true,
    calls: [
      { name: 'ad_campaigns_update_ad_campaign', args: { campaign_id: '12', stage: true } },
      { name: 'ad_campaigns_list_ad_campaigns', args: {} },
    ],
  })
  assert.equal(t.job.status, 'succeeded', JSON.stringify(t.job.error))
  assert.deepEqual(t.job.result, AUDIT_RESULT)
  assert.equal(t.job.costUsd, null)
  assert.equal(t.claude.mock.callCount(), 0)
  // The job's calls took the job's rules: a write is refused and never reaches Zernio; a read passes.
  assert.match(t.results[0]!, /read-only/)
  assert.equal(t.results[1], 'ran')
  assert.equal(t.sent.length, 1)
  assert.match(t.sent[0]!, /ad_campaigns_list_ad_campaigns/)
  const created = t.agent.received.find((m) => m.method === 'session/new')!
  assert.deepEqual((created.params.mcpServers as AcpMcpServer[]).map((x) => x.name).sort(), ['madison', 'zernio'])
  const prompt = t.agent.received.find((m) => m.method === 'session/prompt')!.params.prompt.at(-1).text as string
  assert.match(prompt, /^This is a job, not a chat/)
  assert.match(prompt, /Answer with one JSON object only/)
  assert.doesNotMatch(prompt, /WebFetch|fetch_page|write_knowledge_file|With Edit and Write/)
  assert.deepEqual(t.folders, [
    [t.id, false],
    [t.id, null],
  ])
  assert.equal(t.proxy.liveKeys, 0, 'the job session released its key')
})

test('a job on Gemini: an answer that is not JSON or off the schema fails the job', async () => {
  const bad = await geminiJob('Here is my answer.')
  assert.deepEqual([bad.job.status, bad.job.error?.code], ['failed', 'invalid_result'])
  const off = await geminiJob(JSON.stringify({ summary: 'x' }))
  assert.equal(off.job.error?.code, 'invalid_result')
  assert.match(off.job.error?.message ?? '', /^Madison's answer did not have the shape the app expects, .+ \(Error ID: [A-Z0-9]{8}\)$/)
})

test('a job on Gemini has the tool calls of its kind, as on Codex: one more fails it', async () => {
  const { maxTurns } = JOB_RUNTIME['keyword-audit']!
  const calls = (n: number, name = 'posts_list (zernio MCP Server)', id = 'c') =>
    Array.from({ length: n }, (_, i) => [toolCall(`${id}${i}`, name), toolDone(`${id}${i}`, 'ok')]).flat()
  // Madison's own reads of the brain do not count.
  const reads = calls(3, 'read_file (madison MCP Server)', 'r')
  const last = await geminiJob(JSON.stringify(AUDIT_RESULT), { before: [...reads, ...calls(maxTurns)] })
  assert.equal(last.job.status, 'succeeded', JSON.stringify(last.job.error))
  const over = await geminiJob(JSON.stringify(AUDIT_RESULT), { before: calls(maxTurns + 1) })
  assert.equal(over.job.status, 'failed')
  assert.equal(over.proxy.liveKeys, 0)
})

test('a job on Gemini that times out or whose CLI ends fails, and its key is released', async () => {
  const late = await geminiJob('', { end: 'hang', timeoutMs: 50 })
  assert.equal(late.job.status, 'failed')
  assert.match(late.job.error?.message ?? '', /^Madison ran out of time before she finished\. \(Error ID: [A-Z0-9]{8}\)$/)
  assert.equal(late.proxy.liveKeys, 0)
  const crashed = await geminiJob('', { end: 'crash' })
  assert.equal(crashed.job.status, 'failed')
  assert.match(crashed.job.error?.message ?? '', /^(Google|Madison) .+ \(Error ID: [A-Z0-9]{8}\)$/)
  assert.equal(crashed.proxy.liveKeys, 0)
})

test('titles and rule drafts read a getter of the Gemini host at each call: a runtime chosen while the service runs', async () => {
  const agent = new FakeAcpAgent()
  answers(agent, 'Budget alert', JSON.stringify({ rule: null, problem: 'Say which metric.' }))
  let current: GeminiHost | null = null
  const claudeCalls: unknown[] = []
  const claude = ((args: unknown) => {
    claudeCalls.push(args)
    return (async function* () {
      yield {
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'From Claude',
        structured_output: { rule: null, problem: 'Claude.' },
      }
    })()
  }) as never
  const title = titleWriter(
    cfg,
    () => {},
    claude,
    null,
    () => current,
  )
  const draft = ruleDraftWriter(
    cfg,
    () => {},
    null,
    claude,
    null,
    null,
    () => current,
  )
  assert.equal(await title('hello'), 'From Claude')
  current = host(agent)
  assert.equal(await title('hello'), 'Budget alert')
  assert.deepEqual(await draft(request()), { rule: null, problem: 'Say which metric.' })
  assert.equal(claudeCalls.length, 1)
  current.close()
  // The login gate reads the same getters: no runtime chosen yet and no Claude login, the draft says so.
  const gated = ruleDraftWriter(
    cfg,
    () => {},
    { needed: true, refused: () => {} },
    claude,
    () => null,
    null,
    () => null,
  )
  await assert.rejects(gated(request()), (e: any) => e.status === 409 && e.code === 'login_needed')
  assert.equal(claudeCalls.length, 1)
})

test('geminiOnce: a CLI that ends during the turn leaves no file and nothing kept for it', async () => {
  const agent = new FakeAcpAgent()
  agent.prompts = [[{ run: async () => agent.crash() }]]
  const root = mkdtempSync(join(tmpdir(), 'madison-gemini-once-'))
  const file = sessionFile(root, 1)
  const h = host(agent, 'fake-gemini-key', root)
  await assert.rejects(geminiOnce(h, { instructions: 'x', text: 'y' }))
  await settle()
  assert.equal(existsSync(file), false)
  assert.equal((h as unknown as { forgotten: Map<unknown, unknown> }).forgotten.size, 0)
  h.close()
})
