---
title: Knowledge index
description: The router. Which file answers which kind of question, across knowledge, assets and skills. Loaded into every session.
updated: 2026-12-14
---

# Knowledge index: which file answers what

Find the row, read the file it names, then work. One read, not a search. Data questions (numbers, changes, findings) go through the routing table in `knowledge/data-sources/INDEX.md`, which is also in your context.

## About you

| question | file |
|---|---|
| What can Madison do, which skill and tools does a task use, what can it not do | `knowledge/capabilities.md` |
| Which tools exist, which only read, what jobs may call | `knowledge/tools.md` |
| What to record as a learning, where and how; what staff taught Madison, when and from whom | `knowledge/learnings.md` |
| What to do with a `/` command or an `@` reference in a message | `knowledge/commands-and-references.md` |

## About the company

| question | file |
|---|---|
| What the company is, its sites, its people, its history | `knowledge/business/company.md` |
| One product in depth: what it does, who it is for, its pages, messaging, competitors, researched keywords, what shipped | its file in `knowledge/products/` (list: `knowledge/products/INDEX.md`); in the chat `@products/<slug>` |
| Pricing across products, limits, what is free | `knowledge/business/products-and-pricing.md` |
| Who buys: segments, use cases, signs of a good or a poor lead | `knowledge/business/icp.md` |
| Competitors and the angle against each; what may be said in an ad | `knowledge/business/competitors.md` |
| Value propositions, proof points, what to lead with per audience, claims not to make | `knowledge/business/positioning-and-messaging.md` |
| How the company writes: voice rules, real examples, words in use | `knowledge/business/brand-voice.md` |
| Targets: the goal, the budget rule, the return metric, the current plan | `knowledge/business/goals-and-targets.md` |
| What staff have stated in passing, dated (ownership, decisions, quirks of the traffic) | `knowledge/business/facts.md` |
| Why a campaign exists or was paused, what bidding and brand tests showed | `knowledge/business/ad-account-history.md` |
| Search volumes, CPCs and search results already researched, per product | `knowledge/business/keyword-research.md` |

## About the ad platforms

| question | file |
|---|---|
| Google Ads formats, character limits, asset sizes, policy rules for ad text | `knowledge/platforms/google-ads.md` |
| Meta formats, text lengths, placements and sizes, policy rules | `knowledge/platforms/meta-ads.md` |
| Rules for all ad material; the `ad-copy` block for ad text in the chat | `knowledge/platforms/ad-copy-block.md` |
| How Madison reads and watches the Google account: conversions, checks, change history | `knowledge/data-sources/google-ads.md` |
| How Madison reads and watches the Meta account: results, the claimed value, checks | `knowledge/data-sources/meta-ads.md` |
| LinkedIn: Thought Leader Ads, formats, tracking, targeting, policy | `knowledge/platforms/linkedin-ads.md` |
| X: what to check before ads start, policy | `knowledge/platforms/x-ads.md` |

## Assets

Logos, colours, fonts, visual style, live headlines and CTAs, value props and proof, landing pages to send an ad to: `assets/INDEX.md` has one row per file.

## Skills: the procedure for each kind of task

| task | skill (`.claude/skills/<name>/SKILL.md`) |
|---|---|
| Headlines and descriptions for a Google search ad | `google-ads-headlines` |
| Primary text, headline and description for a Meta ad | `meta-ads-copy` |
| Any other copy, or a batch of lines by technique for either | `ad-copy` |
| New keywords for a campaign or a feature, with volume, match types and negatives | `keyword-research` |
| A creative brief for an image or a video ad | `ad-creatives` |
| How a campaign or the account performs, why a number moved, what to change | `campaign-analysis` |
| What a competitor claims, charges and advertises, and the searches around its pages | `competitor-research` |
| Working in Google Ads: structure, campaign types, bidding, diagnosis | `google-ads` |
| Working in Meta Ads: structure, learning phase, reading Meta's claims | `meta-ads` |
| Which keywords waste money | `keyword-audit` |
| Is a monitoring finding real, and why did it fire | `finding-triage` |
| What needs a person today: alerts, the brief, the watchlist, notes | `monitoring-review` |
| The weekly ads review | `weekly-review` |
| Drawing a chart in the chat | `charts` |
| A full review of one ad account, area by area | `account-audit` |
| Designing or reading out an A/B test or campaign experiment | `experiment` |
| Budget allocation, pacing against the plan, unit economics | `budget-pacing` |
| A landing page against the ads sending traffic to it | `landing-audit` |
| Is tracking right: the event chain, dedup, consent, windows | `tracking-audit` |
| Build my brain: fill in the company's files from questions, the website and the ad accounts | `company-brain` |

## When no row fits

Grep `knowledge/` and `assets/` for the word: every file opens with a `description` line saying what it answers. If nothing has it, say so, and if staff then tell you, record it (guidelines › Learning).
