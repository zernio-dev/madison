// Which of Madison's own tools a cloud chat has. This is the one list: the cloud's tools host (infra/worker/src/web-mcp.ts) serves
// exactly these, and the instructions and skills of a cloud chat name no other. A tool gets its line here in the push that builds it.

import { z } from 'zod'
import { AGENT_ACTION_SHAPES, type AgentToolName } from './agent-actions.ts'

/** The tools of a cloud chat, by the names they have on a self-hosted install; STANDS_FOR has those with another name. */
export const CHAT_TOOLS = [
  'web_fetch',
  'render_chart',
  'propose_rule',
  'publish_report',
  'ask_question',
  'propose_plan',
  'list_routines',
  'read_records',
  'create_routine',
  'edit_routine',
  'delete_routine',
  'edit_alert',
  'delete_alert',
  'launch_chat',
  'delete_chat',
] as const
export type ChatToolName = (typeof CHAT_TOOLS)[number]

/** A tool that has another name on a self-hosted install, and that name: the chat's events have it, so the thread draws the same card. */
export const STANDS_FOR = { ask_question: 'AskUserQuestion', propose_plan: 'ExitPlanMode' } as const satisfies Partial<
  Record<ChatToolName, string>
>

/** Those whose call is the answer itself: the thread draws the call's input (a chart, a rule card). */
export type ShownToolName = Extract<ChatToolName, 'render_chart' | 'propose_rule'>

/** Those that read and change what people edit in the app. */
export type ActionToolName = Extract<ChatToolName, AgentToolName>
export const isActionTool = (name: ChatToolName): name is ActionToolName => Object.hasOwn(AGENT_ACTION_SHAPES, name)

/** The JSON Schema of a tool's input, as `tools/list` sends it. */
export const inputSchemaOf = (shape: z.ZodRawShape): Record<string, unknown> => {
  const { $schema: _, ...schema } = z.toJSONSchema(z.object(shape), { io: 'input' })
  return schema
}
