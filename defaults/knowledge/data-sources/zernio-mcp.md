---
title: Zernio MCP
description: The Zernio MCP server (API v2): how to call an operation, the ads reads, the GAQL query, ids, conventions, rate limits, and the writes (ads changes are staged for staff).
updated: 2026-12-14
---

# Zernio MCP (mcp.zernio.com/v2/mcp)

The Zernio product's own MCP server, on the public API v2 (`api.zernio.com/v2`), scoped to what Madison's API key can see. Every API operation has an `operationId` (`listAdAccountCampaigns`). Call any of them through the gateway:

```
mcp__zernio__call_operation({ "operation_id": "listAdAccountCampaigns", "arguments": { "adAccountId": "1234567890", "fromDate": "2026-12-01", "toDate": "2026-12-07" } })
```

- `arguments` is flat: every parameter of the address by its name, in camelCase, and the request body under `body`: `{ "campaignId": "…", "stage": "true", "body": { "name": "…" } }`. There is no `path`, `query` or `params` object in it, and `adAccountId` is not `ad_account_id`. `listAdAccountCampaigns` and every other operation on one ad account need its `adAccountId` in each call (`queryGoogleAds` and `queryMetaAds` take it in `body`).
- Outside `body`, several values are one text with commas, never a list: `"metrics": "spend,clicks"`, `"countries": "DE,FR"`. In `body`, a list is a list.
- The names below are known: do not call `search_operations` for them. For another one, search once in a chat, with a few words ("campaign status"); a job cannot search. A call with a wrong argument answers with the arguments the operation takes.
- The names and parameters here come from the v2 spec of 2026-12-14. If one behaves differently, correct its line.

## Ids: Zernio's and the network's

- The ad account: every `adAccountId` in a path takes the network's id: digits for Google (`1234567890`), `act_` and digits for Meta (`act_1234567890`). The company's are in `CLAUDE.md` › Ad accounts; `listAdAccounts` lists them too. `getAdAccountMetrics` and the conversion action operations take only Zernio's id (`id` in `listAdAccounts`).
- The connection (`accountId`, sometimes `connectionId`) is Zernio's id of the connected account, 24 characters. In a chat `listAccounts` gives it. In a job take `accountId` from a row of `listAdAccountAds`, or from `getCampaign`.
- A campaign, ad set, ad, keyword or audience in a path (`getCampaign`, `updateAdSet`, `deleteKeyword`) is Zernio's `id`, 24 characters. The lists give both: `id` and `platformCampaignId`.
- A filter (`campaignId`, `adSetId` on lists and metrics) is the network's id, except in `listAdAccountRecommendations`.

## Ads reads

`fromDate` and `toDate` are `YYYY-MM-DD`, inclusive, at most 366 days. Lists answer `data` and `pagination.nextCursor`: send it as `cursor` with the same arguments until an answer has none. The server leaves every null field out of its answers, so read a missing field as null, not as an error. An answer over 80,000 characters is cut and says so in `_truncated`, and then it may have no `nextCursor` although there is more: read it again with a smaller `limit` or a shorter window.

| operation | use it for | notes |
|---|---|---|
| `listAdAccountCampaigns` | campaigns with metrics, and the tree campaign → ad set → ads | `include: "adSets"` or `"ads"` adds the levels below, `granularity: "day"` a daily series per node, `compare: "previous"` the window before; `status`, `hasDelivery: true` (skip empty ones), `minSpend`, `search`, `sort: "spend-desc"`, `limit` ≤ 100 |
| `listAdAccountAds` | ads of the account | `include: "metrics"` for the numbers, `"details"` for the creative; `campaignId`, `adSetId`, `status` |
| `getAdAccountMetrics` | **account-level daily series**: `daily[]` of `date, spend, impressions, clicks, ctr, cpc, cpm, conversions, allConversions, costPerConversion, purchaseValue, roas` | `adAccountId` = Zernio's id, `granularity: "day"`, `fromDate` and `toDate` required |
| `getCampaignMetrics`, `getAdSetMetrics` (chats only), `getAdMetrics` | chosen campaigns, ad sets or ads, in total or by day | campaigns and ad sets: network ids, `metrics: "spend,clicks,conversions"`, both dates required; ads: Zernio ids in `adId`. `breakdowns` for one object (Google: device only). Without `metrics`, `getCampaignMetrics` answers uploaded results, not delivery. **No impression share**: use GAQL, below |
| `listAdAccountSearchTerms` | Google search terms | default last 30 days; `campaignId`, `adSetId`; cost is `costMicros` |
| `listAdAccountActivity` | **live change history** (Google `change_event`, Meta activities) | `since`, `until` (Google: within the last 28 days), `objectId`, `limit` ≤ 200. The app keeps more history |
| `listAdAccountKeywords`, `listCampaignNegativeKeywords` | keywords with status, bid and quality; a campaign's negatives | keywords: `campaignId`, `adSetId`, `status` (`active` or `paused`), `negative` (true or false); negatives: Zernio's campaign id |
| `readKeywordHistoricalMetrics` | Google Keyword Planner: searches a month, competition and bids of keywords you name | `adAccountId`, and in `body`: `keywords` (up to 1,000), `countries` (`["US"]`), `includeAverageCpc: true`. Each row: `text` and `keywordMetrics` with `avgMonthlySearches`, `competition` and `competitionIndex` (0 to 100: how many advertisers bid, not how hard it is to rank), the low and high bid for the top of the page and `averageCpcMicros`. Money is in micros of the account's currency: divide by 1,000,000 |
| `generateKeywordIdeas` | Google Keyword Planner: new keywords, with the same numbers | `adAccountId`, and in `body`: `seedKeywords` (up to 20), `seedUrl` (a page, also a competitor's; a job sends none, and a scheduled routine only a site that its text names), or both; `countries`, `pageSize`. Without `countries` the numbers are worldwide |
| `searchAdLibrary` (chats only) | the ads that another advertiser runs, from Meta's Ad Library (and LinkedIn's, with a connected LinkedIn account as `accountId`) | `platform: "meta"`, `q` or `pageIds`, `countries` (`"DE,FR"`), `limit`. Meta has ads shown in the EU or the UK in the last year, and political ads worldwide: an empty answer is not proof that they do not advertise. 40 Meta searches an hour |
| `listAdAccountAudiences` (chats only; jobs are refused) | the custom audiences (user lists): `id`, `platformAudienceId`, `name`, `type`, `size`, `status` | filter by `type` and never read the lists one by one. `id` is null for a list made outside Zernio (all of Google's today), and only an audience with an `id` can be read with `getAudience` or changed. For many Google lists, GAQL on `user_list` returns only the fields you ask for |
| `getAudience`, `listAdAccountSavedAudiences`, `getAdAccountSavedAudience` (chats only) | one audience; Meta saved audiences (made in Ads Manager), read only | |
| `listAdAccountRecommendations` | Google recommendations with estimated impact | `types`, `campaignId` (Zernio's) |
| `getCampaign`, `getAdSet`, `getAd`, `getCampaignTargeting`, `getCampaignBidding`, `getCampaignAdSchedule`, `getAdAccount`, `getAdAccountHierarchy`, `listAdAccountBidStrategies`, `listAdAccountSharedBudgets`, `listTrackingConversionActions`, `createAdReviewCheck` | configuration reads | Zernio ids. `getCampaign`, `getAdSet` (with its `targeting`) and `getCampaignTargeting` (Google only) answer as last synced |

## GAQL query

`queryGoogleAds` with `body: { "accountId": "<connection id>", "adAccountId": "1234567890", "query": "SELECT …" }` runs any **read-only GAQL** (Google Ads API v25). Always send `adAccountId`: one connection can reach several customers. The next page: the same body plus `cursor`. Use it for anything the operations above do not cover: `campaign_criterion`, `ad_group_ad` with `ad_strength` and `policy_summary`, `asset`, `campaign_asset`, `change_event` with `segments.*`, `customer`. GAQL `WHERE` takes no parentheses: `AND (a OR b)` answers 400.

Impression share, per campaign:

```
SELECT campaign.name, metrics.search_impression_share, metrics.search_budget_lost_impression_share, metrics.search_rank_lost_impression_share, metrics.search_top_impression_share, metrics.search_absolute_top_impression_share
FROM campaign WHERE campaign.status = 'ENABLED' AND segments.date BETWEEN '2026-12-01' AND '2026-12-07'
```

Example (ad strength of enabled ads):

```
SELECT campaign.name, ad_group.name, ad_group_ad.ad.id, ad_group_ad.ad_strength, ad_group_ad.policy_summary.approval_status
FROM ad_group_ad WHERE ad_group_ad.status = 'ENABLED' AND campaign.status = 'ENABLED'
```

Keyword and negative inventory:

- `ad_group_criterion` and `campaign_criterion` hold positive and negative keywords together, told apart by `negative`. A keyword query needs `ad_group_criterion.negative = FALSE AND ad_group_criterion.type = 'KEYWORD'`; counting negatives as keywords produces fake zero-impression and self-blocking findings.
- Where each kind of negative lives: ad group `ad_group_criterion` with `negative = TRUE`; campaign `campaign_criterion` with `negative = TRUE`; shared lists `shared_criterion` in a `shared_set` of type `NEGATIVE_KEYWORDS`, attached through `campaign_shared_set` (a list attached to no campaign blocks nothing); account `customer_negative_criterion`.
- An `INVALID_ARGUMENT` or `UNRECOGNIZED_FIELD` error means the query is wrong, not that there is no data: fix the field names and run it again.
- Count rows only after the last page: while there is a `pagination.nextCursor` there are more, and an answer with `_truncated` is not complete. Every row carries `resourceName` strings, so select few fields and narrow with `WHERE` (one `shared_set.id`, one match type, `campaign.name LIKE '%bikes%'`). Read the rest of a cut answer with `ORDER BY <id field> DESC LIMIT n`.
- Row grain: `keyword_view` is one row per (ad group id, criterion id); deduplicate on that pair before counting. The same text in BROAD and PHRASE is two criteria. `segments.date` multiplies the rows by day.
- Questions about history or a rollback must include paused and removed objects: filter `status IN ('ENABLED', 'PAUSED', 'REMOVED')`, not `ENABLED` alone.
- Query shapes that fail or mislead:
  - `OR` is not supported in `WHERE`; run two queries or use `IN`. `DURING LAST_90_DAYS` is not a valid range: use `segments.date BETWEEN '...' AND '...'`. `LIKE '%term%'` works on `search_term_view.search_term`.
  - `segments.conversion_action_name` cannot be selected together with `metrics.cost_micros`: get cost in one query and conversions by action in another. It must be in `SELECT` when used in `WHERE`.
  - `campaign_conversion_goal.biddable` is null rather than false for goals a campaign does not use: filter `= TRUE`.
  - `keyword_view` lists only keywords with activity. For the full keyword inventory use `ad_group_criterion` with `type = 'KEYWORD'`, and resolve `ad_group_criterion.negative` before believing "campaign X bids on Y".
  - `user_location_view` gives figures per country inside a multi-country campaign; it needs `campaign.id` in `SELECT` when filtered by campaign.
  - `segments.search_term_match_source` splits search terms into expanded matches and the campaign's own keywords.
  - Quality Score fields on `ad_group_criterion.quality_info` are a snapshot of today and cannot be segmented by date.
  - The search terms report shows only part of the spend, and the hidden part can convert better or worse: reconcile visible spend against the campaign total before concluding from terms.

## Meta insights query

`queryMetaAds` with `body`: `accountId` (the Meta connection), `adAccountId` (`act_…`), `level` (`account`, `campaign`, `adset`, `ad`), `fields` and `breakdowns` as lists (`["spend", "actions"]`, `["country"]`), `filtering`, `timeIncrement`, `objectId` (one campaign, ad set or ad), and `datePreset` or `fromDate` with `toDate`. No `platform`.

## Conventions and caveats

- Money is in each ad account's native currency; nodes can mix currencies, read the `currency` field. Recommendation `details` and the search terms' `costMicros` are in micros.
- Day buckets are the ad account's calendar days. Metrics sync every 15 minutes; only the last 7 days are refreshed. When `meta.backfillPending` is true, older days are still loading: read again later.
- `conversions` can be fractional. `reach` is 0 on Google. Google returns `actions` as `{}`: use `allConversions`. `ctr` is a percentage. Soft-deleted ads stay in totals as `status: cancelled`.
- An error is `{ error: { code, message, param, issues, accepted } }`: `issues` and `accepted` say what to fix.
- Rate limits: per team per minute; Google reads share an operations budget and may return a cached copy with `meta.stale: true`; Meta throttling is `429 rate_limited` with `Retry-After`. Space out loops over campaigns.
- Without the Ads add-on these operations answer 403.

## Writes: ads changes are staged, staff allow the rest on a card

Send an ads write with `"stage": "true"`: the text `"true"`, at the top of `arguments`, never inside `body` (guidelines › Safety; the service refuses the rest in code, and a boolean `true` is refused by the Zernio server). A staged call answers with the change (`id`, `operation`, `status: staged`, and `preview` with `diff` where Zernio reads the values before the write) and writes nothing. Staff approve or reject it in the Ads tab of the chat sidebar. A staged change expires after 7 days. For an edit of a campaign, ad set or ad, and a bulk status change, the `before` values are Zernio's last sync, not the ad network now: an edit made on the network since then does not show there, and Zernio does not refuse the write for it until it syncs. Before you stage a budget, a bid or a status, read the value now with `queryGoogleAds` on Google, and say it when it differs. A new bid strategy on a Google campaign replaces the whole strategy. Send `bidStrategy` and its target together (`roasAverageFloor` or `bidAmount`): without the target, the target is removed; a target without `bidStrategy` is not written. For the strategy in use read `getCampaignBidding` (synced every day) or GAQL: the bid values of `getCampaign` and of a change's `before` are only the last ones written through Zernio.

89 operations can be staged. The common ones are below. Campaign, ad set, ad, keyword and audience ids in the path are Zernio's, except in the copies (`createCampaignCopy`, `createAdSetCopy`: the network's numeric id, also for `campaignId` and `adSetId` in the body). Label and negative keyword list ids are Google's. In a body, `createAdSet` and `createAssetGroup` take Zernio's `campaignId`; `createAdAccountAd` (`existingCampaignId`), `createAdAccountKeywords` (`adSetId`) and `createAdAccountLabelAssignments` take the network's ids.

| change | operation |
|---|---|
| campaign: name, status (`active`, `paused`), budget, bidding, tracking | `updateCampaign`; several campaigns on or off: `createCampaignStatusChange` (network ids) |
| Google campaign devices, locations, languages; schedule | `updateCampaignTargeting`, `updateCampaignAdSchedule` |
| ad set: name, status, budget, bid, targeting, dates | `updateAdSet` |
| ad: status, creative, texts, URLs | `updateAd` |
| create a campaign, an ad set, an ad | `createAdAccountCampaign`, `createAdSet`, `createAdAccountAd` |
| keywords and keyword bids | `createAdAccountKeywords`, `updateKeyword`, `deleteKeyword` |
| negative keywords and lists | `updateCampaignNegativeKeywords`, `updateCampaignNegativeKeywordLists`, `createAdAccountNegativeKeywordList`, `updateAdAccountNegativeKeywordListKeywords` (`add` and `remove` edit the list, `keywords` replaces all of it) |
| campaign and ad group assets | `createCampaignAssets`, `createAdSetAssets` |
| labels, bid strategies, shared budgets, asset groups | `createAdAccountLabel`, `createAdAccountLabelAssignments`, `createAdAccountBidStrategy`, `createAdAccountSharedBudget`, `createAssetGroup` |
| recommendations, copies | `applyAdAccountRecommendations`, `createCampaignCopy`, `createAdSetCopy`, `createAdCopy` |
| conversion actions, audiences, creatives, lead forms | `updateTrackingConversionAction`, `createAdAccountAudience`, `updateAudience`, `replaceAudienceCompanies`, `deleteAudience`, `createAdAccountCreative`, `createAccountLeadForm` |
| deletes | `deleteCampaign`, `deleteAdSet`, `deleteAd` |

- Read what is staged with `listAdChanges` (`status: "staged"`) and `getAdChange`; withdraw one with `deleteAdChange`; stage a failed one again with `restageAdChange`. To change its values, withdraw it and stage the write again: `updateAdChange` is refused, because staff may be looking at the change. `confirmAdChange` is refused: only staff confirm.
- If the object changed on the network after staging, the staff member's approval is refused once and the change stays staged, with its before and after read again. Staff reload the Ads tab and approve or discard it there. Do not stage it a second time: that leaves two copies.
- Refused by the service: an ads write without `"stage": "true"`, and one that has no `stage` (for example `createTrackingEvents`). Describe the exact change for staff.
- Also refused: operations outside the ads groups that reach ad networks with no staged change, or give out access. Describe the change for staff.
  - Writes to ad networks: `launchCreatorCampaignAds`, `approveAutomationApproval`, `createWonDealBackfill`, `createAudienceSync`, `createConversions`, `createLead`, `updateLead`, `updateAdIdentity`, `createStoreCatalogSync`, `runStoreCatalogSync`.
  - Automations (they can be ad rules): creating, changing, turning on, pausing, deleting, copying and taking over one, starting a run of one, going back to an older version, the settings, deciding on a change one holds, undoing a change one made, and their controls.
  - Settings that forward sales to ad networks, and access: API keys, invitations, business partners.
- An operation the service does not know is refused too. Ids must be plain, and `arguments` must be an object.

Audiences: only one with a Zernio `id` can be changed. `updateAudience` changes the name and description (Meta, Google); rules change only on Google website lists (`urlContains`, `retentionDays`) and combined lists (`combinedListRules`). For any other rule, create a new audience. On Google, describe for staff: renames and deletes of lists made outside Zernio, audience exclusions on Demand Gen ad groups, and observation audiences.

Other writes change real posts and accounts: `createPost`, `sendMessage`, uploads, profile and queue writes. Each call opens an Allow / Deny card, and runs only after staff allow it (guidelines › Safety). Refused: money (`createBalanceTopUp`, `purchasePhoneNumber`), deletes and releases (`deletePost`, `deleteProfile`, `releasePhoneNumber`), connections (`createConnection`, `completeConnection`) and access (`createWebhook`, `createOAuthApp`). To connect an account, send staff to Zernio. Every comment write is refused by the service, on posts too: a new comment, a reply, a private reply, and hiding, liking, pinning, editing or deleting one (`createComment`, `createCommentReply`, `createCommentPrivateReply`, `updateComment`, `deleteComment`). On v2 the same operations can reach ads and the people who comment on them. Staff comment and reply in Zernio: draft the text for them.

Google bid writes:

- An ad group's Max CPC cannot be changed after it is created (`updateAdSet` has no field for it; `createAdSet` takes `maxCpc`). Two ways to change bids under Manual CPC: `updateCampaign` with `manualCpc: { maxCpc }`, which sets **every** ad group of the campaign, paused ones included; or `updateKeyword` with `cpcBid` in whole currency units and the keyword's Zernio `id` from `listAdAccountKeywords`, which overrides the ad group bid for that keyword only.
- Google writes are capped at **15 operations per minute per Google Ads account** (`429 rate_limited` with a "wait until" time). Batch writes in groups of 15 and wait for the reset between groups.
- `updateCampaign` with only `status` turns a campaign on or off without touching its ad groups' own switches.

## Non-ads coverage (for completeness)

Posts and queues (`listPosts`, `getPost`, `listQueues`), accounts and profiles (`listAccounts`, `listProfiles`), social analytics (`getPostMetrics`, also by `dayOfWeek` and `hour` for the best time to post; `getAccountMetrics`), Search Console (`getInsightsMetrics`), inbox, comments, mentions, usage, `docs_search` (Zernio's public docs), `support_ask`.
