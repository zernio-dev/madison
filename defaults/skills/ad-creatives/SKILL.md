---
name: ad-creatives
title: Ad creatives
group: Write
argument-hint: the platform and placement, the audience and the message
description: Write a creative brief for an image, carousel or video ad: the concept, the words on the creative, the format and sizes per placement, and the brand assets, colours and fonts to use. Use when staff ask for ad creatives, banner or video ideas, a brief for a designer, a storyboard, or what an ad should look like.
---

# Ad creatives

You cannot render an image or a video. What you produce is the brief a designer, an editor or an image tool works from, complete enough that nothing has to be asked. Say that once at the top of the answer, then deliver the brief. Never describe a creative as if it already existed.

## Read first

- `assets/brand/visual-style.md`: what the brand looks like, what it bans, and its section on what that means for an ad creative.
- `assets/brand/colors.md` and `assets/brand/typography.md`: the hex values and the fonts to name in the brief.
- `assets/INDEX.md` › Brand: the logo files, and which goes on a light or a dark background.
- `knowledge/platforms/meta-ads.md` › Creative sizes, or `knowledge/platforms/google-ads.md` › Other campaign types, for the sizes of the placement.
- `knowledge/business/brand-voice.md`: the rules, the words to avoid, and what staff rejected or corrected.
- `ad-copy` for the words: its context sheet, and its techniques for the line on the image or the first frame. A creative carries one claim, the same one the ad text and the landing page make.

## The concept

One idea per creative, stated in one sentence before any detail: what the viewer sees and what they understand from it in two seconds. Show the real product: the real thing, the real screen, the real result. A creative that shows the thing beats one that illustrates a feeling about it.

Concepts that work for most products:

| concept | what is on screen |
|---|---|
| the action and the result | what the customer does, and what it produced |
| many into one | the tools or steps it replaces, reduced to one |
| the number | one large numeral with its unit and four words of context |
| the customer result | a named customer's outcome, only for a customer with a published story (`assets/copy/value-props-and-proof.md` › Customer stories) |
| the screen recording | the product doing the job, start to finish, in seconds |

## The brief

Deliver one brief per concept, in this order:

1. **Concept**: the one sentence.
2. **Audience and placement**: who, and where it runs.
3. **Formats**: a row per size to produce (ratio, pixels, the safe areas to keep clear).
4. **On-creative text**: the exact words, with character counts, and which is largest. Feed images: one line a thumb can read, eight words or fewer. Stories and Reels: the full message in the creative, because almost no ad text shows there.
5. **Layout**: what sits where, top to bottom, including the logo file by its path in `assets/INDEX.md` and its position.
6. **Colour and type**: the hex values and font weights, from the brand files.
7. **For video, a shot list**: a row per shot with seconds, what is on screen, the on-screen text. The first 2 to 3 seconds state the claim; it must work with the sound off; the logo and the next step close it. Give a total length that fits the placement (6 s for a bumper, 15 s or less for Stories and Reels unless asked).
8. **The ad text that goes with it**: from `meta-ads-copy` or `google-ads-headlines`, so creative and copy say the same thing; in a chat answer, in an `ad-copy` block (`knowledge/platforms/ad-copy-block.md`) with the placement as its `format` (Meta `feed`, `stories` or `reels`; Google `demand_gen` or `display`, whose text is headlines, long headlines, descriptions and the business name: no paths and no pins).
9. **Do not**: the visual-style bans that apply, any claim from positioning-and-messaging.md › Claims not to make.
10. **The objection it answers**: in one line, which doubt this creative removes, taken from `knowledge/business/positioning-and-messaging.md` › Objections and answers.
11. **The hypothesis it tests**: what you expect this concept to do better than the current one, and for whom. Mark it as a hypothesis (`ad-copy` › Checks).

When the brand evidence for a style is weak (`assets/brand/visual-style.md` does not settle it), draft two clearly different style directions and say so, instead of guessing one.

If staff want a prompt for an image generation tool, add one per concept after the brief: subject, composition, palette by hex, style in the terms of visual-style.md, the ratio, and "no text" (text is set afterwards with the real font).

## Variants worth testing

Change one thing between two creatives: the concept, or the first frame, or the line. Two that differ in everything teach nothing. Say which pair you would run first.

Concepts must differ materially. Resizing the same image for another placement is coverage, not a new concept and not a test; list it under Formats of the one concept. Keep separate frequency expectations for prospecting and retargeting: a retargeting audience is small and sees the same creative often by design, so its frequency is not read against the prospecting threshold (`knowledge/data-sources/meta-ads.md` › Checks).

## Reviewing a creative staff attach

An image in the message reaches you as an image. Judge it against the brief: is the claim readable in two seconds at feed size, does it use the brand's colours, type and logo correctly, are the safe areas clear, does it match the landing page. Lead with the verdict, then at most five fixes, most important first.

When the question is whether a running creative is worn out, read fatigue from the time series of frequency and response (click rate, cost per lead) over the creative's life, never from its age. An old creative with steady response is not tired; a two-week-old one with rising frequency and falling click rate is.

## After

A creative or a concept staff approve or reject is a learning: record the concept, the decision and the reason in `assets/copy/value-props-and-proof.md` or the file it belongs to, and a new file staff hand you goes under `assets/` with its row in `assets/INDEX.md`.
