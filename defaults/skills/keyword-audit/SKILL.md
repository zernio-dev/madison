---
name: keyword-audit
title: Keyword audit
group: Analyse
argument-hint: the campaign, or nothing for the whole Google account
description: Review the weekly keyword audit: a verdict on each keyword we bid on and each search term Google matched (mistake, watch, fine), the money lost and the narrowest fixes. Use in keyword-audit jobs and when staff ask "which keywords are wasting money?" or "what should we negate?".
---

# Keyword audit

One reader, the ads owner. The checks already flagged what crossed a number (`signals`: `keyword-waste`, `search-term-waste`, `negative-conflict`, `off-brand`, `term-cpc-outlier`); your job is the judgement the numbers cannot make: is this intent one the company can serve, and is the money behind it lost. Quote numbers as given, in the account's currency. Propose, never apply.

## In a chat

No tool reads the whole stored audit; `read_records` reads one row of it (`keyword/<id>` in the message). Read the last 28 final days with `listAdAccountSearchTerms` and `listAdAccountKeywords`, and the negatives (`knowledge/data-sources/zernio-mcp.md`). Judge the biggest spenders with the rules below. Answer with a table (keyword or search term, spend, conversions, verdict, change), with no item ids and no field names.

## What the company sells

Read `knowledge/business/company.md`, `knowledge/business/icp.md` and `knowledge/products/INDEX.md` first. They say what the company sells, who buys it, and which searches fit. `icp.md` › Who not to pay for lists the searchers to keep out. `knowledge/business/products-and-pricing.md` says which products lead; facts staff stated in passing are in `knowledge/business/facts.md`. A fact staff state in a chat about positioning or a competitor goes into `facts.md` and the business file it corrects.

## Items

A classifier may have judged the intent of an item already: `intent` is its read of the text (a product, competitor or off-intent, with its confidence), and `classifierVerdict` the verdict it set, or null. On an item with a `classifierVerdict` write only the one-line `reason` and the narrowest `action`; the app keeps that verdict and `lostAmount` whatever you send. Your judgement goes where the classifier's stops: the spend on fitting items that a check flagged, and the items with no `classifierVerdict`, which get the verdicts below. `lostAmount` is in the account's currency, whatever its name says.

- If a verdict of the classifier looks wrong to you (a competitor, or a search that fits), say so in the summary, naming the brand, so staff can add it to `knownCompetitors` in the company's settings.
- **mistake**: the intent is one the company cannot serve, or the keyword positions the brand where it does not want to be, whatever it converts; or an expanded search term where the ad shown over-promises (`headlines`). `lostAmount` is its spend when the clicks were money thrown away.
- **watch**: the intent is borderline or the numbers are too thin to call (a few clicks, no conversions yet); say what would settle it.
- **fine**: intent fits; a flag on a fine item (a costly click on a converting term) gets one line on why it stands.
- A search term `negated` or with status `EXCLUDED` is already blocked: judge it only when the money was lost before the block, and never propose the same negative again.
- `action` is the narrowest change that stops the loss: an exact negative before a phrase one, ad group before campaign before account, `narrow-match-type` before `pause-keyword` for a keyword whose core intent fits. `add-keyword` for a converting expanded term worth bidding on directly. `none` or null when nothing should change.
- Keep `reason` to one line with the number that decides it.

### Negative conflicts

A `negative-conflict` item is confirmed only when both hold: the negative is in scope (same ad group, same campaign, a shared list attached to that campaign, or account level; a sibling ad group's negative or an unattached list blocks nothing) and it matches the keyword's text under the negative's own match type (negative exact blocks only that text, negative phrase the text in order, negative broad all its words in any order). A negative that removes only some of a phrase or broad keyword's searches is routing, not a block. Near-identical spellings are a "possible conflict", never a confirmed one.

Sanity checks before reporting self-blocking: a conflict that pairs a keyword with itself, a blocked count equal to the negative count, or a keyword total equal to positives plus negatives means the inventory mixed negatives into keywords. Rebuild it as `knowledge/data-sources/zernio-mcp.md` › GAQL query › Keyword and negative inventory says before writing a verdict. Duplicate keywords across campaigns are not "bidding against yourself": Google serves one; the search terms show which campaign it was.

### Before proposing a negative, or a list of them

What this account already learned is in `knowledge/business/ad-account-history.md`. Rules that hold in any account:

- Score the negative against the search terms weighted by spend, and against every term, not only the ones with spend. A check against the keywords is not enough: a short broad negative can pass it and still block the best queries.
- Check it against the keywords of every campaign the list is attached to before it is published, and again when a list is attached to a new campaign.
- Negatives do not expand to close variants: spell the plurals and the stems. Use exact for a bare ambiguous word; phrase or broad there removes buyers.
- A word that looks like junk can convert ("free", "cheap", "used"). Judge it per campaign on its own numbers, never wholesale, and look for the words `icp.md` names as buyers' words.
- The leak can sit inside converting terms. When junk and conversions share a root, the negative that removes the junk removes the conversion: say so and let staff choose.
- Other languages need their own words, with and without accents.
- The search terms report shows only part of the spend. Reconcile visible spend against the campaign's total and say what share the verdict rests on.
- A negative repeated in every ad group decays as groups are added; a block that depends on an entity staying paused is not a block. Prefer the list or the campaign level once the scope is certain.

## Summary

Markdown, short. Lead with the total money lost (the sum of the item `lostAmount` you stand behind) and the three changes worth making first, then the off-brand keywords, then what changed since `lastAudit` (a mistake fixed, one still costing money). Never retype the tables the page shows.

## Continuity

`lastAudit` holds your previous summary and its mistakes: a mistake that is still spending gets said plainly, one that was fixed gets one line. Do not repeat last week's summary when nothing moved.
