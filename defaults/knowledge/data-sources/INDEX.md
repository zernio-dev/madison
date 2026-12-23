---
title: Data sources: where to look
description: The data routing table: which source and tool answers which question about numbers, changes and findings. Loaded into every session.
updated: 2026-12-22
---

# Data sources: where to look

Read the row that matches the question, then the file it names, then call the tool. One file read, then data calls. No discovery calls, no code reads.

The company's ad accounts, with their ids, currency and time zone, are in `CLAUDE.md` › Ad accounts. If they are not there, `listAdAccounts` through the Zernio MCP gives them: use it once, and record what it says.

Zernio's MCP server is the only server you have. `read_records`, a tool of Madison, reads what the app shows of alerts and reports. What neither answers is in the app, or staff know it: the table says which. Say so in one line, and do not look for a way around it.

## Routing table

| question | source | what it does not give | recipe |
|---|---|---|---|
| Spend, clicks, impressions, conversions by campaign, ad or day | Zernio MCP `listAdAccountCampaigns`, `listAdAccountAds` | | zernio-mcp.md › Ads reads |
| Account totals per day | Zernio MCP `getAdAccountMetrics` | | zernio-mcp.md › Ads reads |
| Current campaigns, budgets, statuses | Zernio MCP `listAdAccountCampaigns` | | zernio-mcp.md › Ads reads |
| Impression share, share lost to budget and to rank | Zernio MCP `queryGoogleAds` | | zernio-mcp.md › GAQL query |
| Search terms, wasted spend on terms | Zernio MCP `listAdAccountSearchTerms` | | zernio-mcp.md › Ads reads |
| Anything else inside Google Ads (keywords, assets, ad strength, policy, bidding) | Zernio MCP `queryGoogleAds` with a GAQL query | | zernio-mcp.md › GAQL query |
| Meta numbers by country, placement, level or day | Zernio MCP `queryMetaAds` | | zernio-mcp.md › Meta insights query |
| What changed in an account, and who changed it | Zernio MCP `listAdAccountActivity` | on Google the last 28 days only; older changes are in the app | zernio-mcp.md › Ads reads |
| Open alerts, "is anything wrong", "what needs me today" | `read_records` without `ref`; then `ref` of an alert for its findings and their evidence | findings that made no alert: they are on the Signals tab of Monitoring | the `finding-triage` skill |
| What Madison said about a campaign, the staff note on it | `read_records`: the last brief and weekly review say it per campaign | the staff note: it is in the app; ask staff when it decides the answer | |
| The daily brief and its watchlist, the weekly review, recent alerts | `read_records` without `ref` lists them; `ref` reads one whole | chats only | |
| A campaign's CPA, 7-day windows, the trend | Zernio MCP `listAdAccountCampaigns` with `granularity: "day"`: compute the windows from the daily series | | zernio-mcp.md › Ads reads |
| Did the last sweep run | the app's health card: no tool reads it | | |
| Did a conversion reach an ad platform | Zernio MCP `getEventsDeliveryAccuracy`, `listTrackingConversionActions` | | `tracking-audit` |
| Keyword volume, competition, bids and ideas | Zernio MCP `readKeywordHistoricalMetrics`, `generateKeywordIdeas` | how hard it is to rank without ads | zernio-mcp.md › Ads reads |
| What a competitor advertises, and the words its pages are about | Zernio MCP `searchAdLibrary` (chats only), `generateKeywordIdeas` with the page as `seedUrl`, and `WebFetch` on its pages | the keywords it pays for and what it spends: nobody but the competitor sees them | zernio-mcp.md › Ads reads |
| Posts, accounts and social analytics | Zernio MCP | | zernio-mcp.md › Non-ads coverage |
| Signups, customers, revenue, the cost of a new customer | no tool reads them | ask staff for the number, and say who gave it | |

## Discovery budget

Calls that only look for names (`search_operations`, `docs_search`) are discovery. Use one only after a documented name fails, once. Then fix the file that was wrong.
