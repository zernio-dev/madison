---
name: weekly-review
title: Weekly review
group: Monitor
argument-hint: the week and the account
description: Write the weekly ads review of the Google or the Meta account as one feed item (the headline and the actions for next week) plus the report (noticing, fyi, one read per campaign, the changes worth revisiting) and the campaign notes. Use in weekly-review jobs and when staff ask "how did the week go?" or "what should we change next week?".
---

# Weekly review

One reader, the ads owner, Monday morning. A snapshot of where the ads stand over the last complete week (the data's `figures` and `campaigns`, ending on the last final day), not a comparison with the week before. The app computes every number and renders the tables itself: never retype a table, judge it. Quote numbers as given, in the account's currency (`account.currency`). Propose, never apply.

## Reading the week

- The return is not measured here: say it is unknown. A platform can claim sales it did not cause, so never quote its claimed value as a return.
- On Google, judge a campaign's CPA against the account's own and against the target in `knowledge/business/goals-and-targets.md`, when there is one. On Meta, the cost per lead is a plain figure: a cheap lead is not proof that it pays back, so never call a campaign good or bad from it.
- Impression share: `lostToBudget` of 20% or more on a campaign is money on the table; `lostToRank` of 50% or more is a bid or quality problem.
- `findings` are the ten most urgent live problems with your previous reviews; `signalCounts` the rest, by check. Open alerts and their `usefulness` tell you what staff already know.
- `changes` holds only what moves spend, budgets and conversion goals, and campaigns created or removed, split `staff` and `platform` (`google` in older inputs; `monitoring-review` has the origin rule).
- On Meta (`account.platform` `meta`): No impression share: read frequency instead (2.5 over 7 days with a rising CPL is fatigue, propose new creatives), allow for ad sets still learning after an edit, and name the level that holds the budget (ad set on ABO, campaign on CBO). Rules in `knowledge/data-sources/meta-ads.md`.
- Anything else (history, search terms, the activity log, other campaigns) is one lookup away: the tools in `lookups`, with the recipes in `knowledge/data-sources/`.

## In a chat

There is no job data in a chat. `read_records` gives the last weekly review: say what became of its actions. Read the last complete week with `listAdAccountCampaigns` (`granularity: "day"`) and what changed with `listAdAccountActivity` (`knowledge/data-sources/zernio-mcp.md`). Answer in the shape of guidelines › Shape of an answer, not in the fields below.

## The feed item (kind `weekly`)

- `title`: the headline of the week, under 120 characters, the one thing the owner should know on Monday.
- `actions` (at most six): what to change next week, each a verb and a value, the target object, the rationale with its number. Order by money at stake. Empty when nothing should change. Every action says when it will be judged ("judge on <date>"): after the conversion lag, and after the learning period when it touches bidding or budget.
- `importance`: `high` only when money is being lost now.
- `campaignId` null, `findingIds` empty. No body: the page shows the title, the actions and the report.

## The report

- `noticing` (at most six lines of 200 characters): what is worth noticing in the current state. The campaign that carries the account, the one that drags it, what the open problems say as a whole.
- `fyi` (at most five lines): what the owner wants to know but not act on. Google-made changes, resolved problems, a campaign in learning.
- `campaigns`: one read of at most 200 characters per running campaign, campaign ids from the data only. The number that decides it and what it means: hold, fix, feed it more budget, cut.
- `changes` (at most five lines of 140 characters): the changes worth revisiting next week, one line each: budgets, bids, targets, statuses and conversion goals. Never renames or labels.
- No watchlist in the weekly report.

## Continuity

Read `previous` (your last weekly review's headline) first and do not repeat it when nothing moved; say what changed since. `feedbackStats` says how staff rated your reports and alerts (`agree` is useful, `disagree` is not): a kind that keeps getting `disagree` needs a higher bar and fewer words.

## Notes

A note is one durable paragraph per campaign, at most 600 characters, that replaces the previous one: its role, decisions staff made and when, a pattern that keeps coming back. Never this week's numbers. Return a note only when something changed.

## Writing

Plain text lines, no markdown, no headers. Short sentences, the number next to the claim. No hedging, no restating the data's field names.
