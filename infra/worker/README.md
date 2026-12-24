# Cloud Worker: the Workspace Durable Object

Madison cloud only (`MADISON_MODE=cloud`). Self-hosted Madison does not use this folder.

One Durable Object per workspace (`src/workspace.ts`). It keeps each chat's event log, streams it to the app over
WebSockets, holds the Allow / Deny cards, and drives the workspace's sandboxes (Sandbox SDK 1.x on `ctx.container`).

## The sandboxes

Each run has a sandbox of its own: a chat never waits for a job, and three chats answer at once (the cap `sandboxes`, default 4, less the
place that chats leave for a job). A chat has one turn at a time. A Durable Object has one container: the first chat runs in the
workspace object's own, and each run beside it in the container of a second object, `SandboxObject`, named `<workspace id>:job`, or
`<workspace id>:chat-2` to `:chat-8`. Any chat can run in any chat sandbox: its HOME comes from R2 before each run.

- `src/sandbox-lane.ts`: one lane for each sandbox, with the run in it and the account of its time. Each lane has its own keys in the
  workspace object's SQLite, so a restart stops and counts each.
- `src/sandbox-host.ts`, `src/sandbox-object.ts`: the second object. It only holds a container. It takes calls that name the workspace
  in its own name, and a hook of that workspace only. It decides nothing, and stores one mark: its
  workspace is deleted, so no sandbox starts there any more.
- `src/sandbox-remote.ts`: that container with the interface of the object's own, so a run does not know where its sandbox is.

All runs of a workspace share its caps, its keys and its brain (`src/run-limits.ts` counts them together). Each run holds its minutes of the
day, and their cost in the spend of the month, from its start; a run counts the sandboxes of those that began before it. So runs that start
together never pass a cap together. Each run has its own address (its token), and one never acts for the other. A chat's sandbox has the
saved session of that chat only. A job's sandbox has no way to the saved sessions, nor to a chat's tools.

**The way back.** `JOB_SANDBOX` and `CHAT_SANDBOXES` in `wrangler.jsonc`: `own` (now), or `shared`, which sends jobs, or chats, to the object's
own container again, one run at a time. After a fault, set `shared` and deploy: Cloudflare refuses a rollback to a version before the class
`SandboxObject` (the migration `v2`). A sandbox that still runs then is stopped and counted. Keep the class and its binding.

**One sandbox only.** A workspace whose cap `sandboxes` is 1 has them in turns: a job gets `busy` while a chat runs, and a chat that
goes on after a card waits until the job ends, and so does a new message.

**The line.** A message with no free sandbox or place is stored and waits (`moveLine` in `src/workspace.ts`, table `line`): one for each
chat, 50 chats at most. The chat reads its place (`session.status` with `queued` and `position`), and Stop takes it out. Each end of a run
moves the line, one chat at a time: first the chats whose cards are answered, then the message that waits longest. When it leaves the line,
its sender (still a member?), the key, the images and the caps are checked again, and the limiter counts its turn. A cap that is not about
the runs that go now ends the wait, and the chat says why; one that is reached already when the message comes refuses it at once. A check
that fails keeps the message, and the alarm tries again after 30 seconds (images that cannot be read: three times). Room can also come back
without the end of a run (a new day, a raised cap): the alarm asks for it every five minutes. After a restart of the object the line goes on
by the alarm. An Allow does not get old while its chat waits to go on from that card.

**What hangs.** The set-up of a sandbox, the start of its CLI and its stop each have a deadline (`src/workspace.ts`,
`src/sandbox-lane.ts`). What goes on past every deadline ends the workspace object (its alarm), with all its runs.
A sandbox whose stop failed keeps its time and its hold, takes no run, and is stopped again by the alarm every 30 seconds, until the
latest end that its run could have. Then its time is counted and nobody calls it any more: a job's sandbox ends by its inactivity time,
which each new call would put off, and so does that of a chat in another object. The one in the workspace object's own container ends so when
that object itself is quiet; until then each new chat beside it tries to stop it again. New chats go to the other sandboxes first.
What it runs on after that end is not counted.

**Brain reads.** The storage gateway of each brain mount knows its sandbox (`S3Gateway`, `LaneS3Gateway` in `src/index.ts`), so no run uses
up the reads of another. The day's limit is for all together.

## A chat turn

1. The app Worker signs the member in and sends the message by RPC (`sendMessage`; the shared type is
   `packages/core/madison/workspace-chat-rpc.ts`, the app's side `packages/core/madison/chat/agent-backend.ts`). The
   workspace is always the one of the member's session. The object refuses a second turn of a chat while one runs or waits (409); a turn past the cap of sandboxes waits in the line.
   The chat's stream is a WebSocket to the object (`x-madison-workspace`, `x-madison-user`, `x-madison-chat`,
   `x-madison-after`): the object sends the stored events after `after`, then each new one, in madison-agentd's event
   format (`user.message`, `assistant.message`, `request.opened`, `request.resolved`, `session.status`,
   `turn.completed`, `error`, and `session.staged`, `session.committed` and `session.discarded` for its brain edits). The app relays them to the browser as madison-agentd's SSE, so the chat page is the same.
   The events are kept in the object's SQLite (`events`), not in Postgres.
2. The object reads the workspace's model choice (its sealed row; none: Claude), asks the limiter (packages/core/limits), then starts a sandbox: no Internet, the brain `ws/<id>/brain` mounted
   read-only at `/mnt/brain` (`brainMount` of the brain store), and the chat's own HOME (its CLI's session files) restored from
   `ws/<id>/chat-homes/` of the same bucket. Before each run the object builds the agent's folder, `/workspace` (`src/brain-copy.ts`; see
   "Madison in the sandbox"). After a chat's run, what the chat changed in it is staged in R2 for a person to publish
   (`docs/internals/brain-store.md`). If the brain cannot be copied in time, the chat gets its texts with the assets read-only, and its edits of
   that turn are not kept.
3. The agent CLI runs the turn. Its output streams to the browsers. The sandbox's image is `infra/sandbox/`; the CLIs'
   command lines are in `src/cli.ts`.
   The turn does not need a reader: with the tab closed it goes on, and its answer is in the object when the person comes back. While a
   run goes, the object sets its alarm every 30 seconds, so a quiet object is not put away in the middle; and one that is lost all the same
   (a restart of the platform, a deploy) starts again by that alarm and tells the chat that the turn stopped. What was written stays. When
   the alarm finds a run that goes on after any run has ended, something in it hangs: the object then starts afresh (`ctx.abort`).
4. After the turn, the chat's HOME is saved to R2 in place of its copy before, and the sandbox is stopped. Over 300 MB in a chat, or 1 GB
   in the workspace, the new copy is not saved and nothing is deleted: the chat starts a new CLI session with its history and its stored images (`src/replay.ts`)
   and says so. Its copy goes when the chat is deleted for good: by a person, or by the scheduler 30 days after the chat was deleted
   (`apps/scheduler/src/cloud/purge-deleted.ts`, when its `PURGE_DELETED_CHATS` is `on`). `ws/<id>/sessions/` has the HOME that all chats shared before: nothing
   reads it, and it is kept (its records are in the object's table `shared_homes`) until `DELETE_OLD_SHARED_HOMES` is `on` (`src/old-homes.ts`; `off` by default). Every run gets a new sandbox, so a process that one
   run leaves behind cannot act in the next one. A run that does not end (a turn cap, a card, or a process that holds
   the output open) is cut off with its sandbox after a grace time.

## Madison in the sandbox

An agent CLI alone is not Madison. Before each chat turn and job the sandbox gets what a self-hosted agent has, by the same code:

- **The folder** `/workspace`, where every CLI runs: `CLAUDE.md`, `knowledge/`, `assets/`, `.claude/skills/`. The workspace's own files win;
  Madison's defaults (`defaults/`, in the image) show under them. `infra/sandbox/agent-folder.mts` lays them, with the rules of
  `apps/server/src/agent-paths.ts`.
- **The instructions.** Claude Code reads the folder by itself, with the folder's settings only (`--setting-sources project`) and
  without its own memory. A chat's HOME is kept between its turns, so before each run everything in it goes but the CLI's
  conversation (`cleanHome`): no turn leaves settings, instructions or memory for the next one. The agent of one chat cannot reach the HOME
  of another. Codex and Gemini get the same text as one file that they
  always load (`~/.codex/AGENTS.md`, `~/.gemini/GEMINI.md`), written again before each run (`apps/server/src/runtime/instructions.ts`).
  A short note says what is different in the cloud (`cloudNote`).
- **The tools of the texts.** `packages/chat-tools` has the one list of Madison's own tools in a cloud chat (`CHAT_TOOLS`). A default text or
  a skill on a tool that is not in it is left out (`apps/server/src/agent-texts.ts`), and is back when the tool is added. A rule that must
  always hold never shares a sentence with a tool's name. The chat's `/` menu lists the same skills
  (`packages/core/madison/chat/cloud-skills.json`; `apps/server/test/cloud-skills.test.ts` keeps it true).
- A folder that cannot be built ends the run with an error: it never goes on as a plain agent program.
- A default that a chat edits here is published as the company's own file as it read it, without the texts on tools that were not there. As in
  self-hosted, later versions of that default do not reach it.

The image holds only public files: `defaults/`, the templates of `examples/company/`, and the code above. `test/real-cli.test.ts` runs the
three real CLIs, for chats and jobs, and checks the text that reaches the model.

## Cards

A Zernio write outside ads needs a staff member's Allow, as in self-hosted Madison. The outbound hook asks the object
for a card. The object stops the CLI, saves HOME and stops the sandbox: the card waits for free. On Allow or Deny (the app's respond route, by RPC
`answerCard`), the chat resumes in a new sandbox. An Allow lets that exact call pass once. A card closes after a day without an answer.

A question of Madison (`ask_question`) is a card too, and waits the same way. Its answers come by RPC `answerQuestion`, and the next run
of the chat gets them in its prompt. Stop closes an open card and ends the turn; it also drops an Allow that no call used yet. The
answers stay in the object (`carry`) until the chat's saved session has them, so a run that fails does not lose them. A call that used its Allow stays there as a fact, never as an order to call it again. After a card that
nobody answered, the next prompt says so.

## Madison's own tools

`CHAT_TOOLS` (`packages/chat-tools`) is the one list of the tools that a cloud chat has. The outbound hook serves them to the three CLIs
as the MCP server `madison` (`src/web-mcp.ts`), and the chat's instructions name the same list. A job has none of them.

The tools for routines, alerts and chats (`create_routine`, `delete_alert` and the others) change what people edit in the app. Each change
needs an Allow for that exact call; `list_routines` and `read_records` only read. The object runs the call in core
(`packages/core/madison/agent-actions/run-cloud-action.ts`), in a transaction of its own workspace, as the person whose words the turn
follows: who sent the message, or answered a card in words after it. A change acts for the person that its card names.
`launch_chat` runs as a request of the app does, with no transaction around it: the new chat must be in the database before its first
message starts a run. With three chats at work that message waits in the line. When it is refused at once (a cap is reached), the new
chat goes to Deleted and Madison says why. The person must still be a member. A scheduled run reads routines and changes nothing.

## Steps and menus

**Steps** (`src/steps.ts`). The chat stores what the CLI prints as a self-hosted chat does: the thinking, the text, and each tool call with
its answer (`assistant.message` with a `tool_use`, then `tool.result`). Three things are different:

- a call is stored once it has its answer, so a step shows when it is finished: a call that waits for an Allow ends the run, and its card
  stands for it;
- Madison's own tools that make a card are stored by the object (`showTool`), not from the output;
- a turn shows at most 200 steps (`MAX_STEPS`), and each input and answer at most about 8 KB. The run's own token is taken out.

A step that failed says that it failed, with an Error ID. Madison reads why from her tool. The log has the reason only for Madison's own
tools and Zernio's: what a failed command printed can be the workspace's files, so it stays out.

The history that a new CLI session gets (`src/replay.ts`) has no steps. Of a page that Madison read, it has only the address.

**The `/` and `@` menus.** The web app reads them (`packages/core/madison/chat/read-catalog.ts`): Madison's skills, tools and files from
`cloud-skills.json` and `cloud-references.json`, and the workspace's own from its brain. Before the CLI starts, `src/message-note.ts`
looks up which of the names in the message are files in the agent's folder, and puts the note of a self-hosted chat ahead of the message
(`tokenNote` in `packages/chat-tools`). The chat keeps the message as typed.

## Routines

The scheduler's Worker looks for due routines each minute (`apps/scheduler/src/cloud/routines.ts`) and sends each one to its workspace's
object as a message. If its chat has a turn already, the routine waits 5 minutes; if other chats run, its message waits in the line. If the workspace is at its limit, it waits an hour.

## Jobs and sweeps

A job (`runJob(workspaceId, jobId, prompt, resultSchema)`, from the scheduler's Workflow; the shared type is
`packages/core/madison/workspace-job-rpc.ts`) never waits for a person, as in self-hosted Madison: it runs the job rule
(`zernioJobDecision`, ads reads only), so a tool that would need a card is refused at once, with the reason given to the
model. Its CLI runs in the agent's folder (`/workspace`), as madison-agentd runs a job in the live folder, so the paths of the job
prompts (`knowledge/...`, `.claude/skills/...`) resolve as they are. Nothing that a job writes is kept. The CLI answers with JSON that fits the result schema, as madison-agentd runs a job: Claude Code with
`--json-schema`, Codex with `--output-schema` and the job's note, and Gemini (no structured output) with the job's note and
the JSON instructions before the prompt (the words are `apps/server/src/runtime/job-answer.ts`). The object gives back
the JSON; the Workflow checks it against the full schema and stores it.

Each job runs once. Its answer is kept in the object's SQLite (`jobs`, 14 days): a step the Workflow runs again gets the
stored answer, or `busy` while the job still runs, and a job whose run a restart cut off is answered as failed, never run
again. When the agent never ran (a call that is not valid, the limiter's refusal, a sandbox that failed before its CLI
started), the answer is `not-started` and nothing is kept, so the same job id runs when asked again.

`startSweep({ workspaceId, hour })` is the scheduler's limiter before the sweeps of one message
(`apps/scheduler/src/cloud/limits.ts`). The object reads the workspace's status and caps from Postgres
(`loadWorkspaceLimits`, through Hyperdrive), then `src/sweeps.ts` counts one sweep run per UTC hour with the limits'
`WorkspaceLimits` on the object's SQLite (`madison_limit_counters`) and marks the hour (`madison_sweep_marks`): the
other messages of that hour count nothing and check only the status. `check({ workspaceId, action: 'job', now })` is
the same limiter before a job: the limits' `canStartJob`, which counts nothing. While only the runs that go now (or one that
a restart cut off a moment ago) hold the rest of today's sandbox time, it lets the job through: `runJob` answers `busy`, and
the Workflow asks again in some minutes, not tomorrow.

The job check reads the global kill switch (the limits' `readKillSwitch`: the infra spend of all workspaces today
against the install's ceiling), with the staff login (`HYPERDRIVE_STAFF`, as the app Worker). While it is on, jobs wait
in their queue until 00:00 UTC, when the switch is off by itself. Sweeps are plain code with no AI and keep running (the
jobs they start are held by the job check), and chat keeps working: neither reads the switch. If the switch cannot be
read, the job check fails and the queue tries it again. The logic is in `src/limits.ts`.

## The outbound hook

`src/outbound.ts`. The sandbox reaches only three placeholder hosts (the third only in a chat) and the SDK's own storage gateways, which open only this
workspace's brain, read-only, and the one backup that is running. Every other host is refused:

| Host                      | Goes to                                                                                                               | Adds                                                                            |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `ai.madison.internal`     | AI Gateway: only the model calls of Anthropic, OpenAI and Gemini (`src/model-body.ts`)                                | the gateway token and the workspace's own key; with no key, the call is refused |
| `zernio.madison.internal` | the Zernio MCP server, each message checked with the self-hosted Zernio rule (`apps/server/src/zernio-guard.ts`)      | the workspace's Zernio token                                                    |
| `tools.madison.internal`  | Madison's own tools of a chat, answered in the Worker (`src/web-mcp.ts`; for `web_fetch` the Worker fetches the page) | nothing: a page is fetched with no key, cookie or credential                    |

No key or token is ever in the sandbox (`test/no-secrets.test.ts`). Each run's addresses hold a random path, and they
serve nobody once the run's CLI has ended. A job is read-only.

A model request may not ask the provider to reach the Internet or a store of its own: no remote MCP server, web fetch
or search, URL context, code run, file or image by URL, read of a stored response, or cache (`src/model-body.ts`). Through the
gateway those would let data leave to any host, or reach objects that Madison does not check. One is let through:
Anthropic's web search, held to a budget per run of a chat turn (`src/web-search.ts`). A chat reads pages with
Madison's `web_fetch`. The design and its limits: `../README.md`, "Web access". The gateway token is required: AI Gateway logs and limits the calls with it.
Its log keeps the numbers of a call (model, tokens, cost, status) and not its text: each call says so (`cf-aig-collect-log-payload: false`).

Each workspace brings its own model keys, as self-hosted Madison does: its owner types them in Settings, and they are
sealed in `madison_secrets`. AI Gateway stores no provider key. For each model call the hook reads the
workspace's key of that provider (`src/keys.ts`, core `secrets/workspace-key.ts`, in the workspace's own transaction) and
adds it to that request only; with no key, the call is refused with "Madison has no <provider> API key yet. The owner can add it in Settings." and nothing
goes to the gateway. A chat checks the key of its CLI's provider before its run (`hasModelKey`): with none, the chat
answers that line at once, and no sandbox starts. The Zernio calls get the workspace's Zernio key the same way. The Worker needs MADISON_SECRET_KEY
(a secret) to open them.

## The caps of turns and jobs

`src/run-limits.ts` is the object's `Limiter`, with the limits' caps and the same row and counters as the
sweeps (the numbers of the admin page). Before a turn: the workspace is active and under its monthly spend, may wake a
sandbox (`sandboxes`, today's sandbox hours), has room in that spend beside the runs that go now, has model tokens left today, and is under its turns per hour and per day;
then the turn is counted. A job: the same with its job runs per day and the kill switch (the staff login). A refusal's
message goes to the person (the socket's `error`) or to the job's answer (`not-started`, or `busy` when only the runs that go
now are in the way). Before each run's sandbox
starts, also a chat that goes on after its card (not counted again), `beforeRun` checks the status, the monthly spend,
the sandbox, today's sandbox hours and tokens; a refusal stops the run with its message in the chat. Each run stops at
its turn or job minutes, or when today's sandbox hours end, with the limits' message. When the sandbox stops, the time it
ran goes to the object's own counters at once, then its cost to `madison_usage` (with turns and jobs). When the caps
cannot be read, the turn, the job or the run is refused.

Model tokens per day: before each model call that makes tokens (not a token count or the model list), the outbound hook
asks the object (`modelAllowed`: the run is current, and the limits' `canCallModel`, with the workspace's row read at most
every 30 s). A refusal is a 403; limits that could not be read are a 503, which the CLIs try again. The answer passes to
the CLI unchanged while `src/model-usage.ts` reads its usage (Anthropic, OpenAI and Gemini, JSON or a stream; a Chat
Completions stream is asked for it with `stream_options.include_usage`); at its end the object counts the tokens
(`modelUsed`). A cached input token counts as 0.1. Fail-closed:

- The check counts the call's most at once (its reservation: the request at 4 bytes a token, at most 1,000,000, and its
  largest output, `max_tokens` or the like, 8,192 when none, at most 128,000). The answer's count takes its place at its
  end: less is taken back in the reservation's windows, more is added today. A call cut off before any answer, one that
  ends in a gateway or network failure (502, 504, 524), and a 2xx answer with no body keep their reservation; a
  provider's error answer gives it back. The limiter takes back only a reservation it gave, once; it keeps them in its
  memory for 2 hours (1,000 at most), so after a restart of the object an open reservation stays counted with its answer.
- Calls at the same time see each other's reservations. Over the cap while some are open, the check answers 503 (try
  again in a moment), not a refusal until tomorrow; an open reservation older than 20 minutes no longer counts as open.
- An answer whose final usage is not read (cut off, a line over 1 MB, a JSON answer over 2 MB) counts at least an
  estimate: the usage read so far and the answer's bytes at 4 a token, with no usage read the request's bytes too; and
  at least its input read and its largest output, bounded at 1,000 tokens per second of the call, since a cut answer
  may be billed for thinking that was not streamed.
- OpenAI's `background` responses are refused (they go on after the answer), and so are more answers than one per call
  (OpenAI `n`, Gemini `candidateCount`).

The start of the sandbox, and the latest end its run can have (its time cap, the HOME copies, the grace time, the
container's inactivity time and a minute to start), are kept in the object's SQLite, with the last time the hook saw the
run (at most every 30 s). After a restart of the object, a sandbox it left running is stopped and its time counted up to
now, at most that end; one found already stopped counts up to 5 minutes after it was last seen.

Each run holds its most time (its time cap) of today's sandbox hours when it starts, and its real time takes the place of
the hold when its sandbox stops. So runs that start together share what is left of the day. The hold is in the object's
SQLite too: a restart settles it before the next run is checked. When others hold nearly all that is left, a run is refused
with words that say so, not "until tomorrow". A check of a cap and its count are one step (`alone` in `run-limits.ts`), for
turns, jobs, web fetches and model calls. The cost of the sandbox counts its CPU as if it was busy all the time: the
container does not tell its CPU time, and this is the most it can be.

A person sees the day's time before it is used up. When a chat's run starts with 30 minutes or less left (or a quarter of a
short day), the chat says so, once a day (`lowTimeMessage`, `tellLowTime`); a run that the day's time will cut within 30 minutes,
since others hold the rest, says how long it can take. Settings shows the used and the total time of today
(`agentTime`). In both, a run that goes counts with the time it took until now, not with its hold.

Keep `jobMinutes` under 28: a longer job passes the scheduler's 30-minute step (`apps/scheduler/src/cloud/jobs.ts`), which
then retries the step and gets `busy`.

## Limits of a cloud chat

- Cloud chats write only their reports to Postgres: the sidebar's status, attention and order do not follow a cloud chat's
  turns, and each open of a chat replays its whole log from the object (one burst, not paged).
- A message refused because its chat has a turn already (409) waits in the browser, which tries it again every 5 seconds.

## Tests

`pnpm --filter @madison/cloud-worker test`: fakes of the container, the mount, the backups, the sockets and the
upstreams; no Docker and no cloud account needed.
