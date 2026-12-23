// The propose_plan tool of a cloud chat: what ExitPlanMode is on a self-hosted install, for each agent program. The chat shows the same
// plan card, the turn stops, and it goes on when the person has approved the plan or asked for changes.

import { z } from 'zod'
import { failure, problemLines, type ToolResult } from './result.ts'

export const PLAN_TOOL_NAME = 'propose_plan'

export const planShape = {
  plan: z
    .string()
    .trim()
    .min(1)
    .max(50_000)
    .describe('The whole plan, in markdown with headings: what you will change, and in which order'),
}
const planSpec = z.object(planShape)

/** The plan of a call, or the answer that tells the model what to fix. */
export function readPlan(input: unknown): { ok: true; plan: string } | { ok: false; answer: ToolResult } {
  const parsed = planSpec.safeParse(input)
  if (parsed.success) return { ok: true, plan: parsed.data.plan }
  return { ok: false, answer: failure(`Invalid plan, fix it and call again:\n${problemLines(parsed.error.issues, 'plan')}`) }
}

/** What a call that changes something answers in plan mode. */
export const PLAN_MODE_REFUSAL = 'This chat is in plan mode: Madison reads and plans, and makes changes only after staff approve the plan.'

export const PLAN_DESCRIPTION = `Hand over your plan in a chat that is in plan mode: the person reads it on a card, and approves it or says what to change. Only for plan mode: in any other chat, write the plan as text or do the task.
Read first all that the plan needs, and ask what only the person can say. The plan must stand on its own: what changes, where, by how much, and in which order.
Your turn stops at this call and goes on when the person has answered. So make it the last call of your turn, and write nothing after it.`
