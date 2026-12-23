---
name: campaign-analysis
title: Campaign analysis
group: Analyse
argument-hint: the campaign or account and the period
description: Analyse how a campaign, an ad group or a whole ad account is doing and what to change: spend, conversions, cost and return against the target, impression share, search terms, changes made, on Google or Meta. Use when staff ask "how is campaign X doing?", "why did CPA go up?", "where is the money going?", "what should we change?" or want a performance review outside the weekly one. A full area-by-area review of an account (tracking, structure, settings) is `account-audit`; the Monday review is `weekly-review`.
---

# Campaign analysis

The answer is a verdict with the numbers that decide it and the change you would make. Not a report of every metric. Propose, never apply.

## Scope

Settle three things, by default rather than by question when the request allows:

- **What**: one campaign, a set, or the account. A campaign named loosely is matched with `listAdAccountCampaigns` and `search`; if two match, ask.
- **When**: default the last 7 final days (ending two days back, because conversions arrive late) against the 28 days before. Say the dates.
- **Against what**: the target in `knowledge/business/goals-and-targets.md`. An account with a return target is judged on the return. An account with none is not: its cost per result is a plain figure, and the value the platform claims is not a return.
- A "pause the worst ads" (or keywords, or campaigns) request that gives no lag, sample size, spend or recent changes gets a read-only diagnosis: what the numbers say so far and what would settle it, not a pause list.

## Where the numbers come from

Use the routing table (`knowledge/data-sources/INDEX.md`); these are the usual four calls:

| question | source |
|---|---|
| spend, clicks, conversions, CPC, CPA by day and campaign | Zernio MCP `listAdAccountCampaigns` with `granularity: "day"` (zernio-mcp.md › Ads reads) |
| CPA against target, 7-day windows, trend | the same daily series: compute the windows (Bash, `python3`; when the run has no shell, by hand, with each step written) |
| impression share, lost to budget, lost to rank (Google search) | Zernio MCP `queryGoogleAds` (zernio-mcp.md › GAQL query) |
| what was changed and by whom in the period | Zernio MCP `listAdAccountActivity` (Google: the last 28 days) |

Then only if the first pass points there: search terms (`listAdAccountSearchTerms`), the ad tree for ad-level numbers (`listAdAccountCampaigns` with `include: 'ads'`), and what the company recorded about the campaign (`knowledge/business/ad-account-history.md`, `facts.md`). `read_records` gives the open alerts; the staff notes are in the app, and no tool reads them.

## Reading it

Work down this list and stop at the first level that explains the movement:

1. **Is it real?** Fewer than about 30 conversions in the window, or the last two days included, is noise: say the numbers are too thin and what window would settle it.
2. **Volume or efficiency?** Split a CPA or return change into its parts: CPC (what a click costs), conversion rate (what a click is worth), and on Google the value per conversion. One of them moved; name it.
3. **What changed before it moved?** A budget, bid strategy, target, keyword or ad change in the days before, by staff or by the platform. A bidding or large budget change means a learning period: judge after it.
4. **Is it capped?** High lost-to-budget share with a CPA that holds against the company's target: budget is the limit. High lost-to-rank: bids or quality are. Neither with low volume: the keywords are too narrow.
5. **Where does the spend go?** The top search terms or ads by cost. A few terms taking most of the spend without converting is waste (`keyword-audit` judges it).
6. **Is tracking intact?** Clicks steady and conversions at zero for two final days is a tracking question before it is a performance one (`conversion-health`; `tracking-audit` follows the chain).

Compare like with like: the same weekdays, final days only, one currency. Never set Meta's leads next to Google's conversions as if they were the same thing.

- Judge a budget move on the margin: extra spend ÷ extra conversions (or extra value), not the average CPA or ROAS. Take budget from the campaign with the weakest marginal return, which is not always the one with the worst average.
- Before proposing a pause or a cut, ask what else explains the number (lag, a change, a thin sample) and what the campaign carries that attribution does not show (searches it seeds, a market it opens). Say it in the answer.
- When the stated goal and what is tracked differ, say so: a campaign bought for signups that are mostly worth little is judged on their value, not on their count (`knowledge/business/goals-and-targets.md`).
- Platform ROAS and MER answer different questions. ROAS is the platform's attributed value over its own spend; MER is business revenue over all ad spend. Never set one next to the other as if they agreed.
- Say which event the judgement rests on. An early step (a signup, an add to cart) is cheap and can mislead; a sale is the fair measure but arrives late. Say how mature the number is.
- A thin campaign (one or two sales a week) is judged on its whole history, not on 30 days. Two different reasons to stop a market: the economics fail (the cost per sale is several times the best market's) or the volume fails (a sale or two a month); name which.
- Before reading a column across a date, check whether the campaign changed the conversion it bids on (`knowledge/data-sources/google-ads.md` › Reading the conversions column). Check the live status before framing a decision as pending: it may already have been made.
- Has this been tried? `knowledge/business/ad-account-history.md` records the bidding, brand and format tests with their results. Cite it instead of proposing the same test again.

## The answer

1. The verdict in one or two sentences: what is happening and whether it needs a change.
2. A table: the metric that decides it and the two or three behind it, this period against the baseline.
3. A chart when the story is a trend (`render_chart`, the charts skill): one metric, or two with a second axis.
4. What to change, as at most three proposals, each with the number behind it and what you expect it to do. "Nothing, and why" is a valid answer.
   Keep observation (what the data shows), diagnosis (what you infer, with how sure you are) and recommendation apart, so a guess never reads like a measurement.
5. The dates the numbers cover, and any caveat that changes the reading. No source line (guidelines › Shape of an answer).

An account with a return target shows, next to CPA, the value per conversion, the return and ROAS (guidelines › Conventions).

## After

If the analysis taught something durable about a campaign (what it is for, a quirk in its tracking, a decision staff made about it), record it: the campaign's facts in `knowledge/business/facts.md`, a data quirk in the matching data-source file.
