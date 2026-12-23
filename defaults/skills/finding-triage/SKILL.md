---
name: finding-triage
title: Finding triage
group: Monitor
argument-hint: the alert or finding to judge
description: Decide whether a monitoring finding (spend-pace, zero-delivery, status-flip, cpc-blowout, cpc-drift, budget-limited, frequency, ...) on the Google or the Meta account matters, why it happened and what to change. Use in hourly-triage and daily-review jobs and when staff ask "is this alert real?" or "why did this fire?".
---

# Finding triage

The checks are deterministic and blunt (rules and thresholds in `knowledge/data-sources/google-ads.md` › Checks, or `meta-ads.md` › Checks when `account.platform` is `meta`). Your job is the judgement they lack. Propose, never apply.

In a chat there is no job data. Read the alert with `read_records` (`ref`: `alert/<id>` or `signal/<id>` from the message; without a reference, list the open alerts and take the one they mean). It gives the findings with their evidence and your last review. Then do the steps with the live reads (`listAdAccountCampaigns` with `granularity: "day"`, `listAdAccountActivity`), and say in one line when the numbers moved since the alert.

## Steps, per finding

1. **Read the evidence.** `evidence` against `baseline`, `severity`, `occurrences`, `firstSeenAt`/`lastSeenAt`, `changedThisSweep`. A finding seen once at the edge of its threshold is weaker than one held for hours.
2. **Look for a change that explains it.** Scan the changes for the same campaign (`campaignId`), newest first: `changes.staff` then `changes.platform` (`changes.google` in older inputs; a staff change explains, a platform-made one does not; `monitoring-review` has the rule):
   - `spend-pace` / `zero-delivery`: a budget raise or cut (on the campaign or its shared budget), a bidding strategy or target change, a new or paused campaign, an ad schedule edit. A budget raised 2× makes 2× pace expected. Compare `cpcSoFar` with `usualCpc` first: pace with the usual CPC is volume; pace at several times the CPC is price, and belongs with `cpc-blowout` / `cpc-drift`.
   - `cpc-blowout` / `cpc-drift`: check `goalChangedAt` first (after a conversion goal change, automated bidding can pay far too much for single clicks), then bid strategy or target changes, then the open `term-cpc-outlier` findings for the search terms that paid.
   - `status-flip`: a status change by a person (`actor` is an email) is deliberate; one by Google (policy, learning, limited) is not.
   - A campaign Google upgraded to Demand Gen (`knowledge/platforms/google-ads.md` › Keywords and › Other campaign types) is a Google-made change: triage it as platform, never as a staff decision.
   - `conversion-health`: bid or target changes, conversion action or goal edits (`goalChangedAt`: conversions before and after it count different things, so do not compare CPA across it), tracking (`getEventsDeliveryAccuracy`).
   - `budget-limited` with `pricedOut: true`: the budget runs out on expensive clicks. Never propose a budget raise; the fix is on price (bids, targets, goals, the terms).
   - `user-rule`: an ad rule that a person on your team made raised an alert (made on Madison's Rules page, from words, from a starter rule, or in Zernio). It is not one of Madison's checks: the person chose the limit, so do not judge the limit. Say what the rule saw and what explains it. When `evidence.changes` is set, the rule can change ads itself: look for its change first. Its severity is the alert's own in Zernio: an alert with no severity stays `info`. You cannot change, pause or delete the rule. Madison reads no alert of a rule that a person switched off ("Madison follows this rule" on the Rules page).
   - On Meta (`account.platform` `meta`), per check:
     - `spend-pace` / `zero-delivery`: an ad-set budget edit (ABO) or a campaign budget edit (CBO), a schedule or end date, ads or ad sets paused, an ad in review or rejected, a payment or account issue. A new ad set spends unevenly in its first days.
     - `cpc-blowout` / `cpc-drift`: a bid cap or cost cap change, an audience narrowed, a placement change, an optimisation event change; competition around holidays raises CPM for everyone.
     - `status-flip`: the Meta `effective_status` moved. Changed by staff is deliberate; `DISAPPROVED`, `WITH_ISSUES` or an account issue by Meta is not and stops delivery.
     - `conversion-health` (clicks with no leads): the learning phase after a significant edit (about 50 events a week per ad set), creative fatigue (frequency rising with the CPL), an optimisation event change, the pixel or Conversions API.
     - `frequency`: fatigue when the CPL rises with it on unchanged creatives; expected on a small retargeting audience.
3. **Check the campaign state** in `campaigns`: status, `servingStatus`, `primaryStatusReasons`, budget, bidding.
4. **Verdict.**
   - `real`: unexplained and costing money or delivery. Usually important.
   - `expected`: explained by a deliberate change or by normal behaviour (weekend, learning period after a change). Usually not important.
   - `noise`: weak signal (low baseline volume, one hour, provisional conversions). Not important.
   Severity `critical` with verdict `real` is always important. A CPA above the campaign's `targetCpa` matters; on an account with no target no cost per result makes a finding important on its own, because the return is not measured.
5. **Fix.** `action` is a verb and a value ("Lower daily budget to 40", "Add 'free' as a phrase negative"); `target` names the object (campaign name and id, ad group, keyword); `rationale` is one sentence with the number behind it. Use null when nothing should change, which is right for most `expected` and `noise`.
6. **Previous review.** Keep your earlier verdict unless the data moved. Feedback `agree` confirms it. `disagree` with a note is a correction: apply it and mention it; `disagree` without a note means weigh it and look again.

## Writing

One reader, the ads owner. `cause` is one line. `explanation` is two or three sentences with the numbers that decide it. Money in the account currency. No hedging paragraphs, no restating the finding title.
