import assert from 'node:assert/strict'
import { test } from 'node:test'
import { claudeEvents, claudeProcess, toSdkUserMessage } from '../src/runtime/claude.ts'

test("a person's message reaches Claude as before: the images first, then the text; an empty text is left out", () => {
  const image = { mediaType: 'image/png', data: 'iVBORw0KGgo=' }
  assert.deepEqual(toSdkUserMessage({ text: 'hi', images: [image] }), {
    type: 'user',
    message: {
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } },
        { type: 'text', text: 'hi' },
      ],
    },
    parent_tool_use_id: null,
    session_id: '',
  })
  assert.deepEqual((toSdkUserMessage({ text: '', images: [image] }).message.content as unknown[]).length, 1)
})

test("a subagent's own messages give no events; the main thread's give activity first", () => {
  const sub = { parent_tool_use_id: 'tu1', session_id: 's', uuid: 'u' }
  assert.deepEqual(claudeEvents({ type: 'assistant', ...sub, message: { id: 'm', content: [{ type: 'text', text: 'x' }] } } as any), [])
  assert.deepEqual(claudeEvents({ type: 'stream_event', ...sub, event: { type: 'message_start', message: { id: 'm' } } } as any), [])
  assert.deepEqual(claudeEvents({ type: 'user', ...sub, message: { content: [] } } as any), [])
  assert.deepEqual(
    claudeEvents({
      type: 'stream_event',
      parent_tool_use_id: null,
      event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'he' } },
    } as any),
    [{ type: 'activity' }, { type: 'text.delta', text: 'he' }],
  )
})

test('an answer: its blocks (empty thinking left out), its chain point, and a login refusal', () => {
  const main = { parent_tool_use_id: null, session_id: 's1', uuid: 'u1' }
  assert.deepEqual(
    claudeEvents({
      type: 'assistant',
      ...main,
      message: {
        id: 'm1',
        content: [
          { type: 'thinking', thinking: '' },
          { type: 'text', text: 'ok' },
          { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a' } },
        ],
      },
    } as any),
    [
      { type: 'activity' },
      {
        type: 'assistant',
        messageId: 'm1',
        content: [
          { type: 'text', text: 'ok' },
          { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a' } },
        ],
        chainPoint: { sdkSessionId: 's1', uuid: 'u1' },
        loginRefused: false,
      },
    ],
  )
  const refused = claudeEvents({
    type: 'assistant',
    ...main,
    error: 'authentication_failed',
    message: { id: 'm2', content: [{ type: 'text', text: 'Please run /login' }] },
  } as any)
  assert.equal((refused[1] as { loginRefused: boolean }).loginRefused, true)
})

test('tool results: long ones cut, a replay keeps the chain point where it was', () => {
  const long = 'x'.repeat(25_000)
  const [ev] = claudeEvents({
    type: 'user',
    parent_tool_use_id: null,
    session_id: 's1',
    uuid: 'u2',
    message: {
      content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: long }, { type: 'image' }], is_error: true }],
    },
  } as any) as any
  assert.equal(ev.results[0].content.length, 20_000)
  assert.equal(ev.results[0].isError, true)
  assert.deepEqual(ev.chainPoint, { sdkSessionId: 's1', uuid: 'u2' })
  const [replay] = claudeEvents({
    type: 'user',
    parent_tool_use_id: null,
    session_id: 's1',
    uuid: 'u3',
    isReplay: true,
    message: { content: 'text' },
  } as any) as any
  assert.deepEqual(replay, { type: 'tool.results', results: [], chainPoint: null })
})

test('a result: cache tokens count as input, a failure says why', () => {
  const [ok] = claudeEvents({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'done',
    num_turns: 2,
    duration_ms: 10,
    total_cost_usd: 0.5,
    usage: { input_tokens: 1, cache_creation_input_tokens: 2, cache_read_input_tokens: 3, output_tokens: 4 },
  } as any) as any
  assert.deepEqual(ok.result, {
    ok: true,
    text: 'done',
    error: null,
    numTurns: 2,
    durationMs: 10,
    totalCostUsd: 0.5,
    usage: { inputTokens: 6, outputTokens: 4 },
  })
  const [failed] = claudeEvents({
    type: 'result',
    subtype: 'error_during_execution',
    is_error: true,
    errors: ['boom', 'bang'],
    num_turns: 1,
    duration_ms: 1,
  } as any) as any
  assert.equal(failed.result.ok, false)
  assert.equal(failed.result.error, 'boom; bang')
  assert.equal(failed.result.text, null)
})

test('the process: a turn goes into the SDK input; each message is one batch; a bad message is logged and skipped', async () => {
  const sent: unknown[] = []
  const calls: string[] = []
  let inputEnded = false
  const fake = (({ prompt }: { prompt: AsyncIterable<unknown> }) => {
    void (async () => {
      for await (const m of prompt) sent.push(m)
      inputEnded = true
    })()
    return {
      async *[Symbol.asyncIterator]() {
        yield { type: 'system', subtype: 'compact_boundary' }
        // Not what the SDK promises: no content. Skipped, as before; the stream goes on.
        yield { type: 'assistant', parent_tool_use_id: null, session_id: 's', uuid: 'u', message: { id: 'm' } }
        yield { type: 'system', subtype: 'hook_response' }
        yield {
          type: 'assistant',
          parent_tool_use_id: null,
          session_id: 's',
          uuid: 'u2',
          message: { id: 'm2', content: [{ type: 'text', text: 'ok' }] },
        }
      },
      interrupt: async () => void calls.push('interrupt'),
      setPermissionMode: async (mode: string) => void calls.push(`mode ${mode}`),
      mcpServerStatus: async () => [{ name: 'zernio', status: 'connected' }],
      close: () => void calls.push('close'),
    }
  }) as any
  const bad: string[] = []
  const proc = claudeProcess({}, (type) => bad.push(type), fake)
  proc.send({ text: 'hi', images: [] })
  const batches = []
  for await (const batch of proc) batches.push(batch.map((ev) => ev.type))
  assert.deepEqual(batches, [['compacted'], ['activity', 'assistant']], 'an ignored message gives no batch')
  assert.deepEqual(bad, ['assistant'])
  assert.deepEqual(await proc.mcpServerStatus(), [{ name: 'zernio', status: 'connected' }])
  await proc.interrupt()
  await proc.setPermissionMode('plan')
  proc.close()
  assert.deepEqual(calls, ['interrupt', 'mode plan', 'close'])
  await new Promise((r) => setImmediate(r))
  assert.equal(inputEnded, true, 'close ends the input')
  assert.equal((sent[0] as { message: { content: { text: string }[] } }).message.content[0]!.text, 'hi')
})

test('system messages: init, mode, subagent tasks, state; others give nothing', () => {
  assert.deepEqual(
    claudeEvents({
      type: 'system',
      subtype: 'init',
      session_id: 's1',
      model: 'claude-x',
      permissionMode: 'bypassPermissions',
      tools: ['Read'],
      mcp_servers: [{ name: 'zernio', status: 'connected' }],
    } as any),
    [
      {
        type: 'init',
        conversationId: 's1',
        model: 'claude-x',
        permissionMode: 'bypassPermissions',
        tools: ['Read'],
        mcpServers: [{ name: 'zernio', status: 'connected' }],
      },
    ],
  )
  assert.deepEqual(claudeEvents({ type: 'system', subtype: 'status', permissionMode: 'plan' } as any), [
    { type: 'mode', permissionMode: 'plan' },
  ])
  assert.deepEqual(claudeEvents({ type: 'system', subtype: 'status' } as any), [])
  for (const subtype of ['task_started', 'task_updated', 'task_notification', 'background_tasks_changed']) {
    const m = { type: 'system', subtype } as any
    assert.deepEqual(claudeEvents(m), [{ type: 'subagent', update: m }], subtype)
  }
  assert.deepEqual(claudeEvents({ type: 'system', subtype: 'session_state_changed', state: 'running' } as any), [
    { type: 'state', state: 'running' },
  ])
  assert.deepEqual(claudeEvents({ type: 'system', subtype: 'hook_response' } as any), [])
  assert.deepEqual(claudeEvents({ type: 'rate_limit_event' } as any), [])
})

test('a success result that is an error is not ok, and says its text', () => {
  const [ev] = claudeEvents({
    type: 'result',
    subtype: 'success',
    is_error: true,
    result: 'API Error: 500',
    num_turns: 1,
    duration_ms: 1,
  } as any) as any
  assert.equal(ev.result.ok, false)
  assert.equal(ev.result.error, 'API Error: 500')
  assert.equal(ev.result.text, 'API Error: 500')
})
