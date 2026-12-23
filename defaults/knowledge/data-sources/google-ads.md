---
title: The Google Ads account: how Madison reads and watches it
description: How to read the Google Ads conversions column, where the change history comes from, the checks with their default thresholds, and what Google changes by itself.
updated: 2026-12-14
---

# Google Ads: reading the account, changes, checks

The account's id, currency and time zone are in `CLAUDE.md` › Ad accounts. What staff learned about it is in `knowledge/business/ad-account-history.md`.

## Reading the conversions column

- `metrics.conversions` counts only the actions the campaign bids on. `metrics.all_conversions` counts every action, secondary ones too. Always segment by `segments.conversion_action_name`.
- A zero in `conversions` does not mean that a tag is broken: the action may not be one the campaign bids on. Segment by action to see.
- The column is not computed again when a campaign's goal changes. A period that spans a switch shows the old action up to the switch and the new one after it. The two parts cannot be compared.
- `segments.date` is the day of the click, not of the conversion.
- `change_event` does not log a goal change. Date a switch from the daily series by action.
- An ad serves only when its campaign, ad group and ad are all enabled.

Read which action each campaign bids on live, with GAQL on `conversion_action` and `campaign_conversion_goal` (zernio-mcp.md › GAQL query).

## Shared negative keyword lists

Read them live (`shared_set`, `shared_criterion`, `campaign_shared_set`) before you judge a block or propose a negative. Record in `knowledge/business/ad-account-history.md` what a list is for and which campaigns must never have it.

## Change history

Madison keeps the changes of the account, and staff see them in the app. An hourly read of Google's `change_event` fills that list. You read the last 28 days live with `listAdAccountActivity` (zernio-mcp.md › Ads reads). Google's read misses some kinds of change: conversion actions, shared negative lists, account goals, access. When staff say that such a change is not showing, say so in one line: Google Ads shows it on its page Change history.

## Sweeps

| kind | reads |
|---|---|
| hourly | campaigns (status, budget, bidding), today's cost and impressions by hour, the same weekday in earlier weeks, new changes |
| daily | campaigns with delivery, results per campaign, impression share, ad strength and policy status, frequency |
| weekly | search terms, campaign and shared negative keywords |

The company sets the times in `madison.yaml`, which you cannot read. The app's health card shows when each sweep ran.

## Checks

These are the defaults. Money is in the account's currency. The company can change each one in `madison.yaml`, which you cannot read. So say "the default is" when you quote one, and use the threshold in a finding's evidence when it has one.

| check | when it opens |
|---|---|
| `spend-pace` | spend so far today against the same weekday: 1.6 times or more, or 0.4 times or less. Critical at 2.2 times, or at twice the daily budget. Quiet for 3 days after a budget change |
| `cpc-blowout` | the last complete hour cost 5 times the campaign's usual CPC or more, after the hour spent 100 and 20% of the daily budget |
| `zero-delivery` | an enabled campaign with no impressions for 3 hours when the usual is some |
| `status-flip` | the status or its reasons changed; disapproved or suspended is critical |
| `cpc-drift` | yesterday's CPC at 2 times the 28 days before; critical at 3 times; needs 50 of spend |
| `conversion-health` | usual clicks and no conversions for 2 final days |
| `budget-limited` | 50% or more of impression share lost to budget; stays open down to 40% |
| `frequency` | more than 3.0 impressions per user in 7 days (Display, Video, Demand Gen) |
| `search-term-waste` | a search term with 50 of spend in 28 days and no conversions |
| `term-cpc-outlier` | a search term at 5 times its campaign's CPC and 40 a click or more, with 20 of spend in 7 days |
| `keyword-waste` | a campaign whose keywords spent over 50 with no conversions |
| `negative-conflict` | a negative keyword that blocks one of the account's own keywords |
| `off-brand` | a keyword or a search with a word of "Irrelevant search words" in `knowledge/business/icp.md`, and no conversions |

A `condition` closes when its check no longer finds it. An `event` closes after 7 days, or when staff acknowledge it.

## Platform changes and staff changes

A staff change explains a finding and is context. A change that Google made is news: it goes in the report, and it is an alert only when it moves spend by 20% or more or stops delivery.

- **Staff:** the actor is an email of the company, or the client is `GOOGLE_ADS_WEB_CLIENT`, `GOOGLE_ADS_API`, `GOOGLE_ADS_EDITOR` or `GOOGLE_ADS_MOBILE_APP`.
- **Google:** an auto-applied recommendation, an automated rule, a script, a policy action, a learning status. The client is `GOOGLE_ADS_RECOMMENDATIONS`, `GOOGLE_ADS_AUTOMATED_RULE`, `GOOGLE_ADS_SCRIPTS`, `INTERNAL_TOOL` or `OTHER`, or there is no actor.

The job inputs carry this split as `changes.staff` and `changes.platform`.
