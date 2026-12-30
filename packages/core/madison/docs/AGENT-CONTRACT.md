# Madison agent contract

What `madison-agentd` (`apps/server/` in this repo) reads and answers for each job. "The app" is the web app (`apps/web/`), with its logic in `packages/core/madison/`. The app side is `packages/core/madison/jobs/contract.ts` (results), `packages/core/madison/services/read-*-input.ts` (inputs). The agent must mirror the result schemas in `packages/jobs/src/results.ts` and carry a prompt per kind (`packages/jobs/src/index.ts`).

## Jobs

| Kind            | Asked                                                                                                                                                      | Input reader                                  | Result                                                                      |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------- |
| `hourly-triage` | after an hourly sweep when the gate sees a problem that opened, escalated, moved or went stale, and on `Review` from an alert                              | `readHourlyTriageInput`                       | `findings[]` (a review per signal), `feedItems[]` (alerts only), `notes[]`  |
| `daily-review`  | after the daily sweep                                                                                                                                      | `readReportSnapshotInput({ kind: 'daily' })`  | `findings[]`, `feedItems[]` (one `brief`, alerts), `report`, `notes[]`      |
| `weekly-review` | after the weekly sweep                                                                                                                                     | `readReportSnapshotInput({ kind: 'weekly' })` | `feedItem` (kind `weekly`), `report`, `notes[]`                             |
| `keyword-audit` | after the weekly sweep stored the week's keyword audit (before the weekly review), and on `Ask Madison to review` from the Keywords tab (`params.auditId`) | `readKeywordAuditInput`                       | `summary`, `lostAmount`, `campaigns[]`, `items[]`, `proposals[]`, `notes[]` |

## Accounts

Madison watches at most one ad account per platform, from the company's settings (`examples/company/madison.yaml`), each with its own sweeps, signals, changes, scorecards, feed items, notes and jobs, all keyed by its `customerId`. For example:

| Platform | `customerId`     | Currency | Time zone           |
| -------- | ---------------- | -------- | ------------------- |
| `google` | `1234567890`     | USD      | America/New_York    |
| `meta`   | `act_1234567890` | USD      | America/Los_Angeles |

Every monitoring input (`hourly-triage`, `daily-review`, `weekly-review`) carries `account: { platform, customerId, currency, timeZone, now, accountDate }`. The return is not measured: the cost per lead and the value a platform claims are plain figures. `accountDate` is today in the account's own time zone, whatever its name. A job is about one account only: `daily-review` and `weekly-review` are asked per account with `params: { date | weekEnding, customerId? }`, where `customerId` is absent for Google and `act_1234567890` for Meta (madison-agentd validates `^(act_)?[0-9]{1,20}$`); a `Review` asks one `hourly-triage` per account, never mixing their signals. Results are unchanged and land on the job's own account.

On Meta: `conversions` (figures and per campaign) are leads (the account's `leadActions`, else Meta's standard lead actions, counted once), `cpa` is the cost per lead and `impressionShare` is null. **Meta's return is not measured:** cost per lead is a plain figure, so never call a campaign good or bad from it, because a cheap lead is not proof that it pays back. Its checks are spend-pace, zero-delivery, cpc-blowout, status-flip (Meta's effective status: DISAPPROVED, WITH_ISSUES and PENDING_BILLING_INFO are critical; on both platforms it reads the `campaign.status_changed` events its status-flip automation (`10 - (<network>) Campaign status changed`) records, so a flip shows once the ads sync has seen it), cpc-drift, conversion-health and frequency (cap 2.5 on every campaign). Meta has no weekly keyword audit, proposals, budget-limited, ad strength or impression share. Meta's `campaigns` snapshot reads `status` as the configured status (ACTIVE as ENABLED) and `primaryStatus` as the effective status; an ad set is what Google calls an ad group.

Changes come per origin: `staff` (a person) or `platform` (Google on its own, or Meta: actor `Meta`, actor id `0`). `platform` was `google` while Google was the only account.

Click price signals: `cpc-blowout` (hourly event, critical at once, one per campaign and day) and `cpc-drift` (daily, on yesterday) carry `spend`, `clicks`, `cpc`, `usualCpc` and `ratio` in their evidence, plus `ruleId`: both come from Madison's ad rules on the account. `cpc-blowout` judges the last hour its rule counts as settled (1 hour after it ends on Meta, 2 on Google) and names its day, not the hour; `zero-delivery` (hourly, from a rule too) reports `hoursWithoutImpressions` 3, the rule's window, even when the outage is longer; `spend-pace` (hourly, from two rules, four on Google) compares today's spend through `hour`, the last hour its rule counts as settled, with the same hours on the 4 previous same weekdays, and adds `clicksSoFar` and `cpcSoFar`; a campaign whose budget changed in the last 3 days is judged on twice its daily budget alone, so its `ratio` and `baselineSoFar` are null. From day 3 to day 27 after a budget change, a faster pace counts only once the campaign has spent its whole daily budget: its usual still holds weeks on the old budget. A `budget-limited` signal with `pricedOut: true` sits on a campaign with an open click price signal: more budget would buy the same overpriced clicks. `budget-limited` (two rules, budget and rank, over the last 7 final days) and Google's `frequency` (Google's own figure, Display, Video and Demand Gen only) come from ad rules too, with `ruleId` in their evidence. `goalChangedAt` (ISO) on `cpc-blowout` and `cpc-drift` evidence says the campaign's conversion goals changed in the last 14 days; a goal change is a `warn` change. `cpc-drift` opens at 1.6x instead of 2x on such a campaign, as the platform's change history reads it.

## Report jobs: a snapshot, not a comparison

The daily and weekly reports describe the current state of one account's ads over the last complete week (ending two days back on Google, once it has counted the conversions; one day back on Meta), given everything Madison knows. They are not week-over-week or day-over-day. The input carries only what Madison must quote:

- `figures`: spend, clicks, conversions, CPC and CPA. The app computed them: quote, do not recompute.
- `missingDays`: `{ from, to }`, the days before that week that the ad platform did not send, or null. When it is there, the report says which days are missing and compares nothing with them.
- `figures` is null in two cases, and `nothingRan` tells them apart. True: Madison read that whole week and no campaign ran in it, as when all are paused. The report says that. False: she has no numbers of that week, because the daily check could not read them all, because Google itself names a campaign that ran and is not in them, or because Zernio still reads a new Google ad account. The report then says that there are no numbers yet, and never that nothing was spent.
- `notJudgedYet`: the checks of a daily check whose alerts are new and judged nothing yet; `[]` in a weekly report. When it is not empty, the report says so and never that all is fine.
- `numbersMayGrow`: true for a Google ad account whose first good hourly check is less than 12 hours old, while Zernio can still read the ad account. The report then says that the numbers may not be complete yet, and compares nothing with earlier weeks. Always false on Meta, whose numbers come from Meta itself.
- `campaigns[]`: one row per campaign that delivered, same figures plus impression share lost to budget and rank.
- `findings[]` (the 10 most urgent live problems) and `signalCounts` (the rest, by check and severity).
- `changes`: only what moves spend, budgets, conversion goals and campaigns created or removed, newest first, per origin (`staff`, `platform`).
- `previous`: the headline and watchlist of Madison's last report of this kind, `notes`, `openAlerts`, `feedbackStats` (how staff rated alerts and reports: `reviews`, `agree` for useful, `disagree` for not useful, `byKind`).
- `lookups`: the Zernio read operations she can call for anything else (history, search terms, the activity log, other campaigns). Prefer a lookup to asking for more input: inputs are capped at 80k characters for the report kinds and 120k for hourly.

## Report result

`feedItem` / the `brief` in `feedItems`: `title` is the headline (<= 120 chars), `actions[]` (<= 6) is what needs doing, `importance`. `body` is optional and unused by the page.

`report`:

| Field                          | Meaning                                                                                                                  |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `noticing[]` (<= 6, 200 chars) | what is worth noticing in the current state                                                                              |
| `fyi[]` (<= 5, 200 chars)      | for your information                                                                                                     |
| `watchlist[]`                  | campaigns to keep an eye on (daily only)                                                                                 |
| `campaigns[]`                  | `{ campaignId, read }`, a read of <= 200 chars for each running campaign                                                 |
| `changes[]` (<= 5, 140 chars)  | the changes worth revisiting, one line each: budgets, bids, targets, statuses, conversion goals. Never renames or labels |

All `report` fields default to empty, so an agent that does not send them still validates and the page shows the headline and actions only.

## Alerts

An alert is Madison's message to staff about one or more signals: `title`, `body`, <= 3 `actions`, `importance`, `findingIds`. It is keyed by the signal (`alert:<finding key>`), so the same condition updates one alert instead of creating a new one, and it only moves up the feed when its importance changes. Every alert shows the linked signal's latest review (`cause`, `proposedFix`) as the explanation and recommendation; the `Review` button asks for a fresh `hourly-triage` job for that alert's signals (`params.findingIds`).

## Keyword audit

The weekly sweep stores every enabled keyword and the clicked search terms worth a look (over `keywordAudit.minTermSpend`, 5 in the account's currency by default, or flagged by a check) in `madison_keyword_audits` and `madison_keyword_audit_items`, with the checks each item tripped (`signals`: `keyword-waste`, `negative-conflict`, `off-brand`, `search-term-waste`, `term-cpc-outlier`) and the per-campaign economics split between the account's keywords and the expanded matches. The signals on the feed are one per campaign and check; the per-item detail lives on the audit.

`keyword-waste`, `search-term-waste`, `negative-conflict` (weekly, over the audit's 28 final days) and `term-cpc-outlier` (daily, the 7 days through yesterday) come from Madison's keyword and search-term ad rules (`15`, `16`, `18` and `17 - (Google) ...`): each signal groups by campaign what the rule's last run matched, and resolves on the first run that matches nothing in the campaign. Evidence: `ruleId`, `spend`, `clicks`, `conversions`, `days`, `keywords` and `topKeywords` or `terms` and `topTerms`, and `truncated: true` when the run matched more than the 200 it records (the figures then count only those). A search term is judged per ad group and shown once per campaign, summed. `term-cpc-outlier` compares a term's cost per click with its whole campaign's, the clicks of expanded matches included, as `campaignCpc` (it was `keywordCpc`, the campaign's keywords alone); the audit's per-item signal uses the same yardstick. `negative-conflict` is every serving keyword a negative of the account blocks, traffic or not; `topKeywords` names each one's blocker (`keyword <- "negative" (match type, level)`) from the sweep's negatives, converting keywords first, and the finding is critical when one converted.

The input (cap 120k) carries `audit` (totals), `campaigns[]` (economics), `items[]` (every flagged item up to 300, every mistake the classifier set, then the 40 biggest unflagged spenders of each kind), `omitted` (how many stayed in the table), `lastAudit` (the previous summary and its top mistakes) and `notes`. `lookups` names the reads of Zernio that she can call. No tool reads the items that stayed in the table.

The classifier reads the items before Madison writes. The weekly sweep asks the classifier what each keyword and search term wants (one of the company's products of its `searchIntents` setting, a `competitor`, or `off-intent`: none of them), stores the answers in `madison_search_intents`, and from them (a company without `searchIntents` has the classifier asked nothing, and the irrelevant search words of `knowledge/business/icp.md` alone flag `off-brand`):

- flags `off-brand` when the classifier is sure the searcher wants none of the company's products (the words flag only where the classifier is unsure or was not asked, and only without conversions);
- sets the item's verdict: `mistake` (its whole spend lost) when off-intent, `fine` when the intent fits (a product or a competitor) and no check flagged it. A fitting item a check flagged gets no verdict: whether its spend is worth it is Madison's call. Sure means confidence >= 0.7.

Competitors the classifier knows are `knownCompetitors` in the Madison config, plus the brands that `competitorAdGroupPattern` (when it is set) reads from the names of the account's ad groups.

A sweep asks at most `classifierAsksPerSweep` texts within 4 minutes, never-asked ones first, and stops after 12 failed calls in a row; the rest are asked next week. If asking fails outright the sweep runs on the configured words alone.

Each item stores the classifier's answer as it stood at the sweep (`intent`, `intent_confidence`), so a later answer never rewrites a past audit. Each item in the input carries `intent` (`{ intent, label, offIntent, confidence }`, `intent` a product key of the company's `searchIntents`, `competitor` or `off-intent`; null when the classifier has no answer) and `classifierVerdict` (the verdict the classifier set, or null when it left the item to her). For an item with a `classifierVerdict` Madison writes the `reason` and the `action`; the app keeps the classifier's verdict and loss whatever she sends. Items without one she judges as before.

Madison judges each item against the brand positioning in her knowledge files: a keyword is a mistake when its intent is one the company cannot serve or positions the company where the brand does not want to be, whatever it converts; a search term is a mistake when its intent is off or the matched ad over-promises. Propose only, never write to Google.

| Field                         | Meaning                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `summary` (<= 6000, markdown) | leads with the total loss, the off-brand keywords and the three actions worth doing first                                                                                                                                                                                                                                                       |
| `lostAmount`                  | her estimate of the spend lost on mistakes; null to let the app sum the items                                                                                                                                                                                                                                                                   |
| `items[]` (<= 2000)           | `{ itemId, verdict: mistake / fine / watch, reason (<= 240), lostAmount, action }`; `action` is the narrowest change that stops it: `{ type: pause-keyword / remove-keyword / narrow-match-type / negative-exact / negative-phrase / url-exclusion / disable-stm / add-keyword / none, level: campaign / ad-group / account, target }`, or null |
| `proposals[]` (<= 8)          | account-level actions with `campaignId` and `expectedEffect`                                                                                                                                                                                                                                                                                    |
| `notes[]` (<= 20)             | campaign notes, as for the other kinds                                                                                                                                                                                                                                                                                                          |

An `itemId` the audit does not hold is skipped; a reviewed audit shows `reviewedAt` and her verdicts on the Keywords tab. A later `keyword-audit` job on the same audit replaces them.

## Chat titles: `POST /titles`

The app names a new chat after its first message. It asks madison-agentd, which writes the title with the same Claude login as the chats.

- Request: `POST /titles` with `{ "text": string }`, the first message cut to 2000 characters by the app.
- Answer: `200 { "title": string }`: 2 to 5 words in the language of the message, with no quotes and no ending punctuation. The agent does not answer the message, uses no tools and keeps no session for it. A small, fast model is enough.
- Errors use the usual envelope. The app waits 20 s at most. On any error or timeout it keeps the first line of the message as the title (`chat/write-title.ts`), and it cuts the title to the sidebar width itself (`fitTitle`).

## Chat catalog: what `/` and `@` name

madison-agentd's `GET /catalog` lists what a message to Madison can name: `commands` (her skills and the service's own tools, typed as `/name`) and `references` (products, assets, skills and knowledge files, typed as `@ref`). Both carry a `kind` the app reads as free text, so the service can add kinds without an app release. The shapes are `chatCatalogSchema` in `packages/core/madison/chat/contract.ts`; the service's side is the "Catalog" section of the agent API contract (`docs/internals/agent-api.md`). The app only offers the tokens (`apps/web/app/(app)/chat/catalog-tokens.ts`) and sends the text as typed: madison-agentd resolves a `/name` at the start of any line and an `@ref` after whitespace when it receives the message, which is why a routine's prompt, sent after its `Routine scope` block, can name skills too. The app's own `GET /api/chat/catalog` (`packages/core/madison/chat/read-catalog.ts`) adds Madison's latest records to the service's references, described below. While madison-agentd cannot be reached it returns those records alone, with no commands; if the route itself fails, the composer and the routine form are plain text fields.

## Brain: the map of the knowledge base

madison-agentd's `GET /brain` (same bearer as `/catalog`) answers every file of Madison's knowledge base (core, knowledge, products, assets, skills) and every job as a node, with the links between them (`imports`, `mentions`, `reads`, `writes`; a link to a file that does not exist is `broken`). `own` marks one of Madison's own files (`defaults/`), which nobody in the company keeps: the page calls none of them stale or an orphan. Node and link `kind`s are read as free text, so the service can add kinds without an app release. The shape is `brainSchema` in `packages/core/madison/brain/contract.ts`; the app's `GET /api/brain` (`packages/core/madison/brain/read-brain.ts`) relays it and answers 503 whenever madison-agentd is off or cannot be reached. The Brain page (`/brain`, `apps/web/app/(app)/brain/`) derives stale (no `updated` or last commit in 30 days), orphan (no incoming link, core and jobs excepted) and broken counts itself. `/brain?demo=1` draws a sample answer committed at `apps/web/app/(app)/brain/demo-brain.json`.

The app's `GET /api/brain/text?path=...` (`packages/core/madison/brain/read-text.ts`) answers the text of one Markdown file of that map, for the side sheet of the page, from madison-agentd's `GET /brain/text`.

The app's `GET /api/brain/asset?path=assets/...` (`packages/core/madison/brain/read-asset.ts`) streams one file of the assets folder from madison-agentd's `GET /brain/asset`, for the previews and the downloads of that page. It takes the type from the file name, and sends `nosniff` and a strict Content-Security-Policy. The types and the size limit are in `packages/core/madison/brain/asset-files.ts`, the same as in `apps/server/src/asset-file.ts`.

## Chat reports: `publish_report` and `session.report`

In a chat (never in a job) Madison can publish a report with her `mcp__madison__publish_report` tool: `{ reportId?, title, summary?, blocks }`, where `blocks` is an ordered list of `{ type: 'markdown', text }` and `{ type: 'chart', chart }` (the `render_chart` spec). The limits are `reportSchema` in `packages/core/madison/chart-spec.ts`, mirroring `packages/chat-tools/src/report.ts`: title 1 to 120 characters, summary up to 200 on one line, 1 to 60 blocks, markdown text 1 to 50,000 characters with no markdown images, `reportId` 24 lowercase hex. Without a `reportId` the service mints one; with one it publishes the next revision of a report already published in that conversation.

The service records each publish as a persisted `session.report` event, `{ reportId, revision, title, summary?, blocks }`, and the tool result opens with `{"reportId","revision"}` as JSON. The callback stores the event in `madison_chat_events` as usual, and `ingestAgentEvents` also upserts `madison_chat_reports` (one row per report, at its highest revision; an older or replayed revision, or an id held by another conversation, changes nothing) before it acks the batch. An event that fails `reportEventSchema` is logged and kept only as an event.

Staff see the report as a card on the tool call in the thread and in the Reports tab beside it; both open it in a drawer. Its permalink is `<web app>/reports/<id>` (`apps/web/app/(app)/reports/[id]/page.tsx`, staff only, 404 once the conversation is deleted); `GET /api/reports/chat/<id>` answers the same row. Copy, Copy as markdown (each chart as a table of its data) and Download PDF (the browser's print to PDF of the permalink) are built in the app (`apps/web/app/(app)/chat/report-export.ts`).

## Staged ad changes

Madison never applies a change to an ad account. madison-agentd refuses, in code, every ads write that is not staged (`"stage": true`), every ads write the Zernio API cannot stage, and the confirm tool. Jobs stage nothing. Staff decide through the service, which holds the Zernio key:

- `GET /sessions/:id/ad-changes` answers `{ changes: [{ id, type, platform, adAccountId, targetId, targetName, creates, createdAt, diff, version? }] }`: the changes that conversation staged and nobody has decided on yet, newest first. The service reads them from the conversation's own event log. `diff` is the staged change's own (`[{ field, before, after, beforeAvailable, added?, removed? }]`, as Zernio's ads API documents it). `GET /ad-changes` answers the same shape for every conversation at once; the app does not use it.
- `POST /ad-changes/:changeId` with `{ decision: 'approve' | 'reject', userEmail, seen? }`. An `approve` carries `seen`, the `version` of the change that the person saw, from the list (a hash of its values, its object and its account). The service reads the change again right before the confirm, one confirm at a time, and answers `409` with nothing confirmed when the values are different, when the change is not open any more, or without `seen`; `503` when they cannot be read. Else `approve` confirms the change on the ad network and answers Zernio's own status and body (a `409` `change_target_changed` carries `details.current`), with the change as it was read right before in `confirmed`; a `504` when Zernio did not say if it is done, with the code `change_in_progress` and `details.jobId` when its job still runs; `reject` discards it and answers `{ ok: true }`.
- `POST /ad-change-batches` with `{ changes: [{ changeId, seen }], userEmail }` keeps several approves of one click and answers `{ oneByOne: false, batchId, accepted: [{ change, waits }], refused: [{ changeId, status, body }] }`, or `{ oneByOne: true }` when they have to go one at a time. The app writes a row for each one, then `POST /ad-change-batches/:id/start`: from there the service sends them alone, with or without a page. `POST /ad-change-batches/stop` with `{ confirms: [{ changeId, batchId }] }` answers `{ stopped: [changeId] }`, those that were not sent yet. A service from before them answers `404`, and the app decides one change at a time.
- `POST /ad-change-results` with `{ confirms: [{ changeId, jobId?, batchId? }] }` answers `{ results: [{ changeId, state, reason?, jobId? }] }`: how confirms stand that had not ended (docs/internals/agent-api.md). A service from before it answers `404`.

The app lists them through `apps/web/app/api/chat/sessions/[id]/ad-changes` and decides through `apps/web/app/api/ad-changes/[changeId]`, and several approves through `apps/web/app/api/ad-changes/confirmations` (staff only; `userEmail` is the logged-in staff member's). The chat sidebar's Ads tab shows the open conversation's changes (`apps/web/app/(app)/chat/AdChangesPanel.tsx`); the sidebar is hidden while no conversation is open.

## Record references: `@<kind>/<id>`

A message can name one record of Madison's own tables as `@<kind>/<id>`, where `<id>` is the row's 24-hex id. The app sends the token as text and nothing else: no record content travels with the message and the message request body has no field for it. madison-agentd finds the tokens in the text, by the same rule as any `@ref`, tells the model what the record is, and names the tool that reads it: `mcp__madison__read_records`, which runs in the app (`packages/core/madison/agent-actions/records.ts`) for the chat's workspace and its ad accounts only.

| Token                                                        | Record                                                         | Table                         |
| ------------------------------------------------------------ | -------------------------------------------------------------- | ----------------------------- |
| `@alert/<id>`, `@brief/<id>`, `@digest/<id>`, `@weekly/<id>` | A feed item; the prefix is the item's `kind`                   | `madison_feed_items`          |
| `@report/<id>`                                               | A daily or weekly report, by the id of the sweep that built it | `madison_sweeps`              |
| `@signal/<id>`                                               | A signal (a problem on the Signals tab)                        | `madison_findings`            |
| `@keyword/<id>`                                              | One keyword or search term of a keyword audit                  | `madison_keyword_audit_items` |
| `@change/<id>`                                               | One change in the change history                               | `madison_events`              |

The kinds are `RECORD_KINDS` in `packages/core/madison/chat/record-references.ts`; a kind added there does nothing until the service resolves it. A token is a record reference only when its kind is one of these and its id is 24 hex characters, so a catalog path such as `@assets/brand/logo.svg` never reads as one.

Where the tokens come from in the app:

- "Ask Madison" on a record (`apps/web/app/(app)/ask-madison.ts`) opens an empty conversation with `@<kind>/<id> ` in the composer and sends nothing. The person types the question after it, and the conversation that draft starts takes the record's title.
- The `@` menu lists the latest records of the last 30 days on the ad accounts, up to 15 per group, as catalog references whose `ref` is `<kind>/<id>` (`packages/core/madison/chat/list-record-references.ts`). Keyword audit items are not listed: they are cited from their own row only.

A record token the catalog does not list (an older record, a keyword) is still sent as typed and shown in the thread as a chip with its kind and the first 8 characters of its id.
