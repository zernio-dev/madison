---
name: google-ads
title: Google Ads
group: Platforms
argument-hint: what you want to set up, change or understand in Google Ads
description: Work in the company's Google Ads account: how campaigns, ad groups, keywords, assets and bidding fit together, how to plan a build or a change, how to diagnose delivery, cost and quality problems, and how to read the account through GAQL. Use for any Google Ads question that is not just a number: "how should we structure this?", "why is this campaign not spending?", "should we switch bidding?", "what does this status mean?".
---

# Google Ads

How to think and work in the Google account. The account's id, currency and time zone are in `CLAUDE.md` › Ad accounts; how Madison watches it (checks, change history) is in `knowledge/data-sources/google-ads.md`; formats, limits and editorial rules in `knowledge/platforms/google-ads.md`; targets in `knowledge/business/goals-and-targets.md`. Stage, never apply: a change is staged for staff to approve, and what cannot be staged is described for them (guidelines › Safety).

## The account first

Read the current campaigns with `listAdAccountCampaigns` before you describe the account's structure: do not describe it from memory. Find which conversion action each campaign bids on, and judge by the metric in goals-and-targets.md, with CPA next to it. Conversions are final two days back.

## Structure

- **Campaign**: one budget, one bidding strategy, one set of locations (and, on types that still take them, languages), one goal. Split campaigns when one of those must differ, not to organise keywords.
- **Ad group**: one intent, answered by one ad and one landing page. If two keywords would want different headlines, they are two ad groups.
- **Keywords**: 5 to 15 per ad group. Match types in platforms/google-ads.md › Keywords.
- **Ads**: one or two responsive search ads per ad group (`google-ads-headlines`), plus sitelinks and callouts at campaign or account level.
- **Negatives**: shared lists for what never fits (the irrelevant search words in `icp.md`), campaign and ad group negatives for routing between ad groups.

Naming in the account follows patterns already in use (for example `<theme> - <region>`); read the existing names and follow them.

## Planning a build or a change

Lay out, in this order, so staff can build it or approve you doing it:

1. The goal and the number that will say it worked.
2. Campaign settings: type, locations and the location option (presence, not presence or interest, unless asked), budget per day, bidding strategy and target, networks (search partners and display off for a search campaign unless asked). Languages only on campaign types that still take them: as of September 2026 the Google Ads API no longer supports manual language targeting (`CampaignCriterion.language`) for Search or the Search part of Performance Max, so never propose a language setting there; Google reads the language from the query.
3. Ad groups, each with its keywords and match types, its ad, its landing page.
4. Negatives and which level they sit at.
5. Tracking: the conversion action the campaign optimises for (read it live: zernio-mcp.md › GAQL query), and the final URL parameters if any.
6. The budget it needs: expected clicks × CPC from the keyword planner or the account's own history, and how long until there is enough data to judge (about 30 conversions, which is Google's own guidance for judging Smart Bidding, as of November 2026).
7. What you will check after a week and after the learning period.

A change to bidding strategy or target restarts learning for roughly a week; a large budget change can too ("about 20%" is a common rule of thumb, not in Google's pages). The week is a rule of thumb: Google's own guidance (as of November 2026) is that the bidder needs one to two conversion cycles (the typical time from click to conversion) to reach a new target. Batch such changes and do not stack a second one before the first is readable; never change bidding while a budget, conversion goal or targeting change is still being read. Where a bid simulator or a campaign experiment exists, propose that before a live change. Before proposing to remove or disable a setting, check that the API or the UI allows the change: some objects are immutable after creation and can only be replaced.

Before any of it, read what the account already tried: `knowledge/business/ad-account-history.md`. Rules that hold in most accounts:

- A new campaign is funded with new budget or by an explicit decision to take it from a named campaign; say which. Do not split a market into country campaigns that cannot each reach about 30 conversions a month; keep apart only what differs severalfold in cost per sale.
- Regions need campaigns, not ad groups. One network or one intent per ad group, so the headline matches the search.
- A bidding change goes to a subset with a control left alone, without a budget change in the same week. A target (CPA or ROAS) is never set on the day the campaign's conversion changes, and starts at the level the campaign already delivers.
- Every shared negative list attached to the new campaign is checked against its keywords before publishing.
- A final URL is changed only to a page that returns 200 with the expected title, checked at the final address after redirects.
- Pause, do not remove: a removed keyword or ad loses its history.

## Diagnosis

| symptom | check, in order |
|---|---|
| not spending | status and `primary_status` with its reasons; billing; ad or keyword disapproval; a target ROAS or CPA set too tight; bids below first page; a tiny audience or location |
| spending, no conversions | is tracking intact (`tracking-audit`); the search terms it is matching; the landing page loading and matching the ad |
| CPA or return worse | split into CPC, conversion rate and value per conversion; the change history for the days before; search terms drifting broad; a competitor entering (impression share lost to rank) |
| limited by budget | lost-to-budget share: raise the budget only if the CPA holds against the company's target; otherwise tighten the target instead |
| low impression share, lost to rank | quality (expected click rate, ad relevance, landing page experience: `ad_group_criterion.quality_info` through GAQL), then bids |
| ad strength poor | fewer than 8 to 10 distinct headlines, keywords missing from headlines, pins. A completeness score, not a result |
| disapproved or limited | `ad_group_ad.policy_summary` topics; the editorial rules in platforms/google-ads.md |

Account checks, when a campaign's numbers do not add up:

- Location option: "presence" against "presence or interest". With interest included, a campaign can spend most of its money in countries it was not made for. Check the option before the keywords.
- Search partners and Display expansion on a search campaign: off unless asked.
- Conversion counting: the same customer action counted by two primary actions, the conversion window, primary against secondary goals (only primary goals feed the bidder).
- Enhanced conversions and consent mode for EEA traffic: without them part of the conversions never reaches Google and the bidder sees less than happened.
- Performance Max: final URL expansion and automatically created assets are settings the company owns; left on, they can send traffic to pages nobody chose. While PMax runs, check its negative lists and its overlap with the Search campaigns: terms it takes show up as their lost volume.
- A portfolio bidding strategy only groups campaigns whose goals agree; one campaign with a different conversion action or target distorts the rest.

- The conversions column: what it counts depends on what the campaign bids on, and it is not recomputed after a goal change. Read `knowledge/data-sources/google-ads.md` › Reading the conversions column before comparing periods or campaigns.
- A budget edit refused as "part of a Google Ads experiment" comes from an old experiment link. Find the experiment with GAQL and say which one it is.

The monitoring already watches most of these as findings (`finding-triage`). In a chat `read_records` lists the open alerts: look there for the campaign first.

## Reading the account

`queryGoogleAds` runs read-only GAQL (zernio-mcp.md › GAQL query). Resource per question: `campaign` and `ad_group` for settings and metrics, `ad_group_ad` for ads, strength and policy, `keyword_view` for keywords, `search_term_view` for search terms, `campaign_criterion` for targeting and negatives, `asset` and `campaign_asset` for sitelinks and callouts, `change_event` for raw changes (the last 28 days; older ones are in the app). Money is in micros. Add `segments.date` to a metrics query only when you need days; it multiplies rows.

Audiences (user lists): `listAdAccountAudiences` lists them, so filter it by `type` and never call `getAudience` once per list; for many lists, or for fields the list does not carry, run GAQL on `user_list`. A change is staged (`updateAudience` with `stage: "true"`), and only for a list with a Zernio `id`. Zernio changes the rules of website and combined lists only. A list made outside Zernio cannot be renamed or deleted from here: describe the change for staff.

Google's own recommendations (`listAdAccountRecommendations`) are suggestions that favour more spend: judge each against the return, never pass one on as advice.

## Related skills

`campaign-analysis` for how something is performing, `keyword-research` and `keyword-audit` for keywords, `google-ads-headlines` for the ad, `finding-triage` for an alert.
