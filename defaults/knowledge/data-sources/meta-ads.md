---
title: The Meta Ads account: how Madison reads and watches it
description: What a result is on Meta, how far Meta's claimed value can be trusted, the checks with their default thresholds, and what Meta changes by itself.
updated: 2026-12-14
---

# Meta Ads: reading the account, checks, changes

The account's id, currency and time zone are in `CLAUDE.md` › Ad accounts. A Meta day is a day in the ad account's time zone: say so when that differs from the company's.

## Results and the claimed value

- In the monitoring data, `conversions` on Meta are the account's leads: the action types of `leadActions` in its settings, else Meta's standard lead actions (`lead`, then the instant-form and pixel lead keys). If the company's ad sets optimise for another event, say it: those counts are then not the result the company pays for. Read the right event with `queryMetaAds`.
- Madison does not measure the return: the cost per result is a plain figure, and no campaign is good or bad because of it.
- The value that Meta reports is Meta's claim. It includes people who only saw the ad (view-through), and it can include sales that the ad did not cause. When you quote it, show the 7-day click part beside the total, and name the attribution window. Never use it alone to argue for more budget.
- Treat the last two days of any series as incomplete. The checks wait one day on Meta.

## Checks

These are the defaults; the company can change them in `madison.yaml`, which you cannot read. `spend-pace`, `zero-delivery`, `status-flip`, `cpc-blowout`, `cpc-drift` and `conversion-health` work as on Google (google-ads.md › Checks), with these differences:

| check | on Meta |
|---|---|
| `status-flip` | reads Meta's `effective_status`: `DISAPPROVED`, `WITH_ISSUES` and a billing problem are critical |
| `conversion-health` | usual clicks and no leads for 2 final days |
| `spend-pace` | no rule for twice the daily budget: the budget can be on the ad sets |
| `cpc-blowout` | from 20 spent in the hour, with no rule for a share of the budget |
| `frequency` | more than 2.5 impressions per user in 7 days |

Not on Meta: impression share, search terms, keywords, ad strength. The keyword audit works on Google only.

## Platform changes and staff changes

Changes come from the account's activity log. A row with the actor `Meta` (actor id `0`) is Meta's: learning, delivery and policy events, rejected ads, automated rules. An audience sync that Zernio runs is nobody's decision. Anything else is staff.

## Reading Meta

- **Learning phase.** A significant edit sends the ad set back into learning. It needs about 50 results in the week after the edit to leave it (`knowledge/platforms/meta-ads.md` › Delivery). Cost per result and pace are noisy while it learns.
- **Where the budget is.** With ad set budgets each ad set spends its own. With a campaign budget Meta moves spend between ad sets, so a pace finding on one ad set can be Meta moving money.
- **Fatigue.** Frequency that rises with the cost per result on unchanged creatives asks for new creatives, not for budget. A small retargeting audience has a high frequency by design.

## Data

Campaigns and the ad tree: `listAdAccountCampaigns` with `include: "ads"`. By country, placement, level or day: `queryMetaAds`. An ad set's targeting: `getAdSet`. The live activity log: `listAdAccountActivity`. All are in zernio-mcp.md.
