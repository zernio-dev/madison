---
title: Ad copy rules and the ad-copy block
description: Read before writing any ad material: the rules for headlines, copy, keyword lists and briefs, and the JSON `ad-copy` block that shows Google and Meta ad copy in a chat answer.
updated: 2026-12-14
---

# Ad copy rules and the ad-copy block

## Rules for all ad material

Headlines, descriptions, primary text, keyword lists and creative briefs, in a chat or a job. The rule on claims the company can back is in guidelines › Writing ad material.

- Read `knowledge/business/brand-voice.md` and `knowledge/business/positioning-and-messaging.md` before writing copy, and the asset the request points at (`assets/`). Copy that could belong to any company is a failure.
- Respect the platform's limits exactly (`knowledge/platforms/`). Count characters with code (when the run has no shell, by hand, line by line), and never hand over a line that is over.
- In a chat answer, deliver the text of a Google or Meta ad in an `ad-copy` block, one per ad. Its JSON is below. Chat answers only: a job or a proposal takes plain strings, a report or a note a table with counts.
- Everything else goes in a table with its count, grouped the way the platform asks for it, and a code block that can be copied as is.
- Say what each variant is for (the angle, the audience, the search intent) so staff can choose, and say what you would test first.
- You cannot render images or video. A creative request gets a brief, the copy on it, the format and size, and the brand assets to use; say so plainly instead of describing an image as if it existed.

## When to use the block

- In a chat answer, deliver the text of a Google or Meta ad (headlines, descriptions, paths, primary text, CTA) in an `ad-copy` block, one block per ad. The chat shows it as the copy view: each line with its count against the limit, a copy button per line and per group, the pins, and a preview of the ad.
- The `ad-copy` block is for chat answers only, never in a report or a job. A job's result and a proposal take ad copy in the fields their schema asks for (plain strings, counted); a report, writeup or note shows ad copy as a table with its counts.
- Everything else goes in a table with its count, grouped the way the platform asks for it, and a code block that can be copied as is: Google sitelinks, callouts and structured snippets; LinkedIn, X and the other networks; text for no platform (taglines, landing lines, subject lines).

## The format

A fenced code block with the language `ad-copy` and one JSON object:

```ad-copy
{
  "platform": "google",
  "format": "search",
  "title": "Cargo bikes · ad group Family · EN",
  "finalUrl": "https://www.example.com/cargo-bikes",
  "groups": [
    { "type": "headlines", "lines": [
      { "text": "Acme Electric Cargo Bikes", "pin": 1, "note": "brand" },
      { "text": "Carries Two Kids and the Bags", "note": "benefit" }
    ] },
    { "type": "descriptions", "lines": ["Try one on your own street. Book a test ride this week."] },
    { "type": "paths", "lines": ["cargo-bikes", "family"] }
  ]
}
```

- `platform`: `google` or `meta`.
- `format` (optional): the ad type, which sets the limits and the preview. Google: `search` (the default), `display`, `pmax`, `demand_gen` (headlines of 40); paths and pins are for `search` only. Meta: `feed` (the default), `stories`, `reels` (primary text of 44).
- `title` (optional): one line naming the ad, the ad group and the language. `finalUrl` (optional): the landing page, for the preview.
- `groups`, in any order (the view puts them in the network's order). Google: `headlines`, `long_headlines`, `descriptions`, `paths`, `business_name`. Meta: `primary_text`, `headlines`, `descriptions`, `cta` (the button as Meta lists it: `SIGN_UP` or "Sign up").
- A line is a string, or `{ "text", "pin", "note" }`. `pin` is Google's position: headlines 1 to 3, descriptions 1 to 2; leave it out for no pin. `note` is one short line under the text: the job, the technique, "hypothesis".
- Valid JSON only: double quotes, no comments, no trailing comma, and a line break inside a line written as `\n` (Meta primary text in short lines: `"Line one.\n\nLine two."`; a Google line has none). The chat shows a block it cannot read as plain JSON, so check it before you send it.
- The view counts as Google does (a `{KeyWord:Default}` counts as its default text) and marks a line over the limit. That is a check on your count, not a replacement: count before you write the block.
