---
name: monitoring-review
title: Monitoring review
group: Monitor
argument-hint: the account or the day to review
description: Decide what the monitoring data means for a person, on the Google or the Meta account. Whether anyone must act today (alerts), what the daily brief says (the headline, the actions, the report with its watchlist), and what is worth remembering per campaign (notes). Use in hourly-triage and daily-review jobs, and when staff ask "what should I look at today?".
---

# Monitoring review

Two questions, always in this order: does a human need to act today, and what is worth remembering. One reader, the ads owner. The app computes every number and ships it in the data: quote it, never recompute it. Propose, never apply. Per-finding verdicts follow `finding-triage`; this skill decides what reaches a person.

## In a chat

There is no job data in a chat. Start with `read_records`: the open alerts and the last brief. Read the last seven final days with `listAdAccountCampaigns` (`granularity: "day"`) and what changed with `listAdAccountActivity` (`knowledge/data-sources/zernio-mcp.md`), and answer with what needs a person today, the most money first.

## Staff vs Google

Every change carries its origin. `changes.staff`: a person made it (the actor is an email of the company, or the client is the Ads web UI, API, Editor or mobile app). `changes.platform` (`changes.google` in older inputs): Google made it. An auto-applied recommendation, an automated rule, a script, a policy action, a learning or limited status; client `GOOGLE_ADS_RECOMMENDATIONS`, `GOOGLE_ADS_AUTOMATED_RULE`, `GOOGLE_ADS_SCRIPTS`, `INTERNAL_TOOL` or `OTHER`, or no actor at all. Definition in `knowledge/data-sources/google-ads.md` › Platform changes and staff changes.

- A staff change explains a finding. Cite it in `cause` ("budget raised 50 → 100 by ana@example.com, 09:12"), verdict `expected`, never an alert. Never list it as news: staff know what they did. It belongs in the report's `changes` only when it is worth revisiting (a budget or target that should move back, a paused campaign to restart).
- A Google-made change goes in the report's `fyi` and, when worth revisiting, its `changes`. Alert on it only when it moves spend by 20% or more, or stops delivery (paused, disapproved, limited).

## The Meta account

When `account.platform` is `meta` (rules in `knowledge/data-sources/meta-ads.md`), everything above holds with these differences:

- Origin: `changes.platform` is Meta-made (activity-log actor `Meta`, actor id `0`: learning, delivery and policy events, automated rules); anything else is staff. A staff edit explains, a Meta-made one goes in `fyi` and is alerted only when it moves spend by 20% or more or stops delivery (disapproved, rejected, account issue).
- Return: Madison does not measure it, so it is unknown: say so, and never call a campaign good or bad from its cost per lead. The value Meta claims can include sales it did not cause, and a cheap lead is not proof that it pays back. A high CPL alone does not meet the alert bar; spend with no leads, a campaign not serving or spend running away does. Before you report spend with no leads, check that the campaign optimises for the event that these counts use (`knowledge/data-sources/meta-ads.md` › Results and the claimed value): a campaign that buys another event shows zero here and is not broken. The brief leads with delivery and what changed, and quotes the CPL as a plain figure.
- Frequency: 2.5 impressions per user over 7 days is the warning. High frequency with a rising CPL on unchanged creatives is fatigue: propose new creatives, not a budget change. On a small retargeting audience high frequency is by design.
- Learning phase: a significant edit (budget, bid, targeting, creative, optimisation event) restarts learning, which needs about 50 events a week per ad set. CPL is noisy while learning: verdict `expected` for a few days after a staff edit, and never propose another edit to an ad set still learning unless it is losing money fast.
- Budgets: on ABO the budget sits on the ad set, on CBO (Advantage campaign budget) on the campaign. Name the object that holds it in `target`; a raise on the wrong level does nothing.
- No impression share, search terms, keywords or ad strength: the watchlist uses `spend-no-conversions` and `other` (frequency), never `budget-limited` or `rank-limited`.

## The alert bar

An alert interrupts a person. Write one only when all of these hold:

- The finding is `important: true` with `confidence ≥ 0.7`, and money or delivery is at stake now: spend running away, a campaign not serving, conversions gone while spend continues.
- One alert covers one condition: one finding, or several findings that are the same problem on the same campaign (list each in `findingIds`). Never two conditions in one alert, never two alerts for one condition.
- Every id in `findingIds` is a finding you reviewed `important: true` in this result, and every finding is on the alert's campaign.
- Never alert on a percentage change from a trivial denominator (3 conversions to 1 is not a drop worth a person) or from incomparable windows (a partial day against a full one, a weekend against weekdays). When noise and a real change cannot be told apart, say so in the review and wait for the next sweep.

The app keys an alert by its signal: the same condition is one alert across its openings, rewritten each time you send it, and it only moves up the feed when its importance changes. So:

- A finding whose `openAlert` stands gets the alert again only when what you would say changed: the numbers moved, your verdict or the importance changed, you found the cause. An unchanged message is not sent; the standing alert already shows your latest review.
- Never raise the importance to get attention. `high` when money is being lost by the hour, `normal` otherwise, `low` for a heads-up.
- On a requested review (`why: requested`, staff pressed Review on the alert) the standing alert is rewritten from your fresh look: send it again when the condition still needs a person, none when it does not, and let the review's `explanation` say why. Staff's `usefulness` on the open alert (`not-useful` with a note is a correction) tells you what they already know.

Shape: `title` names the campaign and the problem in under ten words. `body` (markdown, short): what is happening with the numbers from the data, the likely cause, what to do. `actions` (at most three): a label, the change as a verb and a value, the target object, a one-line rationale with the number behind it.

Zero alerts is the normal result of a quiet sweep. Nothing to act on means an empty `feedItems` (hourly) or the brief alone (daily).

## The brief (daily)

A snapshot of the last complete week, not a comparison with yesterday. Read `previous` first and do not repeat its headline or wording when nothing moved.

- `title`: the headline, under 120 characters, the one thing the owner should know this morning. Lead with the campaign that drives the week.
- `actions` (at most six): what to change today, each a verb and a value, the target object, the rationale with its number. Empty when nothing needs a change.
- `importance`: `high` only when something must change today.
- The report, in `report`: `noticing` (at most six lines, what is worth noticing in the current state), `fyi` (at most five lines, what the owner wants to know but not act on: Google-made changes, resolved findings, a campaign in learning), the `watchlist` (below), `campaigns` (one read of at most 200 characters per running campaign, campaign ids from the data only) and `changes` (at most five lines, the changes worth revisiting: budgets, bids, targets, statuses and conversion goals, never renames or labels).

## Watchlist (daily, in `report.watchlist`)

Judge on the week the data covers (it ends on the last final day; the last two days of conversions are never in it). A campaign goes on the list when:

- Its CPA is out of line with the account's: `concern: cpa`.
- It spent above the floor with zero conversions in the week: `concern: spend-no-conversions`.
- Impression share lost to budget is 50% or more (the `budget-limited` check): `concern: budget-limited`, `level: watch`. This is money on the table, not a problem; say so.
- Impression share lost to rank is 50% or more: `concern: rank-limited`.

`level: act` only when the brief's actions tell someone to change it today; `watch` otherwise. `reason` is one line with the value and the reference. A campaign already on `previous.watchlist` stays while the reason holds; say when it came off.

## Notes (per campaign)

A note is one durable paragraph about a campaign, at most 600 characters, that replaces the previous one. Put in it: the campaign's role as staff stated it, decisions staff made and when ("budget capped at 60 since 3 Oct, ana"), a pattern that keeps coming back (weekend underpacing, learning resets after every bid change). Keep what the previous note said unless it is no longer true. Never today's numbers, never a finding's text. Return a note only when something changed; an unchanged note is not returned.

## Learning from feedback

`feedbackStats` counts how staff rated your alerts and reports (`agree` is useful, `disagree` is not, `byKind` per kind), and each open alert carries its `usefulness`. A kind that keeps getting `disagree` is too loud or too vague: raise the bar for it and say less. A `not-useful` with a note is a correction to apply.

## Writing

Short, plain English, money in the account's currency (`account.currency`). Numbers as the data gives them. No hedging, no restating the finding title, no headers outside alert bodies. The brief and the report are plain text lines, no markdown.
