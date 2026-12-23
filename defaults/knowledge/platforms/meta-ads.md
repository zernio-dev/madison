---
title: Meta Ads formats and rules
description: Meta (Facebook, Instagram) ad structure, text lengths, placements and sizes, measurement (pixel, CAPI, dedup), the learning phase, fatigue and the rules ads must pass. Not your account.
updated: 2026-12-09
sources: Meta Ads Guide placement pages (facebook.com/business/ads-guide/update, read 2026-11-10, right column and search results included); Meta Business Help Centre pages on the learning phase, significant edits, learning limited, attribution settings, domain verification and Aggregated Event Measurement (read 2026-11-10 with a headless browser; plain fetches get an empty page); Meta developer docs (dedup, special ad categories and asset feed spec read 2026-11-10; Ads Insights blog post of 2025-10-16); EU AI Act text; claude-ads plugin (MIT) for the checklist items
---

# Meta Ads: formats, limits, rules

Platform reference for writing and building. How Madison reads and watches the company's account is in `knowledge/data-sources/meta-ads.md`. Text lengths on Meta are mostly display lengths, not hard limits: longer text is accepted and cut with "See more". When a build depends on a size or a length you have not used recently, confirm it in Meta's Ads Guide with WebFetch and correct this file if it moved.

## Structure

Campaign (objective, and the budget when it is a campaign budget) → ad set (audience, placements, optimisation event, schedule, the budget when it is per ad set) → ad (the creative and its text). An Advantage+ campaign folds much of the ad set into automation.

## Text of an ad

| part | shows fully up to | notes |
|---|---|---|
| primary text | 125 characters (Instagram Feed, Facebook and Instagram Stories); 50 to 150 (Facebook Feed); 44 (Instagram Reels); 80 (Facebook Feed carousel), then "See more" | the first line carries the ad; longer text is fine when the first line earns the click |
| headline | 27 (Facebook Feed), 40 (Instagram Feed, Facebook Stories), 20 (Facebook Feed carousel card) | sits next to the CTA button under the creative |
| description | 30 (Facebook search results); 18 per carousel card; the single image and video pages for Feed give no number | shown on few placements; never the only place a fact appears |
| CTA button | fixed list | for signups: `Sign Up`, `Learn More`, `Get Started` where offered; pick the one that names the next step |

These are Meta's recommendations per placement in the Ads Guide (https://www.facebook.com/business/ads-guide/update, the image, video and carousel pages for each placement, read 2026-11-10), not hard limits.

- Up to five variants each of primary text, headline and description can be given per ad; Meta mixes them per person. Meta's Marketing API states the caps for an ad's asset feed: "Total number of bodies: <= 5", "Total number of titles: <= 5", "Total number of descriptions: <= 5", at most 30 assets in total, with hard lengths of 1,024 characters for a body and 255 for a title or description (https://developers.facebook.com/docs/marketing-api/ad-creative/asset-feed-spec/options, read 2026-11-10). The Help Centre article on multiple text options was not found.
- Stories and Reels show almost no text outside the creative: the message must be in the image or video itself.
- Emoji are allowed. Use them only if `knowledge/business/brand-voice.md` shows the brand does.

## Creative sizes

| placement | ratio | size | notes |
|---|---|---|---|
| Feed (Facebook, Instagram) | 4:5 (1:1 also accepted) | 1440 × 1800 recommended; minimum width 600 (Facebook) or 500 (Instagram) | 4:5 takes the most screen; 3% ratio tolerance on Facebook Feed |
| Stories, Reels | 9:16 | 1440 × 2560 recommended; minimum width 500 (Reels video: 250 under 30 s) | keep text and logos out of roughly the top 14%, the bottom 35% and 6% on each side, where the interface sits (the same figures on the Facebook Story, Instagram Story and Instagram Reels pages); check the placement preview |
| Carousel (Facebook Feed) | 1:1 | at least 1080 × 1080 per card, 2 to 10 cards | each card has its own headline and link |
| Right column (Facebook, desktop only) | 1:1 | at least 1080 × 1080; minimum 254 × 133 | headline 40 characters, no primary text or description listed; "Due to the small image size, we recommend not adding text on images." (https://www.facebook.com/business/ads-guide/update/image/facebook-right-hand-column, read 2026-11-10) |
| Search results (Facebook) | 1.91:1 to 1:1 | at least 1080 × 1080; minimum 600 × 600; up to 30 MB | primary text 125, headline 40, description 30; 3% ratio tolerance (https://www.facebook.com/business/ads-guide/update/image/facebook-search, read 2026-11-10). The 1200 × 1200 and 1200 × 628 sizes this row gave before are not on Meta's pages |

- Images: JPG or PNG, up to 30 MB. Video: MP4 or MOV (GIF also on Feed), up to 4 GB; Reels 0 s to 15 minutes, Facebook Feed 1 s to 241 minutes. Sound is off by default, so captions or on-screen text carry it; the first 2 to 3 seconds decide whether it is watched.
- There is no limit on text in an image any more, but dense text reads badly at feed size: one line a thumb can read.
- One creative per ratio beats one creative stretched across placements: give 4:5 (or 1:1) and 9:16 at least.
- The sizes above are Meta's recommended sizes, not minimum requirements: Meta accepts smaller files down to the minimum width per placement and upscales or crops them. Meta raised its recommended resolution from 1080 wide to 1440 wide; a 1080 × 1350 or 1080 × 1920 file still clears every minimum above. Recommended is what to brief; minimum is what Meta will take.
- An asset that serves several placements must meet the strictest of them (the ratio, the safe zone, the length).
- A successful upload is not policy approval: review happens after, and the ad can be rejected later.

## Measurement

- Pixel and Conversions API (CAPI) events for the same action are deduplicated when the Pixel `eventID` equals the CAPI `event_id` and the Pixel `event` equals the CAPI `event_name`, and both reach the same pixel within 48 hours. Fallback matching uses `event_name` with a consistent `fbp` and/or `external_id`, and only works when the browser event arrives first. Source: https://developers.facebook.com/docs/marketing-api/conversions-api/deduplicate-pixel-and-server-events (read 2026-11-10). The page says nothing about retries; it follows from the rule that a retry must resend the same `event_id`, or it counts twice.
- Domain verification in Meta Business Suite controls who may edit link previews and ad links for a domain: "Domain verification helps us ensure that only the rightful parties can edit link previews that direct to your content." It is free, by a meta tag, an HTML file or a DNS TXT record (https://www.facebook.com/business/help/286768115176155, read 2026-11-10). It is no longer needed to configure web events. Meta's Aggregated Event Measurement page: "You no longer need to prioritize 8 conversion events per domain for web conversion optimization, and you don't need to turn on value sets in order to use value optimization", the Aggregated Event Measurement tab in Events Manager "has been removed", and "You aren't required to verify your website domains for purposes related to event configuration." (https://www.facebook.com/business/help/721422165168355, read 2026-11-10; Meta introduces this "gradually", "when you have access").
- Event Match Quality (Events Manager › the event › diagnostics) grades how many identifiers (`em`, `ph`, `fbp`, `fbc`, `external_id`) reach Meta per event. A low score means fewer matched conversions, not fewer conversions.
- Standard events (CompleteRegistration, Purchase, Lead) can be optimised and reported in the default columns; custom events need a custom conversion to optimise on.
- The attribution setting is per ad set. Under the standard attribution model Meta supports, for website conversions: click-through ("within 1-day or 7-day after a link click"), view-through ("within 1-day after an impression") and engage-through ("within 1-day after a non-link click action on your ad", which for video includes a play of 5 seconds); the other models are incremental and custom attribution, and results "cannot be compared" across ad sets on different models (https://www.facebook.com/business/help/460276478298895, read 2026-11-10; the page names no default). Two ad sets with different settings count different things; say which one a number uses. Since 2026-01-12 the Ads Insights API no longer returns the 7-day view and 28-day view windows; 1-day click, 7-day click, 28-day click, 1-day engaged view and 1-day view remain (https://developers.facebook.com/blog/post/2025/10/16/ads-insights-api-metric-availability-updates/).
- UTMs on every ad's URL, so that the company's own data can be matched to an ad independently of Meta's own attribution.
- Meta's numbers are not final on the day: conversions and attributed value keep changing for days as late conversions arrive. Compare like with like (same lag) before calling a change.

## Delivery

- Learning phase: ad sets "exit the learning phase as soon as they can deliver stably. This usually occurs after about 50 results in the week after the ad set's last significant edit" (https://www.facebook.com/business/help/112167992830700, read 2026-11-10; Meta's guidance). During it results swing and cost per result is usually higher. Judge after it, and batch edits instead of making one a day.
- Significant edits, which restart learning (https://www.facebook.com/business/help/316478108955072, read 2026-11-10): any change to targeting, to ad creative or to the optimisation event, adding a new ad to the ad set, pausing the ad set for 7 days or longer, changing the bid strategy. A change to the budget, to an ad set spending limit or to a bid, cost or ROAS goal amount "may or may not be significant, depending on the magnitude" (Meta's example: 100 to 101 is unlikely to restart it, 100 to 1,000 may). With a campaign budget, changing the campaign budget or bid strategy can restart several ad sets at once; Meta moving budget between ad sets does not restart them, and neither does adding an ad set or editing a sibling ad set.
- "Learning limited" means the ad set "is unlikely to receive about 50" results in that week; Meta's causes are a small audience, a low budget, a low bid or cost control, high auction overlap and an infrequent optimisation event (https://www.facebook.com/business/help/269269737396981, read 2026-11-10). Fixes: widen the audience, merge ad sets, raise the budget or optimise for an event that happens more often.
- Frequency is impressions per person. Rising frequency with falling click rate is fatigue: the creative needs replacing, not the bid.
- Diagnose fatigue from the time series of frequency and response (click rate, cost per result) on an unchanged creative, never from the creative's age: an old creative that still converts is not fatigued.
- Keep separate frequency expectations for prospecting and retargeting: a small retargeting audience runs at high frequency by design, so the same number means different things in the two.
- Attribution setting (e.g. 7-day click, 1-day view) decides what Meta counts as its own. View-through conversions are Meta's claim, not a measured return.

## Rules ad text and creative must pass

- No text that asserts or implies a personal attribute of the reader ("Are you a tired parent?"). Describe the product or the situation, not the person.
- No misleading claims, fake buttons or interface elements in the creative, no before-and-after implying guaranteed results.
- Claims about results need to be true and supportable; no invented testimonials.
- Another company's trademark only where it is truthful and does not imply endorsement; a competitor's name only as a plain comparison, with no feature or price claim (`knowledge/business/competitors.md` › Approved for ad text).
- Special ad categories (financial products and services, employment, housing, social issues, elections or politics) restrict targeting: check if the company's ads are in one. Financial products and services replaced the credit category on 2025-01-14 (https://developers.facebook.com/docs/marketing-api/audiences/special-ad-category, read 2026-11-10).
- The landing page, and every variant of it, must match the ad: the same offer, price, billing terms, cancellation terms and a way to contact the company. A mismatch is a policy problem before it is a conversion problem.
- No disapproval is not approval: an ad can run for weeks and be rejected later, and the account can be restricted for a pattern. Treat "it was accepted" as "it has not been rejected yet".
- Advantage+ creative variants (Meta's rewrites, crops, music, text overlays) and the recommendations in Ads Manager are unreviewed proposals: Meta generates them, nobody at the company has read them. Check what Meta would show before accepting them, and apply the same copy rules.
- In the EU, under the Digital Services Act: ads shown in the EU must be identifiable as ads and show who paid for them (Meta fills the "paid for by" line from the Page and the payer set in the ad account; check it is the company).
- Customer stories and testimonials in ads must follow the FTC endorsement rules for US audiences: real customers, typical results or a disclosure, and any material connection (payment, free plan) disclosed.
- In the EU, under the AI Act, Article 50: AI-generated or manipulated images, audio and video must be disclosed as such, and providers must mark outputs machine-readably; the article applies from 2026-08-02 (https://artificialintelligenceact.eu/article/50/, read 2026-11-09). The Digital Omnibus on AI (Regulation (EU) 2026/1744, in force 2026-07-27) left Article 50 in place and, through a new Article 111(4), gave generative AI systems already on the market before 2026-08-02 until 2026-12-02 to meet the machine-readable marking duty of Article 50(2); systems launched later get no grace period. That is reported consistently by law firms and https://www.euaiact.com/digital-omnibus-ai (read 2026-11-10); the Official Journal text was not read. For Madison the rule is simple: say in the brief when a creative is AI-generated, and label it where the platform offers it.
- Rejections show as `effective_status` `DISAPPROVED` or `WITH_ISSUES` and reach Madison as `status-flip` findings.
