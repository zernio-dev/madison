---
name: ad-copy
title: Ad copy
group: Write
argument-hint: the product or page, the platform, and a set (popular, questions, wordsmithing)
description: Write a batch of about 20 ad headlines or lines, each built on a named copywriting technique, from a context sheet filled out of the knowledge base and cut to the platform's limits. Use for copy that is not a whole Google search ad or a whole Meta ad (hooks, taglines, value propositions, sitelinks, callouts, subject lines, landing page lines), for a batch of lines by technique on any platform, and as the writing step of `google-ads-headlines`, `meta-ads-copy` and `ad-creatives`.
---

# Ad copy

Four steps, always in this order: fill the context sheet, read the page, write the lines, offer another batch. Lines written without the first two fall flat. Propose, never publish.

## Step 1: the context sheet

Fill these fields yourself from the knowledge base. Do not interview staff for what the files answer. A field can hold several entries (a few pain points, more than one promise).

| field | filled from |
|---|---|
| Website | the product file › Pages; `assets/references/landing-pages.md` (check "Stale or unsafe as ad destinations") |
| Promise | the product file › Messaging in use; `knowledge/business/positioning-and-messaging.md` › Value propositions in use |
| Pain point | `knowledge/business/icp.md` › What they ask for, in their words; positioning-and-messaging.md › Objections and answers |
| Honest flaw | the product file › What it does › Limits; `knowledge/business/competitors.md` › Where we win and lose |
| Objection | positioning-and-messaging.md › Objections and answers |
| Time to value | positioning-and-messaging.md › Proof points; `assets/copy/value-props-and-proof.md` › Numbers |
| Evidence | `assets/copy/value-props-and-proof.md` › Numbers, Customer stories |
| Category | `knowledge/business/company.md`; positioning-and-messaging.md › The position |
| Main competitors | the product file › Competitors; `knowledge/business/competitors.md` |
| Target account/person | the product file › Who it is for; icp.md › The ICP in one line |
| Target persona | icp.md › Who buys; positioning-and-messaging.md › What to lead with, per audience |
| Notes | all of `knowledge/business/brand-voice.md` (the rules, words to use and to avoid, language, what staff rejected); positioning-and-messaging.md › Standing rules and Claims not to make; `assets/copy/` › Staff decisions on copy |

- The product is the one referenced (`@products/<slug>`) or named in the request; its file is in `knowledge/products/` (list: `knowledge/products/INDEX.md`). With no product named, fill the sheet at company level and say so.
- A field the files cannot answer: ask staff once, then record the answer in that product's file › Messaging in use and add a row to `knowledge/learnings.md`, so it is never asked again. In a job or a scheduled run, leave the field empty and say which one.
- Show the filled sheet above the result, one line per field.

## Step 2: read the page

WebFetch the page the copy sends people to and read how it describes the product, the proof and the numbers on it. The copy promises only what that page delivers. Never take a claim from one of the company's own comparison pages without checking it on the competitor's site.

## Step 3: write the lines

About 20 lines, each labelled with its technique. A set named in the request (`popular`, `questions`, `wordsmithing`) runs that set, two to four lines per technique. With no set named, mix all three and lean on what fits. Pick the strongest angle for each technique instead of forcing a weak one: variety and quality beat an even spread. Every technique is allowed on every platform, the funny and the clever ones included, unless `knowledge/business/brand-voice.md` says otherwise.

The examples are for a made-up bike shop and show the device. Never reuse their words.

**Popular**

| technique | what it does | example |
|---|---|---|
| Antithesis | puts two opposites side by side | "Big load. Small effort." |
| Alliteration | starts three words or more with the same sound | "Built for busy bridges." |
| Metaphor | calls the product something from another world | "A van with two wheels." |
| Personification | gives the product or the problem a human trait | "Your car misses you. Let it." |
| Reveals | starts a known phrase and turns its second half | "Slow and steady wins the parking spot." |
| Self-Aware Ads | admits that it is an ad | "You skipped leg day. Do not skip this ad." |
| Tricky Threes | two normal things, then a third that breaks the pattern | "Carries groceries, two kids and your pride." |
| Wake-Up Call | shows the reader a costly habit | "You paid for parking twice today." |

**Questions** (also uses Wake-Up Call, above, phrased as a question)

| technique | what it does | example |
|---|---|---|
| Call the Bluff | questions a belief that the reader holds | "If cars are faster, why are you still in traffic?" |
| Humblebrag | a question that is also a boast | "Is it still a commute if you enjoy it?" |
| Objections | says the reader's doubt aloud, then answers it | "Hills? That is what the motor is for." |
| Concierge | asks what the reader will do with it | "Where will you park it first?" |
| What If? | shows the better situation, starting with "what if" | "What if the school run was the best part of the day?" |

**Wordsmithing** (also uses Metaphor, Alliteration and Antithesis, above)

| technique | what it does | example |
|---|---|---|
| Analogy | compares it with a familiar thing, with "like" | "Like a tailwind you can switch on." |
| Onomatopoeia | a word that sounds like its noise | "Click. Whirr. Gone." |
| Dialogue | written as a person would say it | "The 'wait, that is a bike?' bike." |
| Rhyme | words that end in the same sound | "More ride, less tied." |
| Anaphora | starts each line with the same word | "No fuel. No fines. No fuss." |
| Pleonasm | repeats on purpose, for weight | "Really, truly, finally home on time." |
| Epistrophe | ends each line with the same word | "Work by bike. Shop by bike. Live by bike." |
| Asyndeton | a list with commas and no "and" | "Load, lock, leave." |
| Allusion | points at something well known | "One small pedal for a parent." |
| Parallelism | repeats one sentence shape | "You bring the kids. We bring the power." |
| Oxymoron | two opposite words that fit | "Seriously playful." |
| Chiasmus | repeats the words in reverse order | "Do not live to commute. Commute to live." |
| Reverse World | turns the usual point of view around | "The traffic is stuck behind you now." |
| Rearrange | moves letters or words so that the mess makes the point | "TRAFIFC. Go around it." |

## Length by platform

Take the platform and the field from the request and write every line to that field's limit. Count with code (Bash: `printf '%s' "line" | wc -m`, or a short script over the set), never by eye. When the run has no shell (a scheduled routine can have none), count by hand, line by line, each character and each space, and write the count next to the line: a wrong count breaks an ad. A line over the limit is rewritten, not trimmed mid-word.

| where the line goes | limits |
|---|---|
| Google search ad (headline 30, description 90, path 15), sitelinks, callouts | `knowledge/platforms/google-ads.md`; the full ad is `google-ads-headlines` |
| Meta ad (first line of primary text 125, headline 27 for Facebook Feed and 40 for Instagram Feed, description 18 on a carousel card) | `knowledge/platforms/meta-ads.md`; the full ad is `meta-ads-copy` |
| Text on an image or a video | `ad-creatives` |
| No platform named (taglines, landing lines, subject lines) | free length, kept tight; no count |

Write in the language of the campaign. Translating is rewriting: the line in another language gets its own wordplay and its own count.

## Longer text

A technique makes a line. When the piece is longer (the body of a Meta primary text, an email, a landing paragraph), open with a technique line and give the rest one of these shapes:

| structure | the questions, answered in order |
|---|---|
| AIDA | What stops the reader? What makes it relevant to them? Why would they want it? What do they do next? |
| PAS | What problem do they have? What does it cost them if it stays? How does the product solve it? |
| Before-After-Bridge | What is their state now? What is it after? How does the product get them from one to the other? |
| 4P | What does the reader see? What do we promise? What proves it? What is the push to act? |
| FAB | What is the feature? What advantage does it give? What benefit follows? |
| Star-Story-Solution | Which customer with a published story? What happened to them? What fixed it? |

## Checks

These are about truth, policy and what staff already decided, not about how plain the line is.

- A line that states a fact (a number, a feature, a price, a customer) traces to a knowledge file, respects the product's "Do not claim" list and positioning-and-messaging.md › Claims not to make. A line resting on nothing in the files is marked **hypothesis** so staff know they are approving a test.
- A capability is claimed only for the cases the product file lists, never for "every" case. A comparison is structural (what the price covers, what is included), not a ratio or a percentage against a competitor's price.
- Prices and free offers follow positioning-and-messaging.md › Standing rules. With no rule there, a line with a price is a labelled variant, and the landing page must show the same price.
- No invented customer, testimonial, statistic or persona. A named customer has a published story (`assets/copy/value-props-and-proof.md` › Customer stories).
- A competitor's name only when `knowledge/business/competitors.md` › Approved for ad text allows it, and then only as a plain comparison, with no feature or price claim in that line. Call the Bluff and Objections work without naming anyone.
- The platform's own rules hold: Google's editorial rules (`knowledge/platforms/google-ads.md`), and on Meta no line that implies a personal attribute of the reader (`knowledge/platforms/meta-ads.md`), which questions and Wake-Up Call lines can trip.
- Every line follows `knowledge/business/brand-voice.md`: its rules, its words to avoid, its language.
- Nothing staff already rejected (`knowledge/business/brand-voice.md` › What staff rejected or corrected; `assets/copy/` › Staff decisions on copy).

## Deliver

1. The context sheet.
2. Lines for a Google or Meta ad (headlines, descriptions, paths, primary text, CTA), in a chat answer: an `ad-copy` block per ad (`knowledge/platforms/ad-copy-block.md`), with the technique, and "hypothesis" where it is one, as each line's `note`. The chat shows the count and a copy button on every line. Sitelinks, callouts, lines for LinkedIn, X or another network, and lines for no platform (taglines, landing lines, subject lines): a table (`#`, technique, line, characters when a limit applies, "hypothesis" where it is one), then a code block with the lines alone, one per line, for pasting. In a job (a proposal, a writeup, a report), no block: see `knowledge/guidelines.md` › Writing ad material.
3. The three you would test first and why, in one line each.

## Step 4: offer another batch

Ask whether they want another batch: a different set, a different promise or pain point from the sheet, or more lines from the techniques that worked.

## After

When staff approve or reject a line, record it under "Staff decisions on copy" in the matching `assets/copy/` file, with the date, who and the reason.
