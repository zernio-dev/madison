---
name: google-ads-headlines
title: Google Ads headlines
group: Write
argument-hint: the campaign or ad group, its keywords and the landing page
description: Write a complete responsive search ad for Google Ads: 15 headlines of at most 30 characters, 4 descriptions of at most 90, display paths and pin advice, each with its character count. Use when staff ask for headlines, descriptions, RSA copy, ad variations for a keyword theme or a rewrite of an ad with poor ad strength.
---

# Google Ads headlines and descriptions

One ad group, one intent, one page. The deliverable is a set staff can paste into Google Ads without editing. Propose, never apply.

## Inputs to settle first

- **The intent**: the ad group's keywords, or the theme staff name. If only a campaign is given, read its keywords with `listAdAccountKeywords` and its top search terms with `listAdAccountSearchTerms` (zernio-mcp.md) and write per ad group.
- **The landing page**: from the request, the current ad, or `assets/references/landing-pages.md`. WebFetch it; the ad repeats its words and promises nothing it lacks. Check it against "Stale or unsafe as ad destinations" in that file.
- **The language and country** of the campaign. Ask if the request does not say and the campaign does not show it.
- **What is running now**: the current headlines and their ad strength (GAQL on `ad_group_ad`, zernio-mcp.md › GAQL query). Keep what performs; say what you replaced and why.

Then read `ad-copy`: fill its context sheet, and use its techniques and checks. Read `knowledge/platforms/google-ads.md` for the limits and editorial rules. When the ad group advertises one product, read its file in `knowledge/products/`: its limits and its "Do not claim" list decide what a headline may promise.

## The set of 15

Google shows up to three headlines in any order with any description, so every headline stands alone and no two say the same thing. Build the set from these jobs:

| job | how many | what it is |
|---|---|---|
| the search, answered | 3 to 4 | the keyword or its close form, said as what the product is ("Electric cargo bikes for families") |
| the benefit | 3 to 4 | what the reader can do, one concrete thing each |
| proof or specifics | 2 to 3 | a number or a named fact, from a knowledge file |
| the pain removed | 2 | the effort, the risk or the cost they avoid |
| the action | 2 | what happens on click, with the friction removed ("Book a test ride today") |
| the brand | 1 to 2 | the brand with a descriptor; one of these is the pin candidate |

- At least four headlines of 20 characters or fewer: they fit where long ones are cut.
- The keyword theme appears in three or four headlines, not in all fifteen.
- No headline is another one reworded. If two share a first word, change one. The same holds across the ad groups of a campaign: boilerplate repeated in every group cancels the point of splitting them, so count unique lines over the whole campaign when writing several groups.
- Prices and free offers follow positioning-and-messaging.md › Standing rules. With no rule there, write a price-led or free variant only when staff ask, as a separate, labelled set, and only with a price the landing page shows.
- The headlines that answer the search and the brand headlines stay literal: they carry relevance and ad strength. The benefit, proof, pain and action headlines are each phrased with a technique from `ad-copy` › Step 3, inside 30 characters, a different technique per headline where the set allows. The descriptions have room for the techniques that need two beats (Reveals, Objections, Tricky Threes).

## The 4 descriptions

Each a full sentence pair that works alone, at most 90 characters: one that explains what it is and for whom, one that carries proof, one that removes the main objection (effort, risk, lock-in), one that says what happens next. Front-load: the first 60 characters carry the meaning.

## Paths and pins

- Two paths of at most 15 characters that name the topic, for example `cargo-bikes` / `family`. Lowercase, hyphens, no brand name.
- Do not pin by default: a pin costs combinations (`knowledge/platforms/google-ads.md` › Responsive search ad). Recommend a pin only when the pinned headline is the offer itself or a line that must always show, pin two options to that position rather than one, and say what it costs.
- An ad group whose quality is low because it mixes intents is split by intent, not fixed with a pin.

## Rules that reject an ad

No exclamation mark in headlines. No all caps words other than acronyms. No "best", "#1" or comparison without third-party proof on the page. A competitor's name only when `knowledge/business/competitors.md` › Approved for ad text allows it, and then with no feature or price claim in that line. No price or free offer the landing page does not show, in the variants that carry one. No URL scheme ("https://") in the text: Google rejects it. No claim listed in positioning-and-messaging.md › Claims not to make. Counts and prices come from `knowledge/business/products-and-pricing.md`, not from a landing page.

## Count, then deliver

Count every line with code (Bash: `printf '%s' "line" | wc -m`, or a short script over the whole set), never by eye. When the run has no shell (a scheduled routine can have none), count by hand, line by line, each character and each space, and write the count next to the line: a wrong count breaks an ad. A line over the limit is rewritten, not trimmed mid-word.

Deliver in this order:

1. The context sheet (`ad-copy` › Step 1), the landing page and the language.
2. In a chat answer, the ad in one `ad-copy` block (`knowledge/platforms/ad-copy-block.md`), `"format": "search"`, a `title` naming the ad group and the language, and the final URL: the 15 headlines, each with its pin (if any) and a `note` naming its job and technique ("benefit · Reveals"); the 4 descriptions; the 2 paths. The chat shows every line with its count against the limit, a copy button per line and "Copy all" per group, and a preview, so add no table of counts and no code block for pasting. Several ad groups: one block each. In a job (a proposal, a writeup, a report), no block: see `knowledge/guidelines.md` › Writing ad material.
3. Two lines: what changed against the running ad, and what to watch after a week (click rate against the old ad, the search terms it attracts).

Sitelinks, callouts and structured snippets when asked: limits in `knowledge/platforms/google-ads.md` › Assets that extend a search ad, same counting, in a table with a characters column (the block has no group for them).
