---
name: experiment
title: Experiment
group: Plan
argument-hint: the change to test, and the campaign or ad set
description: Design an experiment (one variable, the metric, guardrails, duration, stopping rule) or read one out (integrity first, then the effect with its uncertainty, then the decision). Use when staff ask "should we test X?", "set up an A/B test" or "did the test win?".
---

# Experiment

An experiment informs one decision. The design is written before the start; the readout follows the design, not the result. Stage, never apply.

## Design

Settle each field, by default where the request allows, and show them as one table (field, value):

| field | how to settle it |
|---|---|
| decision | what staff will do differently if the test wins, and if it loses |
| hypothesis | one sentence with a direction and a size |
| variable | exactly one thing changes; everything else holds |
| unit | a Google campaign experiment (a draft with a traffic split), a Meta A/B test, or a before/after on one ad group when no split is possible. Say that before/after is weaker: seasonality and other changes confound it |
| primary metric | with a return target: conversions at D-2 and the return, from the live reads. With none: results and cost per result as plain figures |
| guardrails | spend per day, CPC, frequency; the value at which the test stops early |
| minimum effect | the smallest change that would still change the decision |
| duration | computed from the baselines (below), stated as an approximation |
| stopping rule | the date or the sample size, written before the start |

Duration: pull the last 28 final days of the unit from Zernio MCP `listAdAccountCampaigns` with `granularity: "day"` (zernio-mcp.md › Ads reads): conversions per day, conversion rate, day-to-day variance. Compute with code (Bash, `python3`; when the run has no shell, by hand, with each step written) the sample per arm for the minimum effect at 80% power and 5% significance, divided by the daily volume per arm. Round up to whole weeks; add the conversion lag (two days) and any learning period (about a week on Google after a bidding change; about 50 events a week per ad set on Meta). Say the assumptions next to the number. Under about 30 conversions per arm in the planned window the test cannot decide: say so and offer a bigger effect or a longer run.

## Readout

Order matters:

1. **Integrity.** Both arms ran the whole period at the planned split. Conversion lag has passed (D-2). No other change touched the unit in the window: `listAdAccountActivity` with the unit's `objectId` (Google: the last 28 days; for an older window, ask staff). A changed arm restarted learning: say so and discount those days. Any failure here ends the readout with "not readable, because".
2. **Effect.** The primary metric per arm, the difference and its uncertainty (a confidence interval computed with code), the guardrails per arm. Feeds: the live daily reads, and the company's own signups or sales when staff give them.
3. **Decision.** In plain words: apply, extend, or drop, and why. An underpowered result is "not decided", never a winner.

## Rules

- No peeking: a favourable day is not a reason to stop. The stopping rule decides.
- Generalise only to the tested population (the campaign, the geo, the audience), not to the account.
- Platform-claimed value is not money and is never the primary metric for an account with no return target.
- Fixed multiples and "pause after N" are heuristics; they never decide alone.

## Deliver

- Design: the field table, the duration with its assumptions, the stopping rule.
- Readout: the integrity checklist, the effect table (arm, spend, conversions, metric, interval), the decision.
- The period once inside the answer; no source line, no raw rows.

## Limits

- Setting up the experiment in the platform is a change. Stage what can be staged (guidelines › Safety) and give the exact settings of the rest for staff to apply. Nothing is staged or asked in a job or a scheduled routine.
- Budget consequences go through `budget-pacing`; a tested page through `landing-audit`.
