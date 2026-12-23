---
title: X Ads: checks and rules
description: X (Twitter) ads: what to check before ads start or restart (dedup, targeting, overlap, attribution, brand safety), and where the specs and policies are.
updated: 2026-12-10
sources: X business help URLs (not readable by WebFetch or a headless browser on 2026-11-10)
---

# X Ads: what to check, where the rules are

Madison's checks do not watch X. Read `knowledge/business/goals-and-targets.md` › What each channel is for before you propose a campaign.

## Before ads start or restart, check in this order

| check | why |
|---|---|
| pixel and Conversions API | a new or reinstalled pixel has no recent event history. Send the same event from browser and server with one shared event id, and confirm the dedup path before spending |
| keyword and conversation targeting | X sells targeting on keywords, conversation topics and follower lookalikes; each needs its own ad group so the breakdown says which one paid |
| prospecting vs retargeting overlap | exclude site visitors and existing users from prospecting; otherwise the two bid on the same people and retargeting looks cheap for the wrong reason |
| organic signals out of paid attribution | if the account also boosts posts, keep boosted-post engagement and paid-ad conversions in separate campaigns and UTMs, or the paid numbers inherit the organic reach |
| brand safety and adjacency | X ads run next to conversations; set the adjacency controls and exclusion lists before launch and review placements weekly |
| the first-party figure | judge on the company's own results with a paid X UTM, not on X's own conversions |

## Formats and limits

Not recorded here. `business.x.com` and `help.x.com` return 403 to automated fetches and a challenge page to a headless browser (tried 2026-11-09 and 2026-11-10), so a person must read the specs in the X Ads help centre before a build: https://business.x.com/en/help (ad formats and specifications). Do not quote X character limits or image sizes from memory.

## Policy

Hub: https://business.x.com/en/help/ads-policies (same access problem: read by a person). Until read, apply the stricter of the Meta and LinkedIn rules (`knowledge/platforms/meta-ads.md` › Rules ad text and creative must pass): the landing page matches the ad, claims have support, no competitor trademarks without approval, AI-generated media disclosed.
