---
name: budget-pacing
title: Budget pacing
group: Plan
argument-hint: the account or campaign, and the month or plan to pace against
description: Pace spend against the month's plan, judge each campaign at the margin and propose budget moves with guardrails, from the budget rule and the target in goals-and-targets. Use when staff ask "are we on budget?", "where should the next dollar go?" or "can campaign X take 20% more?".
---

# Budget pacing

Where the money goes, campaign by campaign, with the arithmetic shown. Stage, never apply.

## Start from the rules

`knowledge/business/goals-and-targets.md` holds everything allowed to decide a budget:

- "The goal and the budget rule": what decides how much may be spent, and any monthly cap.
- "The return metric": the figure every campaign is judged on, and the target.
- "The current plan": the budget per campaign, the steps agreed, what is held and paused. Cite the plan's words; do not invent figures it lacks.

When one of these is empty, ask staff once, and record the answer there. Never invent a target, a margin or a customer's lifetime value.

Under the target a campaign is held or cut; above it, with lost-to-budget share, it can take a step of about 20% after a check. Rules such as 70/20/10 are optional heuristics and never authorise a change.

## Steps

1. **Objective and rule.** State the plan being paced and the rule that applies.
2. **Normalise.** Same days for every campaign, one time zone, one currency, final days ending at D-2. Say the dates once.
3. **Pacing.** Month-to-date spend per campaign from Zernio MCP `listAdAccountCampaigns` with `granularity: "day"` (zernio-mcp.md › Ads reads), against the plan's daily budget × days elapsed, projected to month end at the last 7 final days' run rate. Current budgets: the same read.
4. **Marginal evidence.** Per campaign: lost-to-budget share (GAQL, zernio-mcp.md › GAQL query), the CPA and conversions, and their trend over the last three windows of 7 final days, from the daily series. Judge at the margin: extra spend ÷ extra conversions or value between windows or after the last budget change (`listAdAccountActivity`), not the blended average.
5. **Options per campaign.** Hold, reallocate, scale, reduce, or test (`experiment`). One is the recommendation; the others say why not.

## The numbers

A section with that heading, always:

- Formula first, then the inputs, then the result. Every input maps to a tool result from this conversation or a section of a knowledge file.
- Computed with code (Bash, `python3`). When the run has no shell (a scheduled routine can have none), compute by hand and write each step. Division by zero is shown as "no conversions, undefined", not hidden.
- Base, downside and upside cases where the uncertainty would change the decision (few conversions, a provisional week, a learning period).
- Keep apart, each labelled: the value the platform claims (`metrics.conversions_value`), the return against the target, the company's own revenue, and all-channel CAC (all ad spend ÷ new customers). Never mix them without saying so.
- An account with no target: results and cost per result as plain figures. The value a platform claims never argues for budget on its own.

## Deliver

1. The verdict in two sentences: on plan or not, and where the next step goes.
2. The proposal table: campaign, current daily budget, proposed, the date to apply, the guardrail (the return or cost per result at which it stops), the rollback trigger.
3. The pacing table: campaign, plan, month to date, projected month end, difference.
4. The formulas used, as a short list.

## Limits

- A budget change is staged (`"stage": "true"`), one change per campaign, for staff to approve in the chat sidebar (guidelines › Safety); say the campaign, the old and the new amount. In a job or a scheduled routine nothing is staged and nothing is asked.
- The 20% step is a step size, not a reason to move. Fixed multiples and ratios never decide alone.
- No source line, no raw rows, no JSON.
