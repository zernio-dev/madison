---
name: charts
title: Charts
group: Analyse
argument-hint: the metric, the campaigns and the period to draw
description: Show metrics visually in the chat with the render_chart tool. Use when staff ask how a metric evolved (CPC, clicks, spend, conversions over time) or to compare campaigns, accounts or channels, and a picture says it faster than numbers.
---

# Charts

`mcp__madison__render_chart` draws a chart in the chat at the point where you call it. It takes a small spec, checks it, and answers "Chart shown to the user." or the problems to fix. Fix them and call again.

## When to chart

- A trend over time: `line` (or `area` for volumes that add up, with `stacked: true`).
- Comparing campaigns, accounts or channels: `bar`; `orientation: 'horizontal'` for rankings or long names.
- One or two numbers: no chart, say them.
- Exact values matter: a markdown table, not a chart.
- No pie charts: compare with bars.

## Build the data

1. Pull the rows with the MCP servers (`knowledge/data-sources/INDEX.md` says which one).
2. Compute derived metrics yourself, per bucket: CPC = cost ÷ clicks, CTR = clicks ÷ impressions as a percent (12.5 means 12.5%), CPA = cost ÷ conversions. A bucket with no clicks gets `null`, not 0.
3. Bucket to day or week so the chart stays under 500 rows. Up to 6 series.
4. One row per x value, keyed by the x key and each series key:
   `{ "date": "2026-10-01", "cpc_brand": 1.21, "cpc_generic": 0.84 }`. Time x values are ISO dates.

## The spec

```json
{
  "type": "line",
  "title": "CPC by day, top Google campaigns",
  "subtitle": "Last 30 days",
  "x": { "key": "date", "type": "time" },
  "series": [
    { "key": "cpc_brand", "label": "Brand", "format": "currency" },
    { "key": "cpc_generic", "label": "Generic", "format": "currency" }
  ],
  "data": [{ "date": "2026-09-15", "cpc_brand": 1.21, "cpc_generic": 0.84 }],
  "currency": "USD",
  "source": "Google Ads, Sep 15 to Oct 14"
}
```

- Title ≤ 120 characters; say what is plotted.
- `format`: `number` (default), `currency` (uses `currency`, default USD: set it to the account's, guidelines › Conventions) or `percent`. At most two formats, one per axis.
- Use `axis: 'right'` only for a second unit, for example CPC against clicks. Never for two series of the same unit.
- Always fill `source` with the data and the date range. It is the chart's caption, not a source line under the answer (guidelines › Shape of an answer).

## The reply

One sentence of conclusion, then the chart, then the notable numbers (peaks, changes, outliers). Don't repeat the data as a table unless asked.
