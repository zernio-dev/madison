# limits: spend caps and abuse limits of a hosted Madison

Cloud only (`MADISON_MODE=cloud`). A self-hosted Madison reads none of this and has no limits.

The hosting platform has no hard billing cap, so Madison enforces its own caps. Each workspace's Durable Object meters its own workspace and refuses new work when a cap is reached. The platform's billing alerts are only a backstop.

## The caps

The defaults are public and live in `policy.ts`. The hosted service sets its own values with the `MADISON_CAP_*` variables (`packages/config/.env.schema`), as variables or secrets of the Workers that read them: the app Worker (the admin page, the sign-up) and the workspace Worker (the object's turns, jobs and sweeps). Give a per-workspace cap the same value on both, or the admin page shows another number than the object enforces. The hosted deploy (`.github/workflows/cloud-deploy.yml`) sets only `MADISON_CAP_SIGNUPS_PER_DAY`, on the app Worker, from its GitHub variable, and 200 (the default) when that is not set; 0 closes sign-ups (only members and invite links get in). A wrong value throws `CapConfigError`; it never becomes "no cap".

| Cap                          | Default                                     | When it is reached                                                                |
| ---------------------------- | ------------------------------------------- | --------------------------------------------------------------------------------- |
| Infra spend per workspace    | $2 per month                                | Chat and jobs pause until next month; reads stay open                             |
| Sandbox time                 | 2 h awake per day, 4 sandboxes at once      | A turn or job is stopped with a message; a new one is refused until 00:00 UTC     |
| Turn and job length          | 10 min per turn, 15 min per job             | It is stopped with a message                                                      |
| Turns                        | 60 per hour, 300 per day                    | "This workspace reached its limit of 60 messages an hour. It starts again at ..." |
| Sweeps and jobs              | 1 sweep per hour, 20 job runs per day       | The run waits in its queue (`queue: true`)                                        |
| Storage                      | 500 MB brain and images, 25 MB per file     | The upload is refused                                                             |
| Web fetches                  | 200 pages per day (web_fetch)               | web_fetch is refused until 00:00 UTC                                              |
| Web searches                 | 5 per chat turn, on the workspace's own key | The model request is refused for the rest of the run                              |
| Model tokens                 | 2M per day, on the workspace's own key      | The call is refused until 00:00 UTC                                               |
| Sign-ups (all workspaces)    | 200 per day                                 | New people join the waitlist                                                      |
| Kill switch (all workspaces) | $100 of infra per day                       | Sign-ups pause, new jobs queue, staff get one page that day; chat keeps working   |

A message says the exact moment in UTC, with the zone (`It starts again at 2026-12-22 00:00 UTC`), so it is right in a history or an email too. The app's pages show it in the person's own time, with the day when it is not today (`retry-time.ts`). The windows themselves are UTC hours, days and months.

## Stop the whole service

For an emergency (a leak, an attack, a cost that nobody understands), staff stop everything by hand (`service-stop.ts`). It is not the kill switch, which turns on by itself and holds back only jobs and sign-ups.

While it is on: no chat turn, job or sweep starts in any workspace; what runs is stopped within a minute (each run asks every 30 seconds) and the chat says why; sign-ups go to the waitlist; no rule is written and no staged ad change is confirmed. People can read everything, pause a rule and stop all automatic rules. Rules that are on in Zernio keep running there: Madison does not run them. As in a suspended workspace, a rejection waits too: a change that nobody approved does nothing. A sweep that runs already ends by itself; in that time it can still finish Madison's own alert rules on a new ad account, which only send alerts. After `cloud-stop` a run can also end with the text of a restart, because Cloudflare restarts the objects; the next message then says that Madison is stopped.

Two ways to turn it on. Either is enough, and each one ends only its own stop:

1. **The staff page**, `/admin` › Service: a reason, and the word STOP. The state is the newest of two audit rows under `_global` (`limits.service_stopped`, `limits.service_started`), so no stop is without its row. The app's logins, which row-level security holds, read it as one yes or no: `madison_service_stopped()` (migration 0024), in the same transaction as the workspace's status.
2. **The workflow `cloud-stop`** (GitHub › Actions, on main), when the page or the database does not answer. It sets the secret `MADISON_SERVICE_STOPPED` on the app, the workspace and the scheduler Worker in about a minute, with no build and no database. A deploy keeps it. Run it again with `start` to end that stop.

When the state cannot be read, nothing starts, as for the caps. The smoke test of a deploy sends a chat message, so a deploy is red while the service is stopped.

## Limits of what is stored

These are fixed numbers in the code, outside the storage cap (which counts the brain):

- Chats: 100 MB a day for all chats of a workspace (`MAX_STORED_PER_DAY`, `infra/worker/src/config.ts`): messages, their images, answers, charts and reports. Past it no turn starts until 00:00 UTC.
- One run: 64 MB printed by its CLI (`MAX_RUN_OUTPUT`). Past it the run is stopped.
- The CLIs' own session files: 300 MB for a chat (`MAX_HOME_MB`, twice as much while the chat waits on a card, so that its answer still finds them) and 1 GB for all chats of a workspace (`MAX_HOMES_MB`). Past either, the chat's new files are not kept and nothing is deleted: the chat goes on from its history and says so once.
- Reads of the brain by a sandbox: 60,000 units a run and 1,000,000 a day for a workspace; a read is one unit, a list is 12 (`infra/worker/src/brain-reads.ts`). A brain of 5,000 files takes about 20,000 a run. Past them the read is refused and the chat says why.
- Brain changes that wait in chats: 1,000 files and 24 MB for a chat, and 200 MB for a workspace (`packages/core/madison/brain/store/chat-staged.ts`). A change that does not fit is not kept, and the chat says so.

## Who calls what

This is the contract of each caller.

- **The workspace's Durable Object**, for turns and wakes: build a new `WorkspaceLimits` (`enforce.ts`) for each turn and wake, from `loadWorkspaceLimits` (`pg.ts`: status and caps) and a `SqlCounterStore` on its own `ctx.storage.sql` (`counters.ts`), with the mirror `pgUsageSink`. Before a turn: `startTurn`. Before it wakes the sandbox: `canWakeSandbox`. Stop a turn at `turnDeadline` with `stopMessage`. Report sandbox seconds with `recordUsage`. Call `prune` of the counter store now and then: the object prunes on each `startSweep` call (`infra/worker/src/limits.ts`).
  `WorkspaceLimits` keeps the status and caps it was built with: one built once and kept would miss a suspend or a cap change from the admin page. The counters stay in SQLite, so a new object costs one Postgres read.
  In detail (`infra/worker/src/run-limits.ts`): before each turn, `canWakeSandbox` with the number of sandboxes that run now (a chat leaves one of the places for a job), `canCallModel`, `roomInSpend` with what the runs that go now can still use, and `startTurn`; before each job, the same with `startJob` and the kill switch. Before each run's sandbox, also a chat that goes on after its card (not counted again), `canWakeSandbox` (with the number of the sandboxes whose runs began before), `canCallModel` and `roomInSpend` again; each run stops at `turnDeadline` or `jobDeadline` with `stopMessage`. That time is held at the start (`holdSandboxTime`); when the sandbox stops, the hold goes back (`releaseSandboxTime`) and its seconds go to `recordUsage`, with its CPU at the most it can be (`sandboxUsage` in `cost.ts`). The mirror is `pgUsageSink`. A failed read of the caps refuses the turn, the job or the run. Keep `jobMinutes` under about 28: the scheduler's job step waits 30 minutes.
- **The cloud sweeps and jobs** (`apps/scheduler/src/cloud`) do not build a `WorkspaceLimits`. They ask the workspace's Durable Object, which holds the counters, through the `WorkspaceLimiter` contract of `apps/scheduler/src/cloud/limits.ts`.
  - `startSweep({ workspaceId, hour })` counts the workspace's one sweep run of that UTC hour, once. A call for an hour that is not marked yet runs `startSweep` of a `WorkspaceLimits` built with `now: () => hour`, and marks the hour only when it is allowed. Later calls for a marked hour (other ad accounts, retries, a second delivery) are allowed without a count, if the workspace is still `active`.
  - A refusal on the count has no `retryAt`, so the message is dropped: the count of an hour never goes down.
  - The object builds the sweep's `WorkspaceLimits` with no sink, on its own SQLite counter store, so it does not wait on the network between reading and marking the hour. So the sweep count is not mirrored to `madison_usage`.
  - `check({ action: 'job' })` asks `canStartJob` of a new `WorkspaceLimits` and counts nothing. A refusal with `queue: true` and no time gets a time from the adapter; the job's Workflow waits until then, at most 2 times (3 checks), then fails.
  - Sweeps call the object, and the job Workflow (`apps/scheduler/src/cloud/jobs.ts`) asks `check` before each job. The object reads the kill switch on each `check` and passes it as `killSwitchOn`; its `runJob` then counts the job (`startJob`, `infra/worker/src/run-limits.ts`).
- **An hourly cron** must call `checkKillSwitch` (`kill-switch.ts`) with `PgSpendLedger` and the staff login. It is the scheduler Worker's cron, after its sweeps (`apps/scheduler/src/cloud/kill-switch.ts`, binding `HYPERDRIVE_STAFF`). Its page is one error line `PAGE STAFF: …` in the Worker's log, then the audit row `limits.kill_switch_on`. Each Worker reads `MADISON_CAP_INFRA_USD_PER_DAY_TOTAL` from its own vars: change it on the app, the workspace and the scheduler Workers together.
- **The outbound hook** must call `canCallModel` before a model call and `recordTokens` after it (`infra/worker/src/outbound.ts`, `model-usage.ts`). Before each model call that makes tokens, the hook asks the object (`canCallModel`; a failed read is a 503, which the CLIs retry). It reads the usage of each answer (Anthropic, OpenAI, Gemini; JSON or a stream) and the object counts it (`recordTokens`) in its own counters. A cached input token counts as 0.1 (its price is about a tenth; the cap protects the workspace's own bill). The admin page says so next to the cap (`capNote` in `policy.ts`). The check counts the call's most at once (a reservation, `releaseTokens` takes back what the answer did not use, in the reservation's windows), so a call cut off before its answer still counts. An answer with no final usage (cut off, too long to read) counts at least an estimate from its size, 4 bytes a token.
- **The outbound hook's tools host** calls `fetchWeb` before each web_fetch of a chat (`infra/worker/src/web-mcp.ts`); the web searches of a run are counted on the run, against `webSearchesPerTurn` (`infra/worker/src/web-search.ts`).
- **The brain store** applies the storage caps itself (`packages/core/madison/brain/store/`).
- **The sign-up** calls `canSignUp` with `countSignUpsToday` and the kill switch state (`packages/core/madison/cloud/sign-up.ts`).

## The admin page

`/admin` in the web app, cloud mode only. Only staff see it: each way to log in that the person has must be one of staff, a Google account by its address on `MADISON_STAFF_EMAILS`, a Zernio account by its id on `MADISON_STAFF_ZERNIO_IDS` (also one that an older Madison left; the app's log names the id when it is the only thing missing; ask the person for the id of their Zernio account, and add that one). Anyone else, and every self-hosted install, gets a 404. Both lists are secrets of the GitHub environment (`gh secret set MADISON_STAFF_EMAILS --env production`). When someone leaves, take them off and deploy: a session can live for 15 days. The next deploy brings a change in, and its log says how many entries each list has. With both lists empty nobody opens the page, and only the workflow `cloud-stop` can stop the service. The page shows the people of each workspace, how each one logs in, and whether they logged in with Google with this address. To give a workspace back: the person logs in with Google with that address first. It also counts the people with a Google login and no Zernio login: with `MADISON_SIGN_IN=zernio`, Google stays open for them (`apps/web/README.md`). Staff can suspend and resume a workspace, set its own caps, clear a flag, and stop the whole service (above). Each action writes a `limits.*` row in `madison_audit` in the same transaction as the change (`PgLimitsRepository`). The kill switch and the stop of the whole service write their rows under the workspace id `_global`.

## Data

- Counters: the Durable Object's SQLite, table `madison_limit_counters` (one row per workspace, metric and window).
- Mirror: the day row of `madison_usage` (dollars, turns, jobs).
- Staff changes: `madison_workspace_limits` (caps and flag) and `madison_workspaces.status` (suspended).

The cost model (`cost.ts`) uses the platform's unit prices and leaves out the free amounts of Workers Paid, so it reads a little high: the safe side for a cap.

## Row-level security

In a hosted Madison the app's database login sees one workspace per transaction (`packages/core/db/README.md` › Row-level security). So:

- The work of one workspace (`PgLimitsRepository`, `loadWorkspaceLimits`, `pgUsageSink`) runs in `withWorkspace` of that workspace when no database is given. `madison_workspace_limits` has the same policy as every workspace table.
- The reads across all workspaces (the admin page's list and log, the kill switch's total and its `_global` audit rows, one yes or no about rules of two workspaces) use the staff login, `getStaffDb()`. It is the Postgres role `madison_staff`: no member of `madison_tenant`, no superuser, `db/roles.ts` makes it in cloud mode (`MADISON_STAFF_PASSWORD`), with the data rights and timeouts of the app roles, and checks after each run that it is no member of `madison_tenant` and has no power that passes row-level security. `getStaffDb()` refuses a login that row-level security holds (it would read no row, and the kill switch would never trip) and a superuser, and checks again every minute.
- On Workers the web app reaches it through a second Hyperdrive config, bound as `HYPERDRIVE_STAFF` in `apps/web/wrangler.jsonc`. `apps/web/worker/index.ts` passes it to `withRequestDatabase`, so each request opens its own staff pool of one connection (`requestStaffDatabase` in db/request-database.ts): a Worker must not share a connection between requests. On a server (Node) it is one pool per process on `MADISON_STAFF_DATABASE_URL`.
- A manual run of `.github/workflows/cloud-db-setup.yml` makes the config `madison-staff`, like the main config `madison` and the scheduler's `madison-scheduler-db`. It sets the role passwords with `db/roles.ts` and creates or updates the Hyperdrive configs with `scripts/cloud/hyperdrive.mjs`, on the direct Postgres port 5432. The deploy fills in the ids by name (`hyperdrive:<name>` in each `wrangler.jsonc`).
