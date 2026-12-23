# Build your own on Zernio

Madison is an open source example of what you can build on [Zernio](https://zernio.com). Zernio holds the connections to the ad networks and gives one API for them. Madison adds an agent, checks and a web app. You can take the parts you need, or start from the small example below.

## First steps

[`examples/build-on-zernio/first-steps.mjs`](../../examples/build-on-zernio/first-steps.mjs) is one file with no packages. You need Node 24, and a Zernio API key with an ad account connected ([quickstart](https://docs.zernio.com/quickstart)).

See your ad accounts, and the campaigns that spent the most in the last 30 days:

```sh
ZERNIO_API_KEY=sk_... node examples/build-on-zernio/first-steps.mjs
```

Then take a campaign id from that list, and stage a change:

```sh
ZERNIO_API_KEY=sk_... node examples/build-on-zernio/first-steps.mjs --stage <campaign id>
```

It stages a pause of the campaign, shows the value before and after, and discards it. The ad network gets nothing.

| step                             | call                                                                                                                     |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| the ad accounts                  | [`GET /ad-accounts`](https://docs.zernio.com/v2/ads/list-ad-accounts)                                                    |
| the campaigns with their metrics | [`GET /ad-accounts/{adAccountId}/campaigns`](https://docs.zernio.com/v2/ads/list-ad-account-campaigns)                   |
| stage a change                   | [`PATCH /campaigns/{campaignId}?stage=true`](https://docs.zernio.com/v2/ads/update-campaign)                             |
| discard it                       | [`DELETE /ads/changes/{changeId}`](https://docs.zernio.com/v2/ads/delete-ad-change)                                      |
| or send it                       | [`POST /ads/changes/{changeId}/confirm`](https://docs.zernio.com/v2/ads/confirm-ad-change) (the example never does this) |

Without `stage=true`, the write goes to the ad network at once. For an agent, always stage, and let a person confirm.

The script says it when a change stays staged, for example after a lost connection. Zernio keeps a staged change for 7 days, and it can be confirmed in that time. [`GET /ads/changes`](https://docs.zernio.com/v2/ads/list-ad-changes) lists them.

In a real project, use the [Node.js](https://docs.zernio.com/sdks/node) or [Python](https://docs.zernio.com/sdks/python) SDK instead of `fetch`: they call API v2, retry and read all the pages. Not every other [SDK](https://docs.zernio.com/sdks) has v2 yet.

## What to reuse

| part                        | where                                                           | what it does                                                                                                                                                                                                                                                                                       |
| --------------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Zernio client               | `packages/core/zernio-api/client.ts`                            | Checks the shape of each answer, and gives each failure a reason: rate limit, timeout, wrong shape. It is made for v1: for v2, change how it reads an error                                                                                                                                        |
| Staged changes and approval | `apps/server/src/ad-changes.ts`, `apps/web/app/api/ad-changes/` | Lists what the agent staged. A person approves (confirm) or rejects (discard) in the web app, which keeps each decision in its audit log and lists the confirmed ones                                                                                                                              |
| Checks                      | `packages/core/madison/detectors/`, `apps/scheduler/src/`       | Sweeps that read the accounts on a schedule and turn numbers into findings                                                                                                                                                                                                                         |
| Rules                       | `packages/core/madison/rules/`                                  | Defines the ad rules, plans how to bring Zernio's rules in line with them, and turns alerts into findings. `apps/scheduler/src/sync-rules.ts` (`pnpm sync-rules --apply`) sends them to Zernio                                                                                                     |
| Agent                       | `apps/server/src/agent.ts`                                      | Runs Claude Code with the Zernio MCP server                                                                                                                                                                                                                                                        |
| Guard                       | `apps/server/src/guard.ts`                                      | Decides on each tool call. Every change to ads must be staged, and the agent cannot confirm it. Outside ads, it refuses what moves money (top-ups, payouts), deletes, connects an account or changes access. Any other Zernio write, such as a post or a message, waits for a person to approve it |
| Skills                      | `defaults/skills/`                                              | How the agent audits an account, paces budgets and writes ads                                                                                                                                                                                                                                      |

## Where Madison calls Zernio

| from                                                     | to                                                              | API                           |
| -------------------------------------------------------- | --------------------------------------------------------------- | ----------------------------- |
| the agent (`apps/server/mcp-servers.json`)               | Zernio's [MCP server](https://docs.zernio.com/mcp)              | v2                            |
| approve and reject (`apps/server/src/ad-changes.ts`)     | the staged changes                                              | the version of the MCP server |
| the sweeps (`apps/scheduler/src/sources/`)               | campaigns, search terms, change history, rules and their alerts | v1                            |
| the web app and the sweeps (`packages/core/zernio-api/`) | names of campaigns, ad sets and ads                             | v1                            |

The parts on v1 will move to v2. Zernio supports v1 until March 7, 2027, so use v2 in new code: the [migration guide](https://docs.zernio.com/resources/migrations/migrating-from-v1) has the differences.
