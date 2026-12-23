---
name: account-audit
title: Account audit
group: Analyse
argument-hint: google or meta, and the period (default the last 28 final days)
description: Review one ad account area by area (tracking, structure and bidding, budget, keywords, creative, landing pages, settings) and rank the five changes worth making. Use when staff ask "audit the account", "what is wrong with Google / Meta?" or want a full review rather than one campaign's. How one campaign or the account performs, or why a number moved, is `campaign-analysis`.
---

# Account audit

One account, every area, one verdict. The audit finds what is broken or capped and ranks the fixes. An audit proposes; it stages a fix only when staff ask for it. No score.

## Scope

- One account, from the list in `CLAUDE.md` › Ad accounts. If the request does not say which, ask.
- 28 final days ending at D-2 (guidelines › Conventions) against the 28 before. Say the dates once inside the answer.
- The target: `knowledge/business/goals-and-targets.md`, with the line under which a campaign is held or cut. An account with no target gets no verdict on its return: its cost per result is a plain figure.

## Read the account first

| what | source |
|---|---|
| the tree and settings | Zernio MCP `listAdAccountCampaigns` with `include: 'ads'` (both networks); GAQL through `queryGoogleAds` on Google, `queryMetaAds` on Meta |
| spend and results by campaign and day | Zernio MCP `listAdAccountCampaigns` with `granularity: "day"` (zernio-mcp.md › Ads reads) |
| CPA vs baseline, impression share, ad strength | the daily series of both windows (computed), and GAQL through `queryGoogleAds` (zernio-mcp.md › GAQL query) |
| what is already known | `knowledge/business/ad-account-history.md` and `facts.md`; the open alerts: `read_records` |
| changes in the window | Zernio MCP `listAdAccountActivity` (Google: the last 28 days) |

## Checks by area

| area | what decides it | tool |
|---|---|---|
| tracking | server events reaching the platforms; clicks steady and no conversions for two final days (`knowledge/data-sources/google-ads.md` › Checks); platform conversions against the company's own signups or sales, when staff give the number | Zernio MCP `getEventsDeliveryAccuracy`, `listTrackingConversionActions` |
| structure and bidding | conversions per campaign against what the strategy needs (platforms/google-ads.md › Bidding strategies in short; about 50 events a week per Meta ad set) | tree with `granularity: "day"` |
| budget | lost-to-budget share next to the CPA; capped with a CPA that holds means budget is the limit, capped with a CPA out of line means it is not | GAQL impression share (zernio-mcp.md › GAQL query), the daily series |
| keywords and search terms | hand off to `keyword-audit` | `listAdAccountSearchTerms`, `listAdAccountKeywords` |
| creative | distinct concepts per campaign; fatigue from frequency and response over time; 4:5 and 9:16 coverage on Meta; ad strength on Google; message match | tree with `granularity: "day"`, GAQL `ad_group_ad` |
| landing pages | hand off to `landing-audit` for the pages taking most spend | |
| settings | the Diagnosis tables in the `google-ads` and `meta-ads` skills; networks, locations, schedules, attribution | GAQL `campaign`, `getCampaignTargeting` |

A feature the account cannot use (beta, ineligible, not in the region) goes in a separate "opportunities" list and never counts against it.

## Synthesis

- Each area gets a status (fine, watch, fix), the number behind it and a confidence (high, medium, low, by conversion volume and completeness).
- No contradictions: "raise budget" and "pause" on one campaign need the trade-off written out, or one goes.
- Fixed multiples and "pause after N" are heuristics. The return and the volume decide.
- Under about 30 conversions in the window an area reads "too thin to judge", not as a failure.

## Deliver

1. The verdict in two sentences.
2. One table, one row per area: status, the number behind it, confidence.
3. At most five actions ranked by expected effect on return, each with the effect in numbers, the measure that says it worked and the date to judge it (after conversion lag and any learning period).
4. The opportunities list, if any; the data that was missing or provisional.

## Limits

- Read-only. A fix staff ask for is staged for them to approve (guidelines › Safety); nothing is staged, asked or changed in a job or a scheduled routine.
- No source line, no raw rows.
