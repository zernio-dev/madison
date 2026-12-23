// The runtime contract (ZERNIO-4956, ZERNIO-4972): what the chat logic in agent.ts relies on from any AgentProcess,
// checked the same way for every runtime. A runtime gives a harness: its process on a fake agent program that plays the
// scripts below; the checks only read the events.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AgentEvent, AgentProcess } from '../src/runtime/types.ts'

/** What the fake agent program does with one message of the person. */
export type ContractScript =
  | { kind: 'text'; text: string }
  /** One MCP tool call, its result, then the text `after`. `name` is Madison's form, `mcp__<server>__<tool>`. */
  | {
      kind: 'tool'
      id: string
      name: string
      input: Record<string, unknown>
      result: string
      isError: boolean
      after: string
    }
  | { kind: 'error'; message: string }
  /** The model provider refuses the login or key. */
  | { kind: 'login' }
  /** Works until it is interrupted. */
  | { kind: 'hold' }

export type RuntimeHarness = {
  /** A new process of the runtime whose next messages play `scripts`, in order; with the MCP servers it was given. */
  start(scripts: ContractScript[]): Promise<{ proc: AgentProcess; servers: string[] }>
}

/** Reads batches until `results` results came; every batch is kept. */
async function until(it: AsyncIterator<AgentEvent[]>, results: number): Promise<AgentEvent[][]> {
  const batches: AgentEvent[][] = []
  let seen = 0
  while (seen < results) {
    const next = await Promise.race([
      it.next(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('no result within 5 s')), 5000).unref()),
    ])
    if (next.done) throw new Error('the process ended before its result')
    batches.push(next.value)
    seen += next.value.filter((e) => e.type === 'result').length
  }
  return batches
}

const only = <T extends AgentEvent['type']>(batches: AgentEvent[][], type: T) =>
  batches.flat().filter((e): e is Extract<AgentEvent, { type: T }> => e.type === type)

export function runtimeContract(name: string, harness: RuntimeHarness): void {
  const turn = { text: 'hello', images: [] }

  test(`${name} contract: init comes first and names the MCP servers; a text answer streams, then ends ok`, async () => {
    const { proc, servers } = await harness.start([{ kind: 'text', text: 'Hi there.' }])
    const it = proc[Symbol.asyncIterator]()
    proc.send(turn)
    const batches = await until(it, 1)
    const all = batches.flat()
    const init = all.find((e) => e.type === 'init')
    assert.ok(init && init.type === 'init' && init.conversationId, 'an init with a conversation id')
    assert.ok(all.indexOf(init) < all.findIndex((e) => e.type === 'assistant'), 'init before the answer')
    assert.deepEqual(init.mcpServers.map((s) => s.name).sort(), [...servers].sort())
    assert.equal(
      only(batches, 'text.delta')
        .map((e) => e.text)
        .join(''),
      'Hi there.',
    )
    const [answer] = only(batches, 'assistant')
    assert.ok(answer)
    assert.ok(only(batches, 'message.start').some((e) => e.messageId === answer.messageId))
    assert.deepEqual(answer.content, [{ type: 'text', text: 'Hi there.' }])
    assert.equal(answer.loginRefused, false)
    assert.ok(answer.chainPoint.uuid)
    const result = only(batches, 'result')[0]!.result
    assert.equal(result.ok, true)
    assert.equal(result.text, 'Hi there.')
    assert.equal(result.error, null)
    assert.ok(result.numTurns >= 1)
    proc.close()
  })

  test(`${name} contract: a tool call is one block of its message, its result follows with the same id`, async () => {
    const script: ContractScript = {
      kind: 'tool',
      id: 'call-1',
      name: 'mcp__zernio__ad_campaigns_update_ad_campaign',
      input: { campaign_id: 'c1', stage: true },
      result: 'STAGED change ch_1',
      isError: false,
      after: 'Staged.',
    }
    const { proc } = await harness.start([script])
    const it = proc[Symbol.asyncIterator]()
    proc.send(turn)
    const batches = await until(it, 1)
    const all = batches.flat()
    const call = only(batches, 'assistant')
      .flatMap((a) => a.content)
      .find((b) => b.type === 'tool_use')
    assert.deepEqual(call, {
      type: 'tool_use',
      id: 'call-1',
      name: script.name,
      input: script.input,
    })
    const results = only(batches, 'tool.results').flatMap((e) => e.results)
    assert.deepEqual(results, [{ toolUseId: 'call-1', content: 'STAGED change ch_1', isError: false }])
    const callAt = all.findIndex((e) => e.type === 'assistant' && e.content.some((b) => b.type === 'tool_use'))
    assert.ok(callAt < all.findIndex((e) => e.type === 'tool.results'), 'the call before its result')
    const last = only(batches, 'assistant').at(-1)!
    assert.deepEqual(last.content, [{ type: 'text', text: 'Staged.' }])
    assert.equal(only(batches, 'result')[0]!.result.text, 'Staged.')
    proc.close()
  })

  test(`${name} contract: a refused tool call is an error result`, async () => {
    const { proc } = await harness.start([
      {
        kind: 'tool',
        id: 'call-2',
        name: 'mcp__zernio__x',
        input: {},
        result: 'Every ad change is staged',
        isError: true,
        after: 'Refused.',
      },
    ])
    const it = proc[Symbol.asyncIterator]()
    proc.send(turn)
    const results = only(await until(it, 1), 'tool.results').flatMap((e) => e.results)
    assert.equal(results[0]?.isError, true)
    assert.match(results[0]!.content, /Every ad change is staged/)
    proc.close()
  })

  test(`${name} contract: a failure ends the turn not ok, and says why`, async () => {
    const { proc } = await harness.start([{ kind: 'error', message: 'Rate limit exceeded. Try again later.' }])
    const it = proc[Symbol.asyncIterator]()
    proc.send(turn)
    const batches = await until(it, 1)
    const result = only(batches, 'result')[0]!.result
    assert.equal(result.ok, false)
    assert.match(String(result.error), /Rate limit/)
    assert.ok(only(batches, 'assistant').every((a) => !a.loginRefused))
    proc.close()
  })

  test(`${name} contract: a refused login is an empty login-refused message, then a result not ok`, async () => {
    const { proc } = await harness.start([{ kind: 'login' }])
    const it = proc[Symbol.asyncIterator]()
    proc.send(turn)
    const batches = await until(it, 1)
    const refused = only(batches, 'assistant').filter((a) => a.loginRefused)
    assert.equal(refused.length, 1)
    assert.deepEqual(refused[0]!.content, [])
    assert.equal(only(batches, 'result')[0]!.result.ok, false)
    proc.close()
  })

  test(`${name} contract: an interrupt ends a running turn; a message sent meanwhile runs after it`, async () => {
    const { proc } = await harness.start([{ kind: 'hold' }, { kind: 'text', text: 'Second.' }])
    const it = proc[Symbol.asyncIterator]()
    proc.send(turn)
    proc.send({ text: 'next', images: [] })
    // Let the first turn start before the interrupt.
    await new Promise((r) => setTimeout(r, 50))
    await proc.interrupt()
    const batches = await until(it, 2)
    const results = only(batches, 'result').map((e) => e.result)
    assert.equal(results[0]!.ok, false)
    assert.equal(results[1]!.ok, true)
    assert.equal(results[1]!.text, 'Second.')
    proc.close()
  })

  test(`${name} contract: close ends the events`, async () => {
    const { proc } = await harness.start([])
    const it = proc[Symbol.asyncIterator]()
    proc.close()
    for (let i = 0; i < 10; i++) {
      const next = await it.next()
      if (next.done) return
    }
    assert.fail('events go on after close')
  })
}
