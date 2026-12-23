// What Madison needs from an agent program, whatever runs it (ZERNIO-4956). Claude Code through the Agent SDK is the one
// runtime today (runtime/claude.ts); other vendors' own programs come behind the same interface. The chat logic in
// agent.ts (turns, cards, held turns, rewinds, staged learnings) works on these types only.

import type { SubagentUpdate } from '../subagents.ts'

/** One message of a person, as the agent gets it: the text (with `/` and `@` already expanded) and its images. */
export type UserTurn = { text: string; images: { mediaType: string; data: string }[] }

/** Where the conversation stood after an entry: what a later message continues from, and what a rewind goes back to. */
export type ChainPoint = { sdkSessionId: string | null; uuid: string }

export type AssistantBlock =
  | { type: 'text'; text: string }
  | { type: 'thinking'; thinking: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }

export type ToolResult = { toolUseId: string; content: string; isError: boolean }

/** The end of one answer of the main thread. */
export type TurnResult = {
  ok: boolean
  /** The final text of a successful answer. */
  text: string | null
  /** Why an answer failed, when it did: raw, for the log and to pick the person's text (@madison/errors). A chat never shows it. */
  error: string | null
  /** `error` is Madison's own words for the person (a key that is missing), not a provider's or a program's. */
  ownWords?: boolean
  numTurns: number
  durationMs: number
  /** What the process spent so far, in total: Claude Code reports a running total per process. */
  totalCostUsd: number
  usage: { inputTokens: number; outputTokens: number }
}

/**
 * What a running agent tells Madison, in order. Only the main thread's messages come through; a subagent's own messages
 * do not (its start and end do, as `subagent`).
 */
export type AgentEvent =
  /** The process started, or a resumed or forked conversation started: its id, model, mode, tools and MCP servers. */
  | {
      type: 'init'
      conversationId: string
      model: string
      permissionMode: string
      tools: string[]
      mcpServers: { name: string; status: string }[]
    }
  /** The main thread produces output (any streamed part, or a whole message): a held turn is not quiet. */
  | { type: 'activity' }
  | { type: 'message.start'; messageId: string }
  | { type: 'text.delta'; text: string }
  /**
   * A whole message of the main thread. `loginRefused`: the agent says its login does not work, and has no other content.
   * `modelError`: the program's own message for a call that the provider refused (its word for the error); its text is not content.
   */
  | { type: 'assistant'; messageId: string; content: AssistantBlock[]; chainPoint: ChainPoint; loginRefused: boolean; modelError?: string }
  /** Tool results the main thread got. `chainPoint` is null for a replay of history the chain already holds. */
  | { type: 'tool.results'; results: ToolResult[]; chainPoint: ChainPoint | null }
  | { type: 'result'; result: TurnResult }
  /** The agent summarised the conversation to make room: a rewind cannot go back before this point. */
  | { type: 'compacted' }
  | { type: 'mode'; permissionMode: string }
  | { type: 'subagent'; update: SubagentUpdate }
  /** What the agent says of its own state; `idle` ends a turn held open for background work. */
  | { type: 'state'; state: 'idle' | 'running' | 'requires_action' }

/**
 * One live agent process of a chat. It gives its events in batches: the events of one message of the agent, which the
 * chat handles together, as one step.
 */
export interface AgentProcess extends AsyncIterable<AgentEvent[]> {
  /** Sends a person's message; the agent starts on it. */
  send(turn: UserTurn): void
  interrupt(): Promise<void>
  /** 'default' is the configured work mode (bypassPermissions unless set otherwise). */
  setPermissionMode(mode: string): Promise<void>
  /** The MCP servers the process has, with their status. */
  mcpServerStatus(): Promise<{ name: string; status: string }[]>
  /** Ends the input and the process. */
  close(): void
}
