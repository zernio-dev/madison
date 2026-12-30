// Madison's tools for what staff edit in the chat app: routines, alerts and chats. Each call goes to the chat's own app
// (`POST /api/internal/madison/agent-actions` on the web app), which acts for the staff member whose words the turn follows, with
// the same checks and the same writes as the staff UI, and logs the call for audit. This service keeps no copy and
// writes no database: the tools follow the chat's app (the session's `app`, else the default app). Chat only: the tools
// exist only on a madison server built with a session, so jobs never have them (guard.ts, jobToolDecision, denies
// them too). Staff approve every write on a card (writeHookDecision). The web app records that Allow itself, through its
// staff-authenticated respond route, and runs a write only against that approval (same tool call, same input, once):
// the callback token alone cannot write. A scheduled, unattended routine run may read but not write: nobody is there
// to ask or to see it. The web app checks who the agent acts for, and the unattended run, again from its own stored
// messages.
// The input shapes mirror the app's `chatRoutineDraftSchema`, alert and chat schemas; the app's check is the one
// that counts. Every delete is the staff UI's own: a chat goes to the 30-day Deleted bin, never deleted for good.

import { tool } from '@anthropic-ai/claude-agent-sdk'
import type { SdkMcpToolDefinition } from '@anthropic-ai/claude-agent-sdk'
import {
  actionAnswer,
  AGENT_ACTION_DESCRIPTIONS,
  AGENT_ACTION_SHAPES,
  AGENT_READ_TOOL_NAMES,
  AGENT_WRITE_TOOL_NAMES,
  type AgentToolName,
  checkHint,
  inputProblem,
  siteRefusal,
  sitesOfRun,
  storableJson,
  UNATTENDED_MARK,
} from '@madison/chat-tools'
import { APP_CHATS_NO_WEB, appChatRefusal, isAppChat } from './app-chats.ts'
import { CHART_SERVER } from './charts.ts'
import type { CallbackTarget } from './config.ts'
import type { Store } from './store.ts'

const AGENT_ACTION_PATH = '/api/internal/madison/agent-actions'

const fullName = (name: AgentToolName) => `mcp__${CHART_SERVER}__${name}`
export const AGENT_READ_TOOLS = AGENT_READ_TOOL_NAMES.map(fullName)
export const AGENT_WRITE_TOOLS = AGENT_WRITE_TOOL_NAMES.map(fullName)

export type AgentActionContext = {
  sessionId: string
  store: Store
  /** The chat's app; null when that app is not configured on this service. */
  target: CallbackTarget | null
  fetchImpl?: typeof fetch
  log?: (msg: string) => void
}

type CallToolResult = Awaited<ReturnType<SdkMcpToolDefinition['handler']>>
const fail = (text: string): CallToolResult => ({ isError: true, content: [{ type: 'text', text }] })

const NO_APP = "This chat's app is not configured on the agent service, so routines, alerts and chats cannot be reached from it."

/** True when the turn the agent is in answers a scheduled run's message, not one from staff. */
export function isUnattendedTurn(store: Store, sessionId: string): boolean {
  const text = store.lastEvent(sessionId, 'user.message')?.payload.text
  return typeof text === 'string' && text.includes(UNATTENDED_MARK)
}

/** Why the turn of the agent does not open pages of `host` (a scheduled run: routine-sites.ts; a chat that an app wrote in: none at all); null when it may. `from`: as in siteRefusal. */
export function siteRefusalOf(store: Store, sessionId: string, host: string, from?: string): string | null {
  if (isAppChat(store, sessionId)) return APP_CHATS_NO_WEB
  const text = store.lastEvent(sessionId, 'user.message')?.payload.text
  return siteRefusal(typeof text === 'string' ? sitesOfRun(text) : null, host, from)
}

/**
 * PreToolUse decision for a routine or alert write in a chat. Chats run in bypassPermissions, so without this a write
 * would run unasked; `ask` sends it to canUseTool, which shows staff an Allow / Deny card (agent.ts). The writes change
 * what every staff member sees, and a routine's prompt runs later with nobody watching, so a person approves each one.
 * In a scheduled run nobody would answer the card, so the write is denied there instead. A chat that an app wrote in starts no chat and
 * writes no routine (app-chats.ts).
 */
export function writeHookDecision(
  store: Store,
  sessionId: string,
  toolName: string,
  { hasTarget = true, input }: { hasTarget?: boolean; input?: unknown } = {},
): { decision: 'ask' | 'deny'; reason: string } {
  const name = toolName.split('__').at(-1) ?? toolName
  // No card for a write that cannot reach any app.
  if (!hasTarget) return { decision: 'deny', reason: NO_APP }
  if (isUnattendedTurn(store, sessionId)) {
    return {
      decision: 'deny',
      reason: `${name} is not available in a scheduled routine run: nobody is watching to confirm it. Say in the summary what you would change, and staff can ask for it in a chat.`,
    }
  }
  const refused = appChatRefusal(store, sessionId, name)
  if (refused) return { decision: 'deny', reason: refused }
  // The card shows the input as the model wrote it; the tool posts it after its shape's parse. The web app runs the
  // write only if the two are the same (the approval's input hash), so input the parse would change gets no card.
  if (input !== undefined && (AGENT_WRITE_TOOL_NAMES as readonly string[]).includes(name)) {
    const problem = inputProblem(name as AgentToolName, input)
    if (problem)
      return {
        decision: 'deny',
        reason: `${name} input does not match the tool's fields: ${problem}. Call it again with only the documented fields.`,
      }
  }
  return {
    decision: 'ask',
    reason: `Madison wants to ${name.replace('_', ' ')}: staff approve each change Madison makes to routines, alerts and chats.`,
  }
}

const errorText = (body: unknown): string | null => {
  const error = (body as { error?: unknown } | null)?.error
  if (typeof error === 'string') return error
  const message = (error as { message?: unknown } | null)?.message
  return typeof message === 'string' ? message : null
}

/** The tool_use id the CLI passes to an in-process tool in `extra._meta` (checked live with CLI 2.1.341). */
export function toolUseIdOf(extra: unknown): string | undefined {
  const id = (extra as { _meta?: Record<string, unknown> } | null)?._meta?.['claudecode/toolUseId']
  return typeof id === 'string' && id.length > 0 ? id : undefined
}

/** Posts one tool call to the chat's app and turns its answer into the tool result. */
export async function runAgentAction(
  ctx: AgentActionContext,
  name: AgentToolName,
  input: Record<string, unknown>,
  toolUseId?: string,
): Promise<CallToolResult> {
  const write = (AGENT_WRITE_TOOL_NAMES as readonly string[]).includes(name)
  if (write && isUnattendedTurn(ctx.store, ctx.sessionId)) {
    ctx.log?.(`agent-action: session ${ctx.sessionId} ${name} refused: scheduled run`)
    return fail(
      `${name} is not available in a scheduled routine run: nobody is watching to confirm it. Say in the summary what you would change, and staff can ask for it in a chat.`,
    )
  }
  const refused = appChatRefusal(ctx.store, ctx.sessionId, name)
  if (refused) {
    ctx.log?.(`agent-action: session ${ctx.sessionId} ${name} refused: a chat that an app wrote in`)
    return fail(refused)
  }
  if (!ctx.target) {
    ctx.log?.(`agent-action: session ${ctx.sessionId} ${name} refused: no app configured`)
    return fail(NO_APP)
  }
  let status: number
  let body: unknown
  try {
    const res = await (ctx.fetchImpl ?? fetch)(`${ctx.target.baseUrl}${AGENT_ACTION_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${ctx.target.token ?? ''}` },
      // The message this turn answers, so the web app reads who asked from that stored message, not a later or earlier one.
      // toolUseId: a write must match the approval the web app recorded when staff clicked Allow on this call's card.
      // The input in the form that the card shows after a reload, so what runs is what the person allowed.
      body: storableJson({
        sessionId: ctx.sessionId,
        messageSeq: ctx.store.lastEvent(ctx.sessionId, 'user.message')?.seq ?? null,
        // The event whose person the call acts for: that message, or a card answered in words after it.
        wordsSeq: ctx.store.lastWords(ctx.sessionId, toolUseId)?.seq ?? null,
        toolUseId,
        tool: name,
        input,
      }),
      // Longer than the route's own limit (maxDuration 120 s), so the app's answer, or its timeout, arrives first.
      signal: AbortSignal.timeout(150_000),
    })
    status = res.status
    const text = await res.text()
    try {
      body = text ? JSON.parse(text) : null
    } catch {
      body = null
    }
  } catch (err) {
    ctx.log?.(`agent-action: session ${ctx.sessionId} ${name} failed: ${(err as Error).message}`)
    if (!write) return fail(`No answer from the chat app: ${(err as Error).message}. Try once more.`)
    return fail(
      `No answer from the chat app: ${(err as Error).message}. The change may or may not have been made: ${checkHint(name)} before trying again.`,
    )
  }
  ctx.log?.(`agent-action: session ${ctx.sessionId} ${name} -> HTTP ${status}`)
  if (status >= 200 && status < 300)
    return { content: [{ type: 'text', text: actionAnswer(name, (body as { result?: unknown } | null)?.result) }] }
  const message = errorText(body)
  // A 5xx (the route's own time limit included) does not say whether the write went through.
  if (status >= 500 && write)
    return fail(
      `The chat app failed on ${name} (HTTP ${status}): ${message ?? 'no reason given'}. The change may or may not have been made: ${checkHint(name)} before trying again.`,
    )
  // An app without the route (an old deploy, or another app): the tools work only from Madison's web app.
  if (status === 404 && message === null)
    return fail(
      "The chat app does not serve these tools (HTTP 404). They work only from a chat in Madison's web app; this chat was opened somewhere else, or the web app has not deployed them yet.",
    )
  return fail(`The chat app refused ${name} (HTTP ${status}): ${message ?? 'no reason given'}`)
}

export const agentActionTools = (ctx: AgentActionContext) =>
  [...AGENT_READ_TOOL_NAMES, ...AGENT_WRITE_TOOL_NAMES].map((name) =>
    tool(name, AGENT_ACTION_DESCRIPTIONS[name], AGENT_ACTION_SHAPES[name], async (args, extra) =>
      runAgentAction(ctx, name, args as Record<string, unknown>, toolUseIdOf(extra)),
    ),
  )
