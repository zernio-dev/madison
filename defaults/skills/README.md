# Default skills

One folder per skill, each with a `SKILL.md`. The agent sees them in `.claude/skills/`. They ship with Madison and are the same for every company.

To change one for your company, put a file with the same path in your company folder: `skills/<skill-name>/SKILL.md` there replaces the default. A new folder there adds a skill. A change to a skill that staff publish in the chat is written to the company folder too, never here.

`SKILL.md` starts with frontmatter, then the instructions:

| field | for |
|---|---|
| `name` | the folder name; what follows `/` in the chat and `@skills/` in a reference |
| `title` | the name shown in the chat menus |
| `group` | the menu section: Write, Research, Analyse, Plan, Monitor, Platforms |
| `argument-hint` | what to type after the command, shown as a hint |
| `description` | what the agent sees when it decides to load the skill, so say when to use it. Its first sentence is the line in the menu |
| `user-invocable: false` | optional: keeps a skill out of the `/` menu (it stays an `@` reference) |

Skills are procedures. What is true (the business, the platforms, the data sources) is in `knowledge/`, and material to use (logos, colours, copy) in `assets/`. A skill names the files it needs and does not repeat them.

The unattended jobs use four of these by path: `finding-triage`, `monitoring-review`, `weekly-review`, `keyword-audit`. Do not rename them.

## Skills

Write
- `ad-copy`: about 20 lines per batch, each on a named technique (three sets: popular, questions, wordsmithing), from a context sheet filled out of the knowledge base, cut to the platform's limits. The writing step of the three below.
- `google-ads-headlines`: a complete responsive search ad: 15 headlines, 4 descriptions, paths, pin advice, counted.
- `meta-ads-copy`: primary text, headline, description and CTA for Meta, as variants by angle.
- `ad-creatives`: creative briefs for image, carousel and video ads with sizes and brand assets. Madison cannot render them.

Research
- `keyword-research`: new keywords: seeds, sizing with Google's keyword planner, intent filter, ad groups, match types, negatives for a new campaign. Waste in running campaigns is `keyword-audit`.
- `competitor-research`: what a competitor claims, charges and advertises, the searches around its pages, and where the company can win.

Analyse
- `campaign-analysis`: how a campaign or the account performs, why a number moved, and what to change. A full review by area is `account-audit`.
- `keyword-audit`: the weekly keyword audit: a verdict per keyword and search term, the money lost and the narrowest fixes (keyword-audit jobs).
- `charts`: when and how to draw metrics in the chat with `render_chart`.
- `account-audit`: a full review of one ad account by area (tracking, structure, bidding, budget, keywords, creative, pages, settings): a verdict, a table per area, five ranked actions. No score.
- `landing-audit`: a landing page against the ads that send traffic to it: continuity, claims, price, CTA, friction, its conversion rate, fixes ranked.
- `tracking-audit`: conversion tracking end to end: the event contract, one event traced from the site to the platform, dedup, consent, comparability of windows, defects ranked. A `conversion-health` alert goes to `finding-triage` first.

Plan
- `company-brain`: builds the company folder (CLAUDE.md, madison.yaml, knowledge/business, products, assets) in the layout of examples/company from a few questions, the website and the ad accounts; unknown facts become open questions. Also in plain Claude Code, with `scripts/check-brain.mjs` to check the result.
- `experiment`: design and read out an experiment: the decision, one variable, the unit, the metric, guardrails, duration computed from the baselines, the stopping rule; then the effect and the decision.
- `budget-pacing`: budget allocation and pacing against the plan, judged at the margin, with the unit economics behind it (formulas, inputs mapped to sources, base, downside and upside).

Monitor
- `finding-triage`: decide whether a monitoring finding matters, its cause and a proposed fix (hourly-triage and daily-review jobs).
- `monitoring-review`: what reaches a person: alerts (staff vs Google rule, the alert bar), the watchlist, the daily brief and digest, campaign notes (hourly-triage and daily-review jobs).
- `weekly-review`: the weekly ads review of Google or Meta: the headline and actions for next week, the report (noticing, fyi, one read per campaign, changes worth revisiting), continuity from last week, campaign notes (weekly-review jobs).

Platforms
- `google-ads`: structure, planning a build, diagnosis and GAQL.
- `meta-ads`: structure, learning phase, diagnosis and how far Meta's numbers can be trusted.

## Adapted material

Parts of `google-ads`, `meta-ads`, `keyword-audit`, `campaign-analysis`, `ad-creatives`, `account-audit`, `experiment`, `budget-pacing`, `landing-audit` and `tracking-audit`, and of the platform files for Google and Meta, adapt checks and rules from the open-source plugin claude-ads (https://github.com/AgriciDaniel/claude-ads, MIT licence), rewritten for Madison.
