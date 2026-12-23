---
name: meta-ads-copy
title: Meta ad copy
group: Write
argument-hint: the audience, the offer and the placement (feed, Stories, Reels)
description: Write the text of a Meta ad (Facebook, Instagram): primary text, headline, description and CTA button, as three to five variants by angle, with the first line doing the work. Use when staff ask for Meta, Facebook or Instagram ad copy, hooks, primary text or variations for an ad set.
---

# Meta ad copy

On Meta nobody searched for anything. The ad interrupts, so the first line and the creative earn the stop, and the rest earns the click. Propose, never apply.

## Inputs to settle first

- **The audience** of the ad set: who it targets (cold, lookalike, retargeting) and which segment (`knowledge/business/icp.md`). A retargeting ad can assume the reader knows the company; a cold one cannot.
- **The voice, and what staff said about earlier ads**: all of `knowledge/business/brand-voice.md`.
- **The placement**: feed shows text above and below the creative; Stories and Reels show almost none, so there the words live in the creative (`ad-creatives`).
- **The landing page** (`assets/references/landing-pages.md`) and the language.
- **What is running**: the current ads and their numbers, through the Zernio MCP (`listAdAccountCampaigns` with `include: 'ads,creative'` on the Meta account, zernio-mcp.md). Say what you would replace and what you would keep.

Then read `ad-copy`: fill its context sheet, and use its techniques and checks. Read `knowledge/platforms/meta-ads.md` for lengths and rules, and `knowledge/data-sources/meta-ads.md` for how Madison reads the account.

## The parts

| part | length to aim for | job |
|---|---|---|
| primary text, first line | 125 characters or fewer | the whole message if nothing else is read |
| primary text, the rest | 2 to 4 short lines, optional | the mechanism, the proof, the next step |
| headline | 27 or fewer for Facebook Feed, 40 for Instagram Feed and Facebook Stories, 20 on a carousel card (`knowledge/platforms/meta-ads.md` › Text of an ad) | the claim next to the button |
| description | short; Meta gives 18 per carousel card and no number elsewhere | a supporting fact; often not shown |
| CTA button | from Meta's list | names the next step: `Sign Up` for the signup page, `Learn More` for a page that explains |

## First lines that work

Open with the reader's situation or the result, never with the brand and never with a question about the reader as a person (Meta rejects implied personal attributes).

| pattern | shape |
|---|---|
| the situation | the task they are stuck on, stated flatly |
| the contrast | the usual way against this way, with a number |
| the result | what a named customer got, with the number |
| the mechanism | how it works, in one line |
| the absence | what they no longer need |

A problem-led first line needs evidence that the problem is real (a customer quote, a support theme, a search term), and it describes the consequence without fear, shame or inference about the reader.

Take the claims and numbers from positioning-and-messaging.md and `assets/copy/value-props-and-proof.md`. A customer's name or number goes in an ad only when that customer has a published story (`assets/copy/value-props-and-proof.md` › Customer stories; the rule is in positioning-and-messaging.md › Standing rules). Any other customer is described by type, never named. When the ad is about one product, its file in `knowledge/products/` says what must not be claimed for it.

## Variants

Three to five ads, each built on a different technique (`ad-copy` › Step 3) and a different promise or pain point from the context sheet, not the same ad reworded. Name the technique of each first line and headline. For each: one primary text, one headline, one description, the CTA. If staff want Meta's text mixing, add up to five primary texts and five headlines that are safe in any combination, and check every combination reads right.

## Voice on Meta

The voice rules in `knowledge/business/brand-voice.md` do not loosen because the channel is social. They do not filter the techniques: every `ad-copy` technique, the funny and clever ones included, can be used unless that file says otherwise. Emoji only if that file shows the brand uses them. Short lines with a blank line between them read better in feed than a paragraph.

## Deliver

1. The context sheet (`ad-copy` › Step 1), the audience, the placement and the language.
2. In a chat answer, one `ad-copy` block per ad (`knowledge/platforms/ad-copy-block.md`), `"platform": "meta"`, `"format"` `feed` unless the ad is for Stories or Reels, and a `title` naming the ad and its audience. Its groups: primary text, headline, description and CTA. The technique goes in the `note` of each primary text and of each headline. Write the line breaks of a primary text as `\n`. With text mixing, the up to five primary texts and five headlines go in the same block. The chat shows every line with its count against Meta's display length and a copy button, so add no table of counts and no code block for pasting. Count with code all the same. In a job (a proposal, a writeup, a report), no block: see `knowledge/guidelines.md` › Writing ad material.
3. Which ad to launch first and why; what to watch: click rate and cost per lead after the learning phase, not during it. Meta's claimed value is not a measured return (`knowledge/data-sources/meta-ads.md`), so never promise one.

## Check before handing over

First line stands alone. No claim outside the knowledge files. No personal-attribute wording, no competitor's name unless `knowledge/business/competitors.md` › Approved for ad text allows it, no fake urgency. Counts made with code.
