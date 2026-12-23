---
name: keyword-research
title: Keyword research
group: Research
argument-hint: a product (@products/...), feature, page or campaign, and the country
description: Build a keyword list for a product, a campaign, a feature or a landing page: seeds, sizing with Google's keyword planner, intent filtering, ad groups, match types and negatives. Use when staff ask for keywords, keyword ideas, search volume, what people search for around a feature, or the negatives for a new campaign. Waste among the keywords and search terms of a running campaign is `keyword-audit`.
---

# Keyword research

The output is a list someone can build from: grouped by intent, sized, with match types and negatives, and nothing the account already bids on. Propose, never apply.

## What fits

Read `knowledge/business/icp.md` first. A search fits when the buyer it describes could have typed it. It does not fit when the searcher wants something else: a free thing the company does not give, a job, a tutorial, another meaning of the word. `icp.md` › Who not to pay for lists those searchers; their words are negatives, not keywords.

## When the request names a product

`/keyword-research @products/<slug>` means: research that product. Its file (`knowledge/products/<slug>.md`) is the brief, so read it first and take from it:

- what it is and who it is for: the intent filter for this research. Its limits and its "Do not claim" list filter too: an intent the product cannot serve is out, whatever its volume;
- `## Pages`: the landing page each ad group will send to. No page for an intent means no ad group for it, and that gap is worth one line in the answer;
- `## Competitors`: the brands whose "alternative" searches may fit;
- `## Search demand and keywords`: what was already sized, with dates. Start from it and do not repeat a lookup less than about three months old;
- `## In the ad accounts`: the campaigns that already advertise it, whose keywords and search terms step 2 reads.

When the research is done, write the result back into `## Search demand and keywords` of that file: the rows `| keyword | volume | cpc | competition | country | date |` for the keywords worth keeping, one line on what was dropped and why, and set `updated`. That edit is staged for staff to publish, and the next research starts from it. No product named: work from the page or campaign given, and ask which product it belongs to only if the answer changes the intent filter.

## Research tools

The tools to research with are the rows of `knowledge/tools.md` › Research tools, all free. The numbers come from Google's keyword planner through the Zernio MCP, so they need a connected Google Ads account. Without one, build the list from the pages and the buyer's words, leave the number columns empty, and say in one line that nothing is sized.

The planner's `keywordMetrics` (zernio-mcp.md › Ads reads): `avgMonthlySearches` is the volume. The CPC is `averageCpcMicros`, or the low and high bid for the top of the page, divided by 1,000,000, in the account's currency. `competitionIndex` (0 to 100) is how many advertisers bid. It does not say how hard it is to rank without ads.

## Steps

0. **What is already known.** Read the product's file and `knowledge/business/keyword-research.md` before any tool call: volumes, CPCs and search-result readings already taken, and the terms that looked good and were not. Do not read again a number that is there and recent enough for the decision; say its date. Add what this research finds to that file (guidelines › Learning).
1. **Scope.** The page or feature, the campaign it is for, the country and language (the campaign's; ask when there is no campaign). One landing page per ad group: if no page answers the search, say so before sizing anything (`assets/references/landing-pages.md`, which also lists the pages that are stale or unsafe for ad traffic).
2. **What the account already has.** `listAdAccountKeywords` and `listCampaignNegativeKeywords` for the campaign, and the last 30 days of `listAdAccountSearchTerms` (zernio-mcp.md). Converting search terms that are not keywords yet are the best seeds there are, and cost nothing.
3. **Seeds, on paper first.** Twenty at most, across: the category ("cargo bike"), the job ("carry kids by bike"), the feature ("electric cargo bike long range"), the buyer ("family bike"), and alternatives to a named competitor only when `knowledge/business/competitors.md` lists it for this product; its section "In the ad accounts" says which brands are already bid on, which were paused as waste and which are excluded.
4. **Size them in one call.** `readKeywordHistoricalMetrics` with every seed in `keywords`, the campaign's country in `countries` and `includeAverageCpc: true`. A keyword with no numbers in the answer has too few searches for Google to show: say "no data", not zero.
5. **Expand once, where it pays.** `generateKeywordIdeas` with the seeds that have real volume and fitting intent as `seedKeywords`, and the landing page as `seedUrl`; `pageSize` 50. For a competitor's angle, a second call with their page as `seedUrl`. The ideas come with their numbers, so do not size them again.
6. **Filter by intent.** Drop anything whose searcher is not the buyer, whatever its volume. When unsure who searches a term, look at what the web shows for it (`WebSearch`, when you have it): if the results are consumer apps or tutorials, it is out. Without a web search, put the term under "left out" with the doubt.
7. **Group and assign match types.** One ad group per intent, 5 to 15 keywords each, all answerable by the same ad and page.
8. **Negatives.** From the irrelevant search words in `icp.md`, from waste in the search terms, and from the meanings you filtered out in step 6.

The whole research fits in three to five planner calls. Never loop over keywords, never page through the ideas, never repeat a call with a slightly different seed list.

Intent traps:

- A head term often belongs to another audience than its long tail. Size the words the buyer types, not the biggest related word.
- A competitor's bare name is mostly its own customers on their way to log in; "<brand> alternative" and "<brand> pricing" are the buyer's forms.
- Check that the vocabulary exists: the phrases the company uses on its own pages may have no searches at all.
- A keyword for something the product does not do is removed, however good the volume.

## Match types

- **Exact** for proven terms: converting search terms, the category head terms, anything expensive.
- **Phrase** for a theme you want variations of.
- **Broad** only in a campaign bidding on conversion value with a clean negative list, and say that it needs watching in the search terms report.

## Deliver

1. One line: how many keywords, in how many ad groups, total monthly volume, the CPC range.
2. A table per ad group: keyword, match type, volume, CPC (with its currency), competition, why it fits (three words). Then the landing page for that group.
3. Negatives in a table: term, match type, level (account list, campaign, ad group), why.
4. What you left out and why, in two or three lines, so nobody re-adds it.
5. The country and the date of the figures. No source line (guidelines › Shape of an answer).
6. For a product: one line saying its file was updated and is waiting under Changes.

Volumes are Google's rounded averages for the countries you asked; say so once. High competition means a dearer click, not a bad keyword: the intent decides.

## Next

Headlines for a group: `google-ads-headlines`. Waste in the current keywords: `keyword-audit`.
