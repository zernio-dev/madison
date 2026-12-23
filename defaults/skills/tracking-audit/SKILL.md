---
name: tracking-audit
title: Tracking audit
group: Analyse
argument-hint: an event, a platform, or 'everything' for the whole chain
description: Audit conversion tracking end to end: the event contract, one real event traced from the site to the platform, duplicates, consent, windows, and the defects ranked by harm. Use when staff ask "is tracking right?", "did event X reach Google?" or before a change to the bidding signal. A `conversion-health` alert goes to `finding-triage` first.
---

# Tracking audit

The audit follows one conversion from the site to each ad platform, and ranks what is off by harm. Read-only.

## Read first

- `knowledge/business/goals-and-targets.md` › The return metric: which event the business wants to pay for.
- `knowledge/data-sources/INDEX.md`: whether the company has a source for its own signups or sales, and for its logs. What it does not list, you cannot check: say so.
- `knowledge/platforms/google-ads.md` and `knowledge/platforms/meta-ads.md` › Measurement.

## The event contract

One row per event in scope, each column filled or "not found": name per platform; meaning; time and zone; unique id; value and currency, refunds included; browser or server origin; the key that removes duplicates; consent required; primary or secondary per platform; attribution window; bids on it or not; the number in the company's own data it agrees with.

## Audit order

1. **Trace one real event.**
   - Site: `WebFetch` the page and note the tags it loads. A tag that only a script adds does not show: say so.
   - Delivery through Zernio: `getEventsDeliveryAccuracy` (events sent and refused per platform) and `listTrackingSites`.
   - Platform: on Google, GAQL on `conversion_action` and conversions segmented by `segments.conversion_action_name`; on Meta, `actions` and `action_values` through `queryMetaAds`.
   - The company's own record, when there is a source. Report where the event stops.
2. **Compare by date.** Event date against processing date, over 14 final days or more. Find out if each platform dates the conversion at the click, at the event or at the upload.
3. **Look for** duplicates (one key twice; browser and server without a shared id), missing ids, events before consent, refunds that nobody reports.
4. **Comparability.** Never add one platform's 7-day-click and 1-day-view conversions to another's 30-day click ones; show them side by side with their definitions. Keep what a platform claims, what analytics says and what the company's own data says apart.
5. **Consent mode.** Google models unconsented conversions only above a data threshold. `WebFetch` `https://support.google.com/google-ads/answer/10081327` and write what it says that day, with the date.

## Severity

| level | needs |
|---|---|
| critical | observed harm: double counting, bidding on an event with no business value, wrong unit or currency |
| warn | harm once something changes: a primary action that only observes, no key against duplicates |
| coverage gap | a missing server path or an event that is not sent |

## Deliver

1. The verdict in two sentences.
2. The chain as a table: step, evidence seen, status.
3. The defects ranked, each with the setting or the code to fix and who can fix it.
4. What could not be observed. The window once inside the answer.

## Limits

- Madison never edits the site or its tags. A fix there is a proposal. A change to a Google conversion action can be staged (guidelines › Safety). In a job nothing is asked or changed.
- A proposal that touches who is sent, the value or its time is a bidding change: say so.
