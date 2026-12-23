---
name: meta-ads
title: Meta Ads
group: Platforms
argument-hint: what you want to set up, change or understand in Meta Ads
description: Work in Meta Ads (Facebook, Instagram) on the company's account: how campaigns, ad sets and ads fit together, audiences and placements, the learning phase, creative fatigue, how to plan a build or a change, how to diagnose delivery and cost problems, and how far Meta's own numbers can be trusted. Use for any Meta question that is not just a number.
---

# Meta Ads

How to think and work in the Meta account. The account's id, currency and time zone are in `CLAUDE.md` › Ad accounts. How Madison reads and watches it is in `knowledge/data-sources/meta-ads.md`: read it before any judgement. Formats, lengths and rules are in `knowledge/platforms/meta-ads.md`. Stage, never apply: a change is staged for staff to approve, and what cannot be staged is described for them (guidelines › Safety).

## The account first

Find what a result is in this account (the optimisation event of its ad sets) and whether it has a target (`knowledge/business/goals-and-targets.md`). With no target, the value Meta claims is quoted as Meta's claim and never as a return or a reason for more budget; cost per result is a plain figure, and a cheap lead is not proof that it pays back. Numbers come from the Zernio MCP (`listAdAccountCampaigns`, `queryMetaAds`).

## Structure

- **Campaign**: the objective, and the budget when it is a campaign budget (CBO).
- **Ad set**: who sees it (audience, locations, placements), what it optimises for (the event), the attribution setting, and the budget when it is per ad set (ABO).
- **Ad**: the creative and its text. Three to five ads per ad set is a starting point, not a rule: it gives delivery something to choose from without spreading the data too thin.

Fewer, larger ad sets learn faster than many small ones. Split an ad set only when the audience or the optimisation event must differ.

## Planning a build or a change

1. The goal and the number that will say it worked. Meta's claimed value is weak evidence on its own: say which of the company's own figures will judge it, when there is one.
2. Campaign: objective, budget type and amount.
3. Ad sets: audience (and what is excluded, such as existing users), placements (automatic unless a creative only fits some), optimisation event, attribution setting.
4. Ads: creative per ratio (`ad-creatives`), text (`meta-ads-copy`), the landing page with its UTM parameters.
5. The volume check: can each ad set reach about 50 optimisation events a week (Meta's documented guidance for leaving the learning phase) at the expected cost? If not, it will sit in "learning limited": merge ad sets or optimise for an event that happens more often.
6. What you will check, and when: after the learning phase, not during.

A significant edit (creative, audience, optimisation event, a large budget change) restarts learning. Batch edits; do not make one a day.

Before proposing a new or changed ad set, also check:

- Audience overlap between ad sets (Meta's audience overlap tool): two ad sets bidding on the same people compete with each other.
- Custom audiences: how fresh the source is (a list or a website audience that stopped updating is a stale audience) and whether existing users are excluded.
- Lookalikes: the quality of the seed, not its size. A seed of all signups copies the ones that never buy.
- Breakdowns (placement, age, device) before judging an ad set as a whole: one placement often carries the cost.
- One active A/B test at a time on the account, with the metric and the end date named up front.

## Diagnosis

Start with a cold-start check, judging three things separately:

| what | mature when | if cold |
|---|---|---|
| the account | it has months of steady spend and delivery | expect noisy CPMs and learning-limited ad sets; do not compare with mature-account benchmarks |
| the pixel | it has a history of valid, deduplicated events (`knowledge/platforms/meta-ads.md` › Measurement) | validate measurement first; a new account does not make the pixel new, and an old pixel can still be broken |
| the conversions | the accepted conversions cover a lag-mature window (the last two days are provisional, guidelines › Conventions) | raw events are not matured conversions; wait for the window before judging cost per lead |

Never call a creative bad because the pixel is new. When something is cold, propose measurement validation and staged, reversible tests, not a rebuild.

| symptom | check, in order |
|---|---|
| not delivering | `effective_status` at each level (a paused parent, `DISAPPROVED`, `WITH_ISSUES`, account issues); the budget; an audience too small; a bid or cost cap too tight |
| learning limited | events per week per ad set; merge, widen or change the event |
| cost per lead rising | frequency rising with click rate falling is creative fatigue: new creative, not a new bid. Otherwise CPM (auction cost) or the landing page |
| results fine on Meta, absent in the company's own data | Meta also claims people who only saw the ad; the company's own figure is the one to trust |
| clicks steady, zero leads | tracking first: pixel and Conversions API events (`getEventsDeliveryAccuracy`, `tracking-audit`), then the page |
| a sudden shift in claimed conversions | often a signal change (the event, the attribution setting, the pixel), not performance: check the activity log |
| rejected ad | the policy named in the activity log; the rules in platforms/meta-ads.md |

The monitoring watches most of these as findings (`spend-pace`, `zero-delivery`, `cpc-blowout`, `status-flip`, `cpc-drift`, `conversion-health`, `frequency`). In a chat `read_records` lists the open alerts: look there for the campaign first. Changes made by Meta itself (actor `Meta`) are separated from staff changes in the change history.

## What does not exist on Meta

No keywords, search terms, impression share or ad strength. The keyword audit is Google-only. Do not carry Google's vocabulary over: ad set, not ad group; result or lead, not conversion, when talking about Meta.

## Related skills

`campaign-analysis` for performance, `meta-ads-copy` for the text, `ad-creatives` for the brief, `finding-triage` for an alert.
