# Madison's scheduler

This folder runs Madison's sweeps and chat routines against Madison's own database. It is a plain Node process with a timer (`src/node.ts`).

It imports `packages/core` through the `@madison/core/*` path alias (`tsconfig.json`, `vitest.config.ts`).

## Jobs

| job          | default schedule (UTC)     | what it does                                                                                                                   |
| ------------ | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| routines     | `* * * * *` (every minute) | runs the due chat routines through madison-agentd                                                                              |
| hourly sweep | `7 * * * *`                | campaigns, changes, rule checks, alerts of the ad rules that people made; findings; hourly triage job                          |
| daily sweep  | `20 6 * * *`               | economics, scorecards, retention; daily review job                                                                             |
| weekly sweep | `40 6 * * 1` (Monday)      | search terms, keywords, keyword audit; weekly review job                                                                       |
| rules        | `* * * * *` (self-hosted)  | Madison's own rules on a chosen ad account that has none, when the try after the choice failed (the cloud: its sweep consumer) |

Each sweep runs once per enabled ad account of every workspace (`madisonWorkspaces()`: a self-hosted install has one), one after another.

At most one sweep of a kind runs on an ad account at a time. The unique index `madison_sweeps_running_idx` on the running rows is the lock: a second sweep that starts while one runs gets no row, and ends as `skipped`.

The jobs are in `src/run-scheduled.ts`. An entry gives them three things: a trigger, a database client and a logger (`SchedulerRuntime`). The entry here is `src/node.ts`: a timer in the process, `DATABASE_URL`, and JSON lines on the console. Another host can have its own entry that calls the same functions.

## The Node timer

From the repo root, with Docker and Node 24:

```sh
pnpm install
MADISON_POSTGRES_PASSWORD=madison docker compose up -d --wait postgres
export DATABASE_URL=postgres://madison:madison@127.0.0.1:5432/madison
export ZERNIO_API_KEY=...              # a Zernio API key with read permission
export MADISON_AGENT_URL=... MADISON_AGENT_TOKEN=...   # optional: without them the sweeps run, but no agent job and no routine
# MADISON_AGENT_HEADERS='{"X-Proxy-Key":"..."}'       # only with a proxy in front of the agent that needs its own headers
pnpm start
```

`pnpm start` applies the missing migrations (`pnpm migrate`, with `MADISON_MIGRATE_ON_START=1`), then runs the timer until Ctrl+C. It starts only the scheduler: not madison-agentd, not the web app.

- The schedules are `SWEEP_CRONS` and `ROUTINE_CRON` of `packages/core/madison/schedule.ts`, read in `SCHEDULE_TIME_ZONE`. They come from `schedules` in `company/madison.yaml` (`examples/company`). A schedule that is `off` there is `null` here and does not run. A cron that is not valid stops the start.
- The timer is the library `croner`: five-field crons, time zones, and no second run of a job while its last one goes on.
- Shadow mode is off here unless `MADISON_SHADOW` has a value other than `off` (such as `on`).
- A tick missed while the process is stopped does not run later. The next one does. The daily sweep is the exception: two minutes after a start, the one that was planned earlier that day, before the start, runs for each ad account that had no daily sweep that day. Not when the next one comes within three hours. While a round of daily sweeps is on, from the schedule or from the button, the look waits, and a round leaves out the ad accounts whose missed sweep runs already (`src/missed-daily.ts`).
- It has one route, `POST /sweep` `{ "kind": "hourly" | "daily" | "weekly", "customerId"?: string }` (`src/http.ts`), which runs a sweep now of every enabled account, or of the one account named, and answers as the hosted Worker does: 200 with `{ sweepId, status, counts, shadow, accounts }`, 400 for a wrong body, 401 for a wrong secret, 409 when a sweep of that kind already runs, 500 when it fails, 503 when there is no Zernio key yet. Every other method and path answers 404. The web app's "Run the … checks now" buttons call it (`MADISON_SCHEDULER_URL`).
- The route needs `Authorization: Bearer <CRON_SECRET>`, compared in constant time. With `CRON_SECRET` unset or shorter than 32 characters it answers 503 to every request. Make one with `openssl rand -hex 32`. It listens on `MADISON_SCHEDULER_HOST` (default `127.0.0.1`) and `MADISON_SCHEDULER_PORT` (default `8788`); compose.yaml sets the host to `0.0.0.0` and publishes no port. A port that is taken is logged, and the timer goes on.

## The cloud entry

A hosted Madison with many workspaces (`MADISON_MODE=cloud`) runs the same sweeps through a queue, from the code in `src/cloud/`. The Node timer above does not use it.

- **Hourly cron** (`dispatch.ts`): reads the active workspaces (`workspaces.ts`: the ids in `madison_workspaces`, each one's settings in `madison_workspace_settings`, through the reads that the entry gives: `poolWorkspaceReads` with the entry's own `MADISON_MODE`, which must say `cloud`, in a Node runtime), and puts on the queue, for each enabled ad account of a workspace, one message for the hourly sweep that is due in this hour, and one for the daily and the weekly sweep. A sweep is due when its cron fires in the hour, read in the workspace's own `schedules.timeZone`. The message is `{ v: 1, workspaceId, customerId, hour, kinds }` (`queue.ts`). Each message has its own delay (see [The round](#the-round)). Batches hold 100 messages at most. The list of the ids, each page of 100 workspaces and each batch get three tries. A page that still fails misses the hour, its ids are logged, and the cron's run fails at the end. A batch that still fails misses the hour, and is logged. The line `Sweeps queued` says how many went, how many ad accounts had no check for over 90 minutes (`late`), and the longest delay (`minutes`). A workspace whose settings do not parse is left out, with a warning.
- **Kill switch** (`kill-switch.ts`): before the hour's messages, the cron checks the global kill switch (the limits' `checkKillSwitch`: the infra spend of all workspaces today against `MADISON_CAP_INFRA_USD_PER_DAY_TOTAL`), with the staff login (`HYPERDRIVE_STAFF`, `madison_staff`). The first hour it is on in a UTC day, staff are paged: an error line `PAGE STAFF: …` in the Worker's log, then the audit row `limits.kill_switch_on` (shown on `/admin`). It runs even when the messages failed, and a failure of its own is logged and never fails the cron: the next hour tries again. The 00:00 UTC run also checks the day that just ended. The ceiling is read from the scheduler Worker's own vars (`readCaps`), as the app and the workspace Worker read theirs: a ceiling changed on one Worker must be changed on all three (`madison`, `madison-workspace`, `madison-scheduler`), or the scheduler pages for a ceiling the others no longer hold.
- **Purge** (`purge-deleted.ts`): in the 04:00 UTC run, each chat and routine that has been in Deleted for more than 30 days goes for good. One question to the database gives the workspaces that have one (`madison_workspaces_with_due_deletes`, migration `0025`: ids only), and the run goes only to those, for 4 minutes at most. When that question fails, the run deletes nothing in any workspace, and staff are paged with an error line `PAGE STAFF: …`: the next day asks again. `left` in the log says how many of those with something it did not reach, and the last line (`The daily purge ended`) how long the question and the whole run took. A chat goes first in the workspace's object (`purgeChat`: its text, images and saved session), then its rows. At most 50 chats of a workspace in one run; one that fails is tried again the next day. The chats after the ones that failed go in the same run when the var `PURGE_PAST_FAILED_CHATS` is `on`; it is `off`, so the run only logs how many wait (`chats`) and how many of the first 50 failed (`failed`): the ones that wait are blocked only when all 50 fail each day. The order of the workspaces is new each day. The var `PURGE_DELETED_CHATS` is `on`; with any other value, or none, the run deletes nothing and logs how many it would delete. Then one log line for each workspace with the size of its saved sessions, and how many copies have no record. Those are only counted. It also asks each workspace's object to delete the sessions that all chats shared before; the workspace Worker's own switch decides (`DELETE_OLD_SHARED_HOMES`, `off` by default).
- **Late rules** (`packages/core/madison/setup/spike-rule.ts`): the setting `LATE_RULES` counts, deletes or makes again click price rules that Madison itself made in Zernio, and without a value it does nothing.
- **Consumer** (`consume.ts`): runs the message's sweeps with the same `sweep()` as the timer, and acks or retries each message on its own. Just before the first sweep of a message that runs, it asks the workspace's caps (`limits.ts`) to count the workspace's run of the message's hour, in that hour's window: the cap is one hourly run per workspace, so the first message of a workspace's hour counts it and the other accounts of that hour pass. A cap that opens at a known time sends the message back until then (12 hours at most); one that refuses for good (a suspended workspace) drops it. A kind that already ran in the message's hour, well or not, does not run again, so a second delivery does nothing; only a sweep closed as abandoned runs again. A daily check of the schedule that could read nothing, for a reason that can pass, runs once more about three hours later on the same day of the ad account: the row holds the note, and the hourly cron sends the message (`packages/core/madison/second-check.ts`). The sweeps of one message have 12 minutes (`MESSAGE_MS`): a source with no time left is marked as not read, and a kind that would start late gets a delivery of its own. The reads that go campaign by campaign, 5 seconds each, end 2 minutes earlier, or do not start when they cannot fit (about 100 Google campaigns). A sweep that could not start, or that waits for another sweep on its ad account, comes back after 1, 2, 4, 8, then 15 minutes, for up to an hour (8 deliveries), then is dropped. A wrong body, an account that is gone or off, or a message older than a day is dropped at once.
- **Agent jobs** (`jobs.ts`, `job-prompt.ts`): a sweep's job request stores the job's row, then starts one Workflow (`AgentJobWorkflow`) with the row's id. A job never waits for a person: a tool that needs an Allow is refused inside it, and a change is only staged. The Workflow's steps:
  1. **Caps**: asks the workspace's Durable Object (`check`). A refusal with a time sleeps until then, at most a day at a time, plus a spread of up to 5 minutes from the job's id, so the jobs that one cap held do not all wake at once. Only a refusal after that time has come counts: a kill switch (refused until the next 00:00 UTC) is waited out, and after 3 such refusals, or one with no time, the job closes as not accepted.
  2. **Prompt**: in the job's workspace, reads its input as the web app's input route does for madison-agentd (cut to the kind's size, through JSON; one still over the kind's cap closes the job as failed, as madison-agentd refuses it), and, after that transaction, builds the prompt with madison-agentd's own function (`@madison/jobs`), for the cloud's sandbox: Zernio's MCP server only, no site to fetch, no page fetch and no write path. The brain files the prompt names are read from the workspace's brain in R2 (`BRAIN`). An input with nothing to judge is answered without a run, as madison-agentd does.
  3. **Run**: the workspace's Durable Object runs the job in its sandbox with the kind's result schema (`runJob(workspaceId, jobId, prompt, resultSchema)`, `WorkspaceJobRpc`). A check of the caps (`check`), a step of its own, comes just before each run, so no `runJob` goes out unless the caps allowed it just before; a refusal waits as in step 1, and its stalls add up with those of step 1. The run step itself only calls `runJob`: when the platform runs it again, the call gets this job's answer if the first call reached the object (the object gives it before its own caps), and else starts the job only on the object's own limiter's yes. So a refusal never holds back the answer of a run that went out. After the first run's answer, the Workflow waits for the caps for at most 13 days, a day under the 14 days the object keeps the answer. The object runs a job once and answers a repeated run of it with its stored answer (or `busy` while it runs), so the step is retried twice after a lost call or a timeout without a second run: no alert or staged change goes out twice. While another run is in the way (`busy`: another job, or a chat that holds the rest of the day's time) the Workflow waits 60 to 90 seconds and asks again, for two hours in all.
     When the model was too busy and gave no answer that can be used, the job runs once more, 30 to 35 minutes later (`runOnceMore`). A daily review also does when it had begun and the provider was then busy or down, if it used few tokens (`begunJob` in `infra/worker/src/workspace.ts`). Before it starts, `second-run.ts` looks at the row, the ad account, the key and a newer job of the kind, and the object asks the workspace's limits again. A second failure ends the job.
  4. **Store**: the answer is cut to the schema's limits, its shape is checked (core's job contract), and then the rules against the input, as madison-agentd checks it, then stored with core's `applyAgentJobOutcome` in the job's workspace. An answer that does not fit closes the row as an invalid result.

  A job that never ran (a cap before any run, a job that is gone, a sandbox that stayed busy, a run the object answered `not-started`) closes as not accepted, so the next sweep asks again; a job that ran, or may have, and did not end well closes as failed (also a cap that ends it after a run went out), and so does an input too large to review, as madison-agentd refuses it.

- **Routines** (`routines.ts`): a second cron, each minute, reads the active workspaces and starts each routine that is due, with the same `runDueRoutines` as the timer. The run is a chat message of the person who made the routine, sent to the workspace's Durable Object (`sendMessage`), so the workspace's caps and keys apply. A busy workspace is tried again after 5 minutes, and one at its cap after an hour. Five workspaces run at the same time, and they take turns: a turn starts at most 10 runs in at most 10 seconds, then the workspace goes to the end of the line. After 40 seconds of turns, what is left waits for the next minute. Each minute begins at another workspace. A workspace has at most 50 routines and follow-ups (core's `chat/routine-limit.ts`). A run that is more than an hour late does not start by itself: a follow-up then waits for a person, and a repeating routine goes on from its next time. A follow-up that could not run for a day waits for a person too. A routine whose maker left the workspace is turned off.
- **Results of ad changes** (`ad-change-ends.ts`): the hourly cron asks how the confirmed ad changes ended that nobody looked at since, so that the chat has its mark. It reads the audit log of each active workspace with the login `madison_scheduler`, and calls the workspace's Durable Object (`adChangeResults`) only when a change is open. It confirms nothing. A workspace that staff suspended is not read. A self-hosted scheduler does the same after its hourly checks, through madison-agentd.
- **Trip to the database** (`database-trip.ts`): each run of the two crons, and each message of the checks, asks the database one empty question (`select 1`) on the connection that it has open already, and logs `Trip to the database` with the kind of the run (`minute`, `hour` or `check`) and the milliseconds. No answer within a second, or an error, gives no line and changes nothing in the run. The clock of a Worker moves only with input and output, in whole milliseconds.
- **The Worker** (`worker/index.ts`, `wrangler.jsonc`; its logic in `entry.ts` and `bindings.ts`): the crons at the start of each UTC hour and of each minute, the queue's consumer, and the jobs' Workflow (`madison-jobs`, binding `JOBS`), which reads the brain bucket (`BRAIN`). Each call gets a database of its own on Hyperdrive (`withRequestDatabase`), with the login `madison_scheduler`, which row-level security holds. Its secret `MADISON_SECRET_KEY` opens each workspace's stored Zernio key: without it the Worker refuses every message. The consumer's config: `max_retries` 30, so the queue does not drop a message before the consumer does (7 retries for a sweep that could not start, and the rest for a cap's waits, which the queue counts too); `max_batch_size` 1, so one call runs one account's sweeps within the consumer's 15 minutes; `max_concurrency` 3 (see below). `pnpm --filter @madison/scheduler cloud:bundle` builds it without a deploy. The deploy is a step of `.github/workflows/cloud-deploy.yml`, after the migrations and the app Worker: `wrangler.jsonc` has one environment, the hosted service (Worker `madison-scheduler`); `scripts/cloud/hyperdrive.mjs fill` writes it as `wrangler.deploy.json` with the ids of the Hyperdrive configs it names (`hyperdrive:madison-scheduler-db`, and `hyperdrive:madison-staff` for the kill switch), and the secrets `MADISON_SECRET_KEY` (and `MADISON_SECRET_KEY_V1` during a key rotation) go through a secrets file.

Each message runs in its workspace (`entry.ts`):

- Its company settings and its Zernio key are read in one short transaction of that workspace (`withMadisonWorkspace`), and stay in core's workspace context for the whole message, which the code under a sweep reads (`inWorkspace`). `resolve` takes the account from them, and a Zernio client of the workspace's key; a workspace with no key yet sweeps nothing.
- Its database is `workspaceDb` (`workspace-db.ts`). A sweep calls Zernio for minutes between its queries, longer than a login may stay idle in a transaction (60 s), so each statement runs in a short transaction of its own with the workspace set (`withWorkspace`), and a transaction of the sweep (`db.transaction`) runs as one such transaction.
- Its caps come from the workspace's Durable Object (`startSweep`, `limits.ts`). Until that object has the call, it throws, and no sweep runs.

The dispatcher reads each workspace's settings in a `withWorkspace` of its own.

### An order for alerts

The queue also takes an order to make Madison's alerts on one ad account now (`rulesMessageSchema`). The web app sends it when a person chooses an ad account, or gives Madison the right to make rules. It answers the person at once: a Worker has 30 seconds after an answer, and some twenty calls to Zernio one after the other can take longer.

- The web app marks the ad account's row in `madison_rules_setup` as `making`, held by nobody, and then sends the order. The consumer takes the row, first takes the rules that are there as Madison's own, and then makes the missing ones (`runRulesOrder` in `packages/core/madison/setup/rules-order.ts`). It uses the settings of then, so new alerts are made on the connection that the person chose last. Alerts that Madison knows already stay where they are.
- The row lets in one try at a time. An order that finds it held comes again after 1, 2, 4, 8, then 15 minutes: a try that stopped with its process lets go after 15 minutes. The same order twice makes nothing the second time.
- A try can be cut at any point. Before each call to Zernio, Madison notes what it asks for (`asked:<ad account>:<check>` in the row `install:check-save` of `madison_state`), with a key for `Idempotency-Key`, and the note ends when the id is stored. The next try looks at Zernio first, and takes the alert that is there as its own when it is on the same login, does exactly what the note says, was made in the time of the call, is the only one, and no other workspace knows its id or asked for the same alert then (`packages/core/madison/services/lost-alerts.ts`). `isElsewhere` asks that last question with the staff login, and gets only yes or no. An alert with a name of Madison that is not proven to be its own stays, and the page asks the person.
- A set that a version without these notes left (up to 0.1.9) gets the same look from the hourly check, five times at most.
- An order counts as no check and uses no cap. A stopped workspace, or one that is being deleted, gets no alerts.
- A lost order costs an hour at most: the next hourly check of the ad account takes the row. So does one that comes to a consumer of a version before it, during a deploy.
- A self-hosted Madison has no queue: its web app makes the alerts after the answer.

The consumer writes `Times of an order for alerts, in ms`, with `waited`: from the person's press to the start.

### The round

The consumer runs three messages at a time, and the round is planned for two of them (`planRound`). So the third place is free for the first check of a new workspace, or for a check that a person starts: these have no delay, and few messages of the round are ready at any moment.

- The hourly sweeps go first, one each 10 seconds, 55 minutes at most. The ad accounts that waited longest go first, so a round that did not finish does not leave out the same ones again. Two ad accounts of one workspace are about 20 seconds apart, because they share the limit of calls that Zernio gives their login.
- The daily and weekly sweeps go after them, one each 35 seconds, and go on in the hours after it, 11 at most. Such a sweep keeps the day of its own hour in the ad account's time zone, also when it runs after midnight there.

The limit: about 290 ad accounts with an hourly sweep; about 250 when all of them have their daily sweep in the same hour, and about 200 when the weekly one is in that hour too. The plan takes 20 seconds for an hourly sweep and 70 for a daily one. Above the limit the round takes the third place too, and the cron writes the warning `The hour is too short for the round`. No sweep is lost, but a first check can wait. Then the consumer needs more places (`max_concurrency`), with more database connections for this login.

A new ad account gets its first daily check, and so its first report, right after its first good hourly check (`startFirstDailies` self-hosted, `queueFirstDaily` in the cloud), once, and not when the planned one comes within three hours.

### Messages at the same time

Three messages run at the same time (`max_concurrency` 3), and one process can serve more than one of them. Nothing of a workspace stays in the process: its settings and its Zernio key are in core's workspace context, and each message has its own database. `messages-at-once.test.ts` holds this. Each message takes 2 database connections at most (`worker/index.ts`), of the 8 that the login has when the database allows 50 connections: 2 stay free for the crons and the agent jobs. With a smaller database the login has fewer (`scripts/cloud/hyperdrive.mjs`), and a message waits a moment for one.

On one ad account only one sweep runs at a time, of any kind (`packages/core/madison/repositories/sweep-turns.repository.ts`). Another message comes again after 1, 2, 4, 8, then 15 minutes. The lock is the `running` row of the sweep, so it covers the check and not the agent job after it. The row's id names its message. When the queue delivers the same message once more, the row of its own first run is closed and the message starts again at once. A message whose process ended in three runs is dropped, with an error line, so it does not hold the ad account. A run whose row was closed meanwhile stores nothing and asks for no agent job: it stores all its results in one transaction, which first locks its row.

The consumer writes one line for each message, `Times of a sweep message, in ms`: `settings` (with `login`, the renewal of the Zernio token, in it), `start` (what comes before the first sweep), `zernio`, `database`, `rules` (the tries of Madison's own rules after the sweeps) and `all`.

So that one ad account does not hold up the others, a daily and a weekly sweep each run at most 3 times in 20 hours on one ad account, and a person can start one by hand while fewer than 2 ran (`packages/core/madison/repositories/ended-sweeps.ts`; a sweep that died does not count). A sweep with no place yet, after an owner moved its hour, waits in the queue until one opens. The consumer writes the line `The sweep queue is late` with `waitedMinutes` when a message waited 30 minutes or more for its first delivery, or 85 minutes for an hourly sweep of the round. A daily or weekly sweep of the round can have a planned delay of up to 12 hours, so its line comes only after that. The same is true for one that a person starts in the first 15 minutes of an hour.

## Madison's rules in Zernio

The rule checks are ad rules that Zernio runs. `packages/core/madison/rules/definitions.ts` defines them. A person puts them on the ad accounts, and runs this again after a change of the definitions or of the thresholds in `madison.yaml`:

```sh
export DATABASE_URL=...                # Madison's database: it holds the ids of Madison's rules
export ZERNIO_RULES_API_KEY=...        # a key that may write, of the team that owns the ad accounts
pnpm sync-rules                        # a dry run: prints the steps and writes nothing
pnpm sync-rules --apply                # does them; it asks first before it writes over a rule of Madison's that a person changed or paused (--yes: no question)
```

In Docker there is no pnpm, and the container has `DATABASE_URL` already. Leave `--apply` out for a dry run:

```sh
docker compose exec -w /app/apps/scheduler -e ZERNIO_RULES_API_KEY="$ZERNIO_RULES_API_KEY" scheduler node --import tsx src/sync-rules.ts --apply
```

On a self-hosted install (`MADISON_AUTH=local`) and in the cloud (`MADISON_MODE=cloud`), the web app makes the rules when an ad account is chosen that has none of them, after it answers the choice (`packages/core/madison/setup/setup-rules.ts`). When that try fails or its process stops, the job `rules` tries again: after 5 min, 30 min and 2 h, then every 6 h (`MADISON_RULES_RETRY_MINUTES` changes the waits). Each try writes one line: `Madison's rules for <platform> account <id>: made N`, or `failed: <Zernio's message>; next try at <time>`. There is no next try when a rule with one of Madison's names is there that it does not know by id, or when the failed try made some rules: then the person chooses the ad account again, which makes the missing ones, or runs `sync-rules --apply`, which marks the row ready too. An ad account with stored ids of Madison's rules costs one read of the database each minute, and no call to Zernio. The web app and the job hold the ad account in the table `madison_rules_setup` while they try, so only one of them makes its rules at a time, and they make nothing when a rule of Madison is there. They take `ZERNIO_RULES_API_KEY`, else the key of the scheduler or the one that a person typed, and refuse a key that may not change rules. The cloud has no job `rules`: its sweep consumer (`src/cloud/consume.ts`) tries once an hour per ad account, after that hour's sweeps, with the same waits. A try there also finishes a set that a try of its own left part made, with creates only (a rule of Madison that a person changed stays as it is), because the cloud has no `sync-rules` to run. A try marks the row (`made` = -1) just before it makes the first rule, so only such a set is finished: rules that Madison adopted by name, or a set that was made and a person changed since, stay as they are. A row in `making` or `failed` with `made` null is of a version before the mark, whose try may have left a set part made: the cloud's retry takes it also when it has no next try, and finishes it once. A rule with one of Madison's names that it does not know by id stops the try for good, so that no second copy is made, but not before Madison looked if it is its own (see _An order for alerts_). Self-hosted, the job `rules` also finishes a set whose process ended in the middle; one that failed waits for a person.

This command also adds the missing ones, renames and updates rules, turns a paused one back on, and turns off the ones that Madison does not use any more.

Only `--apply` after the `--` writes. A dry run also takes the scheduler's read-only key, `ZERNIO_API_KEY`. When none of these is set, both take the key that a person typed in the web app. Outside the container, that needs `MADISON_SECRET_KEY` of `.env` in the environment too: without it the typed key cannot be read, and the command stops. A dry run works before the migration that makes `madison_own_rules`. On an account that was never adopted, it prints each rule that Madison would take as its own.

Madison knows its own rules by id, in the table `madison_own_rules`. A person's rules on the same account are never changed, whatever their names. The first sweep or sync of an account stores the ids of the rules that already have one of Madison's names. It does this once. After that no name is read.

Zernio does not say who made a rule. So when two or more rules match one check by name, Madison takes none of them, changes none of them, and logs their ids. The check then has no rule until a person does one of these:

- Run `pnpm sync-rules --apply`: Madison creates its own new rule. The old ones stay on, so turn off in Zernio the ones you do not need.
- Keep one: rename the others in Zernio, and delete the account's row in `madison_own_rules`. The next sweep adopts the one that is left.

When a first sweep finds no rule of Madison on an account that has them, the Zernio key could not see the account. Fix the key and delete that row before you run the sync: a sync with an empty row creates every rule a second time.

### When checks are not set up

A new install has none of Madison's rules, so its checks cannot run. A sweep then ends as `checks-not-set-up`, not `ok`, and names the checks in `notSetUp`. It still does the rest of its work, and it closes no open problem of those checks. The Checks card of the app names them too. A rule or the status automation that is turned off in Zernio counts as missing.

Zernio keeps hourly numbers for some ad accounts only, and refuses a rule that needs them on the others. A check with no rule that Zernio takes is `not-available` on that account. That is no gap: the sweep stays `ok`. The sweep asks Zernio for this only when such a rule is missing.

When Zernio starts to keep the hourly numbers of an ad account, a hosted Madison makes the rules that were left out, after the hourly sweep: until then the check is `rule-comes`, or `rule-waits` while Madison may only read. A self-hosted Madison waits for the sync above. Madison makes no new `cpc-blowout` rule now: with none on the account, that check is `not-made`. None of these is a gap.

The row in `madison_sweeps` keeps the status `ok`. The reason is in `summary.skipReasons`: `rule-missing`, `not-available`, `rule-comes`, `rule-waits`, `first-run` (the rule is new and did not run yet) or `not-made`. To set the checks up, run the sync above, or use Settings on a self-hosted install.

## Shadow mode

`MADISON_SHADOW` turns it on. The Node timer has it off when the value is empty or `off`. An entry that passes no value has it on: the shared code treats anything but `off` as on. In shadow mode:

- The sweeps run in full. They read Zernio and write the madison database (sweeps, findings, events, scorecards, keyword audits).
- The sweeps ask madison-agentd for no job. With no job, Madison writes no alert (her alerts come from the agent's jobs).
- No chat routine runs.

## Data

- **Madison's database**: `DATABASE_URL`. Each job opens its own client (`src/shared/pg-db.ts`). Every `madison_*` query names the account's `workspace_id` (`config.workspaceId`); the routines run per workspace.
- **Zernio's data**: only over Zernio's public API with `ZERNIO_API_KEY` (older name: `ZERNIO_STAFF_API_KEY`; `@madison/core/zernio-api`). As a Node process with no such key, it reads the key that a person typed in the web app from the database before each run (this needs the web app's `MADISON_SECRET_KEY`). It skips its runs while there is none, and warns once. An entry first calls `registerZernioReads(env)`, which runs `setZernioReads(zernioApiReads(zernioApiFromEnv(env)))`: once at the start in a Node process, or in each handler where there is no `process.env`. The Meta objects of the Meta sweep go through those reads. The sweep's sources read the same client.

## Tests and type check

```sh
pnpm --filter @madison/scheduler test
pnpm --filter @madison/scheduler typecheck
```

`src/migrate.test.ts` needs an empty Postgres in `MADISON_TEST_DATABASE_URL` (it creates and drops its own database) and is skipped without one. CI (the job `scheduler` of `.github/workflows/ci.yml`) has one, and runs both commands on GitHub's runners. `.github/workflows/compose.yml` runs `pnpm start` there on the example company, with compose and a fake Zernio API.
