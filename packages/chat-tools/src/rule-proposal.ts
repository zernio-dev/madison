// The propose_rule tool: Madison suggests an ad rule, and the chat shows it as a card. The card opens the rule form filled in.
// The tool only validates. It has no key and calls nothing: a rule exists only after a person saves the form (apps/web/app/api/rules).
// The app reads the same input with `proposedRule` in packages/core/madison/user-rules/contract.ts: change both. A test there
// sends the same proposals through the two.

import { z } from 'zod'
import { answer, failure, problemLines, type ToolResult } from './result.ts'

export const RULE_PROPOSAL_TOOL_NAME = 'propose_rule'

const DURATION = /^\d{1,5}[mhd]$/
const MINUTES: Record<string, number> = { m: 1, h: 60, d: 24 * 60 }
const minutesOf = (duration: string) => Number(duration.slice(0, -1)) * (MINUTES[duration.slice(-1)] ?? 0)

const amount = z.number().positive().max(1e9)
const byPercent = {
  direction: z.enum(['increase', 'decrease']),
  percent: z.number().int().min(1).max(100).describe('a decrease is at most 90'),
  limit: amount.describe('the amount it never goes past, in the currency of the ad account (a plain number for roas)'),
}
const target = z.enum(['cpa', 'roas'])
const step = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('ads.pause') }),
  z.strictObject({ type: z.literal('ads.change_budget'), ...byPercent }),
  z.strictObject({ type: z.literal('ads.set_budget'), amount }),
  z.strictObject({ type: z.literal('ads.change_target'), target, ...byPercent }),
  z.strictObject({ type: z.literal('ads.set_target'), target, amount }),
  z.strictObject({ type: z.literal('ads.change_bid'), ...byPercent }),
  z.strictObject({ type: z.literal('ads.set_bid'), amount }),
])

// No field says whether the rule asks before it acts: the form always starts with "Ask me before each change", and only a person changes that.
export const ruleProposalShape = {
  why: z
    .string()
    .trim()
    .min(1)
    .max(400)
    .describe('One or two sentences for the person: what the rule is for, and the numbers behind its limits'),
  customerId: z.string().min(1).max(64).describe('The ad account id, as Madison has it (Google: digits; Meta: act_...)'),
  name: z.string().trim().min(1).max(200),
  level: z
    .enum(['campaign', 'adset', 'ad', 'keyword', 'search_term'])
    .describe('What the rule looks at, one by one. keyword and search_term only alert'),
  every: z.string().regex(DURATION).describe('Time between checks, from the catalogue, such as 1h or 1d'),
  campaignName: z.string().trim().max(200).optional().describe('Only campaigns whose name contains this; leave out for all'),
  match: z.enum(['all', 'any']).optional().describe('default all'),
  conditions: z
    .array(
      z.strictObject({
        metric: z.string().min(1).max(60),
        window: z.string().min(1).max(40),
        op: z.enum(['>', '>=', '<', '<=']),
        value: z.number().min(0).max(1e9),
        compareTo: z
          .string()
          .regex(/^[a-z0-9_]{1,40}$/)
          .optional()
          .describe(
            'Leave out to compare the metric itself. usual, previous_period or a window such as last_7d: the value is then a multiple of that (2 is twice the usual). Only one the catalogue offers at this level',
          ),
      }),
    )
    .min(1)
    .max(10)
    .describe('metric and window exactly as in the catalogue'),
  confirmChecks: z
    .number()
    .int()
    .min(1)
    .max(5)
    .optional()
    .describe('Checks in a row that must match before the rule alerts or changes anything; default 1'),
  change: z
    .strictObject({
      step,
      cooldown: z
        .string()
        .regex(DURATION)
        .describe('Wait before it changes the same object again: at least 1d, and at least as long as `every`'),
      maxChangesPerDay: z.number().int().min(1).max(100).describe('All changes of the rule in 24 hours, together'),
    })
    .nullish()
    .describe('What the rule does to the ads. Leave out for a rule that only sends an alert'),
}

export const ruleProposal = z.object(ruleProposalShape).superRefine(({ change, every, level }, ctx) => {
  const fail = (message: string, path: string[]) => ctx.addIssue({ code: 'custom', message, path })
  if (!change) return
  if (level === 'keyword' || level === 'search_term') fail('a rule on keywords or search terms only sends alerts', ['change'])
  if (minutesOf(change.cooldown) < 24 * 60) fail('must be at least 1d', ['change', 'cooldown'])
  if (minutesOf(change.cooldown) < minutesOf(every)) fail('must be at least as long as `every`', ['change', 'cooldown'])
  if ('direction' in change.step && change.step.direction === 'decrease' && change.step.percent > 90)
    fail('a decrease is at most 90', ['change', 'step', 'percent'])
})

/** Null when the proposal is valid, otherwise one readable line per problem. */
export function checkRuleProposal(input: unknown): string | null {
  const parsed = ruleProposal.safeParse(input)
  if (parsed.success) return null
  return problemLines(parsed.error.issues, 'rule')
}

export const RULE_PROPOSAL_DESCRIPTION = `Propose an ad rule to the user as a card in the chat. A rule watches campaigns, ad sets, ads, keywords or search terms, and sends an alert or changes them (pause, budget, bid, target) when its conditions are true. The card opens the rule form filled in with your values. Nothing is saved by this call, and you can never save, turn on, pause or approve a rule: only the person can, in the form and on the Rules page.
Use it when the user asks for a rule or an alert on their ads, or agrees to one you suggest. First read Zernio's getAutomationCatalog for the metrics, windows, schedules and steps of the platform and level, and look at recent numbers so that the limits fit the account. One call is one rule. Prefer a rule that only alerts unless the user asks for one that changes ads. In some workspaces only an owner can save or turn on a rule that changes ads: the card then tells the user so.`

export function proposeRule(args: unknown): ToolResult {
  const problem = checkRuleProposal(args)
  if (problem) return failure(`Invalid rule, fix it and call again:\n${problem}`)
  return answer(
    'Card shown to the user. The rule does not exist yet: it exists only if the user opens the card and saves the form. Do not say that it is saved or on.',
  )
}
