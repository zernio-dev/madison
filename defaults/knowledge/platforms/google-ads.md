---
title: Google Ads formats and rules
description: Google Ads ad formats, character limits, asset counts and sizes, match types and the editorial rules ad text must pass. Platform reference, not your account.
updated: 2026-11-10
sources: Google Ads Help and Google Ads API reference pages read 2026-11-10 (URLs inline: RSA 7684791, image assets 9566341, business information 12497613, Performance Max 17091269, Demand Gen 13704860, negative keywords 2453972, text guidelines 16489313, editorial 14847994 and 6084196, bidding 10433846 and 7065882; API SitelinkAsset, CalloutAsset, StructuredSnippetAsset, ResponsiveDisplayAdInfo, KeywordInfo, Performance Max asset requirements, budget restrictions and CampaignBudgetError)
---

# Google Ads: formats, limits, rules

Platform reference for writing and building. How Madison reads and watches the company's account is in `knowledge/data-sources/google-ads.md`. Limits are counted in characters including spaces; double-width characters (Chinese, Japanese, Korean) count as two (https://support.google.com/google-ads/answer/7684791, read 2026-11-10). When a build depends on a limit you have not used recently, confirm it against Google Ads Help with WebFetch and correct this file if it moved.

## Responsive search ad (the search format)

| part | limit | count | notes |
|---|---|---|---|
| headline | 30 | 3 to 15 | up to 3 show in the headline position; a 15-headline ad gives Google room to test |
| description | 90 | 2 to 4 | usually 1 or 2 show |
| display path | 15 each | up to 2 | appended to the domain, for example `example.com/cargo-bikes/family` |
| final URL | | 1 | the page must match the ad's promise |

- Any headline can appear in any position and next to any other, so each must make sense alone and no two may say the same thing.
- Pinning fixes a headline or description to a position. It costs combinations: pin only what must always show (the brand or a legal line), and pin two or three options to the same position rather than one.
- One ad per ad group is right at low volume: with few impressions a day, a second ad splits a signal Google cannot yet rate. Revisit above roughly 3,000 search impressions a month.
- Ad strength (Poor, Average, Good, Excellent) rewards the number of headlines, their variety, and keywords in the headlines. It is a completeness score, not a performance metric: never trade a true claim for a higher score.
- Keyword insertion `{KeyWord:Default text}` inserts the matched keyword; the default must fit the limit and read correctly. Use it rarely: it produces nonsense on broad matches.

## Assets that extend a search ad

| asset | limits | notes |
|---|---|---|
| sitelink | link text 25; two description lines of 35 each, set both or neither (API `SitelinkAsset`) | at least 4 to show the larger layouts; each needs its own URL |
| callout | 25 (API `CalloutAsset`) | short facts ("Free test ride"); 4 or more. No exclamation marks or symbols that only draw attention, and no text that repeats another callout, the ad text or a sitelink (https://support.google.com/adspolicy/answer/6084196) |
| structured snippet | header from Google's fixed list (e.g. Types, Brands, Service catalog); 3 to 10 values of 25 each (API `StructuredSnippetAsset`) | |
| image | 1:1 required (1200 × 1200 recommended, 300 × 300 minimum), 1.91:1 optional (1200 × 628, minimum 600 × 314); PNG or JPG, 5120 KB; up to 20 per campaign; keep the subject in the centre 80% | "absolutely no digitally added text, logos, or graphic overlays" (https://support.google.com/google-ads/answer/9566341, read 2026-11-10) |
| business name / logo | name 25; logo 1:1 (1200 × 1200) | the account needs completed advertiser verification and Search spend in the last 28 days; the name must match the verified domain or legal name (https://support.google.com/google-ads/answer/12497613, read 2026-11-10) |
| price, promotion, lead form, call | per format | only when the thing exists on the landing page. Call-only ads (the standalone ad, not the call asset) cannot be created since February 2026 and stop serving in February 2027 (https://support.google.com/google-ads/answer/16619010): a search ad with a call asset replaces them |

## Other campaign types

| type | text | media |
|---|---|---|
| Performance Max (per asset group) | headlines 30, 3 to 15, at least one of 15 or fewer; long headlines 90, 1 to 5; descriptions 90, 2 to 5; business name 25; display paths 15 | images 1.91:1 (1200 × 628) and 1:1 (1200 × 1200) required, 4:5 (960 × 1200) optional, up to 20, 5120 KB; logos 1:1 required, 4:1 optional, up to 5; videos up to 15 (16:9, 1:1, 9:16), at least 10 s each; Google may generate a video when none is given. Read 2026-11-10: https://support.google.com/google-ads/answer/17091269 and https://developers.google.com/google-ads/api/performance-max/asset-requirements |
| Demand Gen | headlines 40, up to 5; descriptions 90, up to 5; business name 25 | images 1:1 (1200 × 1200), 1.91:1 (1200 × 628), 4:5 (960 × 1200), 9:16 (1080 × 1920, for Shorts); logo 1:1; video 16:9, 1:1, 4:5, 9:16, at least 5 s (under 10 s cannot serve in-stream); carousels (https://support.google.com/google-ads/answer/13704860, read 2026-11-10). Since 2026-04-01 the API rejects a daily budget under 5 USD or the local equivalent (https://ads-developers.googleblog.com/2026/02/minimum-budget-requirement-for-demand.html); the error is `CampaignBudgetError.BUDGET_BELOW_PER_DAY_MINIMUM` in the API reference (the blog post calls it `BUDGET_BELOW_DAILY_MINIMUM`), https://developers.google.com/google-ads/api/docs/campaigns/budgets/restrictions-errors, read 2026-11-10 |
| Responsive display | short headlines 30, up to 5; one long headline 90; descriptions 90, up to 5; business name 25 | images 1.91:1 (minimum 600 × 314) and 1:1 (minimum 300 × 300), up to 15 together; logos 4:1 and 1:1, up to 5 together (API `ResponsiveDisplayAdInfo`, read 2026-11-10) |
| Video (YouTube) | headline and description vary by format; CTA 10 | skippable in-stream (any length, skippable after 5 s), bumper (6 s, non-skippable), in-feed, Shorts (vertical 9:16). Video Action Campaigns were upgraded to Demand Gen by April 2026 (https://support.google.com/google-ads/answer/15110871): the original stays paused or removed, and the new campaign's totals leave out the original's spend |

## Keywords

| match type | syntax | matches |
|---|---|---|
| exact | `[cargo bike]` | searches with the same meaning or intent |
| phrase | `"cargo bike"` | searches that include the meaning, with words before or after |
| broad | `cargo bike` | related searches, using the account's signals; needs conversion-based bidding and close watch on search terms |

- Negatives "won't match to close variants or other expansions": add the plurals, misspellings and synonyms you want blocked (https://support.google.com/google-ads/answer/2453972, read 2026-11-10). Negative exact blocks only that search; negative phrase blocks searches containing it in order; negative broad blocks searches containing all its words in any order.
- Negative lists can be shared across campaigns; campaign and ad group negatives are local.
- A keyword at most 80 characters and 10 words (API `KeywordInfo`).

## Bidding strategies in short

| strategy | optimises for | needs |
|---|---|---|
| Maximize conversions (optional target CPA) | number of conversions | steady conversion volume |
| Maximize conversion value (optional target ROAS) | value of conversions | values on the conversion action |
| Maximize clicks, manual CPC | traffic | nothing; no conversion signal used |
| Target impression share | visibility | mostly for brand terms |

A strategy change, a large budget change or a new conversion action puts a campaign back into learning for about a week; judge it after, not during. The week is a rule of thumb. Google's own guidance (read 2026-11-09): give the bidder one to two conversion cycles, the typical time from click to conversion, to reach a new target (https://support.google.com/google-ads/answer/10433846), and judge over a period with at least 30 conversions, 50 for target ROAS (https://support.google.com/google-ads/answer/7065882).

## Editorial rules ad text must pass

- No exclamation mark in a headline, at most one in a description. This is Google's long-standing editorial rule; the current "Punctuation and symbols" page (https://support.google.com/adspolicy/answer/14847994, read 2026-11-10) does not name it, so keep it as a house rule. That page does ban punctuation repeated ("flowers!!"), symbols used as decoration ("*flowers*", bullet points), gimmicky letters or numbers ("fl@wers", "F.L.O.W.E.R.S.") and emoji ("Invalid or unsupported characters").
- No gimmicky capitalisation (`FREE`, `F-R-E-E`). Title case and sentence case are both fine; acronyms and brand names keep their capitals.
- No phone numbers, email addresses or URLs in the text itself. A URL scheme ("https://", "wss://") counts and gets the ad rejected as PROHIBITED.
- No generic calls to action that say nothing about the product ("click here").
- Superlatives and comparative claims ("best", "#1", "faster than X") need third-party proof visible on the landing page.
- Prices, discounts and free offers named in the ad must be visible on the landing page within a click or two.
- Trademarks: bidding on a competitor's name as a keyword is allowed; using it in ad text is restricted in most regions unless the trademark owner allows it or the ad is by a reseller or an informational site. Treat a competitor's name in ad text as not allowed unless `knowledge/business/competitors.md` records an approval.
- The display URL's domain must match the final URL's domain.
- The landing page, and every variant of it (a test, an auto-generated page), must match the ad: price, billing, cancellation terms and contact details all agree. No disapproval does not mean the ad passes; Google reviews against its policies, not against what the ad promises.
- Platform recommendations and auto-generated variants (automatically created assets, final URL expansion) are unreviewed proposals: judge them like copy Madison wrote.
- In the EU (Digital Services Act): an ad must be identifiable as an ad and show who paid for it; the advertiser name on the account must be right.
- Customer stories and quotes in ads shown to US traffic follow FTC endorsement rules: disclose a material connection (payment, a free plan) and back up any result claimed.
- Disapprovals show in `ad_group_ad.policy_summary` (GAQL, zernio-mcp.md) and reach Madison as `status-flip` findings.
