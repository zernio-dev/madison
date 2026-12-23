// The Claude runtime (ZERNIO-4956): Claude Code through the Agent SDK, behind the AgentProcess interface of types.ts.
// `claudeEvents` turns each SDK message into Madison's agent events; `claudeProcess` wraps one `query()` stream. The
// options (hooks, deny rules, MCP servers) are built in agent.ts, as before.

import { query } from '@anthropic-ai/claude-agent-sdk'
import type { Options, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { InputQueue } from '../input-queue.ts'
import { isLoginError } from '../login.ts'
import type { AgentEvent, AgentProcess, AssistantBlock, ToolResult, UserTurn } from './types.ts'

const TOOL_RESULT_MAX = 20_000

function stringifyToolResult(content: unknown): string {
  let text: string
  if (typeof content === 'string') text = content
  else if (Array.isArray(content)) {
    text = content.map((b) => (b && typeof b === 'object' && b.type === 'text' ? String(b.text) : `[${b?.type ?? 'block'}]`)).join('\n')
  } else text = content == null ? '' : JSON.stringify(content)
  return text.length > TOOL_RESULT_MAX ? text.slice(0, TOOL_RESULT_MAX) : text
}

/** A person's message as the SDK takes it: the images first, then the text (an empty text is left out). */
export function toSdkUserMessage(turn: UserTurn): SDKUserMessage {
  const content: Record<string, unknown>[] = turn.images.map((img) => ({
    type: 'image',
    source: { type: 'base64', media_type: img.mediaType, data: img.data },
  }))
  if (turn.text) content.push({ type: 'text', text: turn.text })
  return { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, session_id: '' } as unknown as SDKUserMessage
}

/** The agent events of one SDK message, in order. A subagent's own messages give none. */
export function claudeEvents(m: SDKMessage): AgentEvent[] {
  switch (m.type) {
    case 'system': {
      if (m.subtype === 'init') {
        return [
          {
            type: 'init',
            conversationId: m.session_id,
            model: m.model,
            permissionMode: m.permissionMode,
            tools: m.tools,
            mcpServers: m.mcp_servers,
          },
        ]
      }
      if (m.subtype === 'compact_boundary') return [{ type: 'compacted' }]
      if (m.subtype === 'status' && m.permissionMode) return [{ type: 'mode', permissionMode: m.permissionMode }]
      if (
        m.subtype === 'task_started' ||
        m.subtype === 'task_updated' ||
        m.subtype === 'task_notification' ||
        m.subtype === 'background_tasks_changed'
      )
        return [{ type: 'subagent', update: m }]
      if (m.subtype === 'session_state_changed') return [{ type: 'state', state: m.state }]
      return []
    }
    case 'stream_event': {
      if (m.parent_tool_use_id) return []
      const ev = m.event
      const events: AgentEvent[] = [{ type: 'activity' }]
      if (ev.type === 'message_start') events.push({ type: 'message.start', messageId: ev.message.id })
      else if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta' && ev.delta.text)
        events.push({ type: 'text.delta', text: ev.delta.text })
      return events
    }
    case 'assistant': {
      if (m.parent_tool_use_id) return []
      const chainPoint = { sdkSessionId: m.session_id, uuid: m.uuid }
      // The message is the CLI's own "Please run /login" text: the result that follows ends the turn.
      if (isLoginError(m.error))
        return [{ type: 'activity' }, { type: 'assistant', messageId: m.message.id, content: [], chainPoint, loginRefused: true }]
      // The same for any other call that the provider refused: the text is the provider's whole answer, never Madison's words.
      if (m.error && m.message.model === '<synthetic>')
        return [
          { type: 'activity' },
          { type: 'assistant', messageId: m.message.id, content: [], chainPoint, loginRefused: false, modelError: m.error },
        ]
      const content: AssistantBlock[] = []
      for (const block of m.message.content) {
        if (block.type === 'text') content.push({ type: 'text', text: block.text })
        else if (block.type === 'thinking') {
          // Models that return redacted or summarised-away thinking send an empty block: nothing to show.
          if (block.thinking) content.push({ type: 'thinking', thinking: block.thinking })
        } else if (block.type === 'tool_use') content.push({ type: 'tool_use', id: block.id, name: block.name, input: block.input })
      }
      return [{ type: 'activity' }, { type: 'assistant', messageId: m.message.id, content, chainPoint, loginRefused: false }]
    }
    case 'user': {
      if (m.parent_tool_use_id) return []
      // A replay repeats history the chain already holds; only new entries move the point a next message continues from.
      const chainPoint = m.uuid && !('isReplay' in m && m.isReplay) ? { sdkSessionId: m.session_id ?? null, uuid: m.uuid } : null
      const results: ToolResult[] = []
      if (Array.isArray(m.message.content)) {
        for (const block of m.message.content) {
          if (block.type !== 'tool_result') continue
          results.push({ toolUseId: block.tool_use_id, content: stringifyToolResult(block.content), isError: block.is_error === true })
        }
      }
      return [{ type: 'tool.results', results, chainPoint }]
    }
    case 'result': {
      const ok = m.subtype === 'success' && !m.is_error
      const u = m.usage
      return [
        {
          type: 'result',
          result: {
            ok,
            text: m.subtype === 'success' ? m.result : null,
            error: ok ? null : m.subtype === 'success' ? m.result : m.errors.join('; ') || m.subtype,
            numTurns: m.num_turns,
            durationMs: m.duration_ms,
            totalCostUsd: m.total_cost_usd ?? 0,
            usage: {
              inputTokens: (u?.input_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0) + (u?.cache_read_input_tokens ?? 0),
              outputTokens: u?.output_tokens ?? 0,
            },
          },
        },
      ]
    }
    default:
      return []
  }
}

/**
 * One chat's Claude Code process: a streaming-input `query()` with `options`. Each SDK message gives one batch of events;
 * a message that cannot be read goes to `onBadMessage` and is skipped, and the stream goes on. `start` is for tests.
 */
export function claudeProcess(
  options: Options,
  onBadMessage: (type: string, err: Error) => void,
  start: typeof query = query,
): AgentProcess {
  const input = new InputQueue<SDKUserMessage>()
  const q = start({ prompt: input, options })
  return {
    send: (turn) => input.push(toSdkUserMessage(turn)),
    interrupt: async () => {
      await q.interrupt()
    },
    setPermissionMode: (mode) => q.setPermissionMode(mode as Parameters<typeof q.setPermissionMode>[0]),
    mcpServerStatus: () => q.mcpServerStatus(),
    close: () => {
      input.end()
      q.close()
    },
    async *[Symbol.asyncIterator]() {
      for await (const m of q) {
        let events: AgentEvent[]
        try {
          events = claudeEvents(m)
        } catch (err) {
          onBadMessage(String((m as { type?: unknown }).type), err as Error)
          continue
        }
        if (events.length > 0) yield events
      }
    },
  }
}
