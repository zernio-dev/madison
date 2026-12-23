---
title: LinkedIn Ads formats and rules
description: Thought Leader Ads, ad formats and limits, Insight Tag and Conversions API, targeting, Lead Gen Forms, the demographics report, policy, API versions.
updated: 2026-12-09
sources: LinkedIn Marketing Solutions help pages and Microsoft Learn (re-read 2026-11-10, URLs inline)
---

# LinkedIn Ads: formats, limits, rules

Platform reference. Madison's checks do not watch LinkedIn. Read `knowledge/business/goals-and-targets.md` › What each channel is for before you propose a campaign. The Zernio MCP reads LinkedIn ad accounts that are connected (`knowledge/data-sources/zernio-mcp.md`).

## Thought Leader Ads and boosts

- A Thought Leader Ad sponsors a member's post (employee, creator, any member) from the company's ad account. The member approves by email; the profile must show a full name and the post must be public. Eligible: public text, single image, video, document, article, newsletter and Live Event posts. Not eligible: polls, celebrations, multi-image posts, reposts. https://www.linkedin.com/help/lms/answer/a1399568 (read 2026-11-09)
- Objectives: brand awareness and engagement only (video views for video). No CTA button on image, video and document Thought Leader Ads: any link goes in the post text. Event Thought Leader Ads have a CTA button.
- How engagement reads: reactions and comments land on the member's post; Campaign Manager reports impressions, clicks, member follows and profile clicks. Cost per engagement is the number to quote; there is no conversion to attribute.
- API `202610` added Boost endpoints for member and Company Page posts (https://learn.microsoft.com/en-us/linkedin/marketing/integrations/recent-changes).

## Formats and limits

Text limits are "to avoid truncation" first, hard maximum second. Read 2026-11-10.

| format | intro text | headline | media | source |
|---|---|---|---|---|
| single image | 150 (max 3,000), up to 10 emoji | 70 (max 200); description 100 (max 300) | JPG, PNG, GIF (250 frames or fewer), 5 MB; 1.91:1 1200 × 628 (min 640 × 360), 1:1 1200 × 1200 (min 360 × 360), 4:5 720 × 900 (min 360 × 640; vertical serves on mobile only) | https://www.linkedin.com/help/lms/answer/a426534 |
| video | 150 (max 3,000), up to 10 emoji, but ads with more than four emoji, symbols or repeated characters may be rejected | 70 (max 200) | MP4 (H.264 or VP8), 75 KB to 500 MB, 3 s to 30 min (15 to 30 s for all placements; in-stream up to 90 s), under 30 fps; 16:9, 1:1, 4:5, 9:16; SRT captions; uploaded, not linked | https://www.linkedin.com/help/lms/answer/a424737 |
| document | 150 (max 3,000) | 70 (max 200), defaults to the file name | PDF, DOC(X), PPT(X), 100 MB, 300 pages; PDF only with the lead gen objective | https://www.linkedin.com/help/lms/answer/a493903 |
| carousel | 150 (max 255) | per card, two lines before truncation; the page also names a "45-character limit for carousel ads that direct to a destination URL" without saying which field | 2 to 10 cards, 1:1 1080 × 1080, 10 MB per card, JPG, PNG or non-animated GIF, no video; cards cannot be edited after saving | https://www.linkedin.com/help/linkedin/answer/a427022 |

Destination URLs: `http(s)://`, at most 2,000 characters. URLs over 23 characters in the text become short links.

## Insight Tag and Conversions API

- The Insight Tag is the browser side (the site loads it); the Conversions API is the server side. Each data source needs its own conversion rule.
- Dedup: both sides send the same `eventId`; when a CAPI event and an Insight Tag event from the same account share one, LinkedIn discards the CAPI event and counts the Insight Tag event. LinkedIn's method is to set the id in the browser (`window._linkedin_event_id`, `event_id` in `lintrk`, or `eventId` in the GTM data layer) and send the same id from the server. https://www.linkedin.com/help/lms/answer/a5967630 and https://learn.microsoft.com/en-us/linkedin/marketing/conversions/deduplication (read 2026-11-10). Check that the Insight Tag sends the same id before you say an event is deduplicated.
- Attribution windows are set per conversion rule. The 202609 changelog added a 180-day value (next to 365) for post-click and view-through windows on submit application, purchase, add to cart, lead and qualified-lead conversion types, on all active versions (recent-changes page, read 2026-11-10).

## Targeting

- Attributes: job title, job function, seniority, company (name, size, industry), skills, groups, member interests. Narrow one attribute at a time. An ad set needs at least 300 members to run; LinkedIn suggests at least 50,000 to drive results, and "For Sponsored Content and Sponsored Messaging, we suggest a minimum of 300,000" (https://www.linkedin.com/help/lms/answer/a423690, read 2026-11-10).
- Matched Audiences: company lists (ABM), contact lists, website retargeting from the Insight Tag, engagement retargeting. Lists need time to match before a campaign is judged.
- Audience Expansion "is automatically enabled on ad sets where it's available" (https://www.linkedin.com/help/linkedin/answer/a418929, read 2026-11-10; not offered on follower, spotlight and jobs ads or on auto-generated audiences): untick it for any retargeting or ABM ad set, and know that expanded members report together with targeted ones in the demographics report (https://www.linkedin.com/help/lms/answer/a426272).

## Lead Gen Forms

- Offer headline 60, offer details 160, up to 12 fields with three custom questions (100 characters each), up to five consent checkboxes (500 each), privacy policy URL required (privacy policy text up to 2,000), thank-you message 300, up to 20 hidden fields (read 2026-11-10). https://www.linkedin.com/help/lms/answer/a423364
- Fewer fields convert better; every field is friction. Consent text is the advertiser's job, not LinkedIn's. Leads must be synced (CRM or marketing automation partner) or downloaded; LinkedIn does not send the asset.

## Demographics report

Campaign Manager breaks impressions, clicks and leads down by professional attributes (job title, function, seniority, company, company size, industry, location; the list as known on 2026-11-09, check the report itself). Use it to see who the ad set reached before judging it; with Audience Expansion on, it includes members outside the targeting.

## Policy

Hub: https://www.linkedin.com/legal/ads-policy ("Last revised on November 18, 2025", read 2026-11-10). For a B2B account: every claim needs factual support; the product must match the ad; display URL domain equals destination domain; one landing page for everyone, no pop-ups; third-party trademarks only with permission; no cross-site tracking without disclosure and consent; no targeting on sensitive categories. No implied endorsement or affiliation without permission. The page says nothing else about testimonials, and nothing about AI-generated media: apply `knowledge/platforms/meta-ads.md` › Rules ad text and creative must pass as the stricter standard.

## API versioning

Monthly versions (`Linkedin-Version: YYYYMM`), each supported for at least a year. https://learn.microsoft.com/en-us/linkedin/marketing/versioning and its migrations page (read 2026-11-10): `202510` sunset 2026-10-15, `202511` sunsets 2026-11-16, `202610` is the latest and sunsets 2027-10-15. Legacy geo targeting stopped on 2026-08-31: creating a campaign with it returns `400 INVALID_VALUE_FOR_FIELD`, and campaigns need Bing geo ids. From `202611`, publisher lists need a `surface` field (`LAN` or `CTV`), with a migration window to 2026-12-15 (recent-changes page).

## Where to recheck

The help page URLs above and https://business.linkedin.com/advertise/ads/ads-guide.
