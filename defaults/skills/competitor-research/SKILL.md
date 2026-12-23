---
name: competitor-research
title: Competitor research
group: Research
argument-hint: the competitor's name or domain, and what you want to know
description: Research a competitor for paid acquisition: what they claim, how they price, which ads they run, which searches their pages are about, and where the company can win. Use when staff ask "what is X advertising?", "how do we compare with X?", "should we run a competitor campaign?" or name a competitor's domain.
---

# Competitor research

The output is what to do about a competitor in the ad accounts, with the evidence. Not a profile of the company. Propose, never apply.

## Start from what is already known

`knowledge/business/competitors.md` has the competitors with their prices and the angle that holds, which brands the account bids on, paused or excluded, and why, and what is approved for ad text. Check that last section before you propose any ad that names a brand. If the competitor is there, the research starts from that file and tests whether it still holds. A claim on the company's own comparison page is not evidence: check the competitor's own site.

When the request names a product (`@products/<slug>`), the research is about that product's competitors: start from `## Competitors` in its file, and record what you learn there as well as in `competitors.md`. The research tools are the rows of `knowledge/tools.md` › Research tools.

## Evidence, in this order

1. **Their own site.** WebFetch the homepage, the pricing page and the page for the feature in question. Record verbatim: the headline, who they say they are for, the price mechanics, the limits. Dated, with the URL. This is the only source for what they claim today.
2. **Our own account.** Search terms that contain their name, and what those clicks did (`listAdAccountSearchTerms`, zernio-mcp.md). If the account has competitor ad groups, their numbers are the best evidence of whether the brand's searchers buy.
3. **Their ads.** `searchAdLibrary` (zernio-mcp.md › Ads reads) with `platform: "meta"`, their name as `q` and the countries that matter: what the ads say, since when they run, and how many there are. Check that the page name in each row is theirs. Meta shows an ad only when it ran in the EU or the UK in the last year. An empty answer is "none found there", never "they do not advertise".
4. **The searches around them.** The Google keyword planner through the Zernio MCP, in two calls:
   - `readKeywordHistoricalMetrics` with their brand terms ("x", "x alternative", "x pricing"), to size a competitor campaign;
   - `generateKeywordIdeas` with their feature or pricing page as `seedUrl`, to see the searches that Google connects with that page.

**What nobody can read:** the keywords they pay for, their spend and their results. Say it in one line when staff ask for it, and give the nearest evidence: their ads, the pages these ads name, and the searches around those pages. Never present an idea of the planner as a keyword that they bid on. Google's own archive (adstransparency.google.com) shows their search ads: give staff that address, because you cannot read it.

## Reading it

- **Do their searchers fit?** A brand's searchers mostly want that brand's kind of product (`icp.md`). Volume on "x alternative" matters only if the alternative they want is what the company sells.
- **Where is the company concretely stronger?** Only differences a page of ours states and theirs confirms today: a feature they lack, a price mechanic. Quote both sides. "Cheaper" needs the case it holds for.
- **Where are they stronger?** Say it. A proposal that ignores it wastes money.
- **What do their ads and pages tell us?** The intents they write for that the company has a page for and no campaign: those are keyword ideas (`keyword-research`), with their page as the bar to beat.

## Deliver

1. The answer to what was asked, in two sentences.
2. A comparison table limited to what decides it: who it is for, price mechanics, the features in question, with a source per cell.
3. What they advertise: a short table of their ads (the message, running since, the page it names), and the searches around their pages with volume and CPC.
4. What to do: bid on their brand or not (and with which page), keywords to add, an angle for copy, or nothing. Each with the number behind it.
5. The date the facts were read, in one line. The URLs sit in the table's cells; no source list at the end (guidelines › Shape of an answer).

## Limits

- A competitor's name as a keyword is allowed on Google. In ad text it needs an approval in `knowledge/business/competitors.md` › Approved for ad text, and then only as a plain comparison ("Acme alternative"), with no feature or price claim in that line.
- No comparative claim without proof on our landing page.
- New facts about a competitor (a price change, a feature they added, an angle that stopped being true) go into `knowledge/business/competitors.md` with the date and the URL, staged for staff to publish. A claim on one of the company's own pages that you find to be wrong goes there too.
