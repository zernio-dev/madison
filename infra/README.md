# Infrastructure

What Madison runs on. `worker/` and `sandbox/` are the parts that only the hosted version has: it runs on Cloudflare, and is the same product as
self-hosted, behind `MADISON_MODE=cloud`. `docker/` is for the images of a self-hosted Madison (`Dockerfile` and `compose.yaml` are in the root).

| Folder     | What it is                                                                                                                                                                                                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `worker/`  | The workspace Worker: one Durable Object per workspace keeps its chats and its cards, drives its sandboxes, runs the jobs, and asks the limiter (`worker/README.md`).                                                                                                          |
| `sandbox/` | The sandbox image: up to four Linux sandboxes per workspace at once, one for each chat and one for a job (Cloudflare Containers, instance `basic`), with the same three agent CLIs as the self-hosted agent image, at the same pinned versions. No key or token is ever in it. |
| `docker/`  | What the agent image starts with: the three users and their `sudo` rules, the start scripts, and the pinned versions of the three agent CLIs, which the sandbox image takes too.                                                                                               |

The programs that the deploy runs, and that a person can run by hand, are in `scripts/cloud/`: `hyperdrive.mjs` (the database configs),
`gateway-token.mjs` (a check of the AI Gateway token), `zernio-client.mjs` (registers Madison at Zernio), and `log-sender.mjs` and
`log-words.mjs` ("Logs", "A log destination").

## How many sandboxes

The workspace Worker (`worker/`) sets no instance cap on its containers: with `scheduling_policy: durable_object` each
object starts its own container, and wrangler refuses `max_instances` there. What limits the sandboxes today:

- the cap `sandboxes` of each workspace (default 4: three chats and one job), which staff can change for one workspace. The app gets the
  object by the workspace id, and the object starts them (`worker/README.md`, "The sandboxes"). Nine is the most there can be;
- the container limit of the Cloudflare account;
- each workspace's caps (its sandbox hours a day, agent turns and jobs): the object checks them before each turn and job
  (`worker/src/run-limits.ts`), and answers the scheduler's check before each job and sweep (`packages/core/limits/README.md`,
  "Who calls what");
- the daily spend kill switch, which holds back new jobs and new sign-ups, not chat. The object reads the day's spend of all
  workspaces before each job. The scheduler's hourly cron checks it too, and pages staff the first hour it is on in a UTC
  day (`apps/scheduler/README.md`);
- the staff alerts of one workspace: a `PAGE STAFF: workspace <id>: …` line when it reaches a tenth of a cap, and once more at the
  cap (`packages/core/limits/README.md`, "Staff alerts"). The workspace Worker logs it, and the web Worker for the storage and the new
  chats of a day;
- staff, who can stop the whole service: on `/admin`, or with the workflow `cloud-stop` when the page does not answer
  (`packages/core/limits/README.md`, "Stop the whole service").

## Logs

The web Worker (`apps/web/wrangler.jsonc`), the workspace Worker (`worker/wrangler.jsonc`) and the scheduler
(`apps/scheduler/wrangler.jsonc`) log every request
(`head_sampling_rate: 1`) on purpose: Workers Logs choose at the start of a request, so a lower rate drops errors too, and
the line of an error id, or an `ALERT` or `PAGE STAFF` line, would often be missing.

Our own code masks keys, tokens and emails in the errors that it logs, and leaves out the values of a failed query
(`errorForLog` of `packages/errors`); the workspace Worker masks each line it writes (`worker/src/log-line.ts`). The
errors of better-auth go through the same mask, and so do those of a page (`apps/web/instrumentation.ts`):
`VINEXT_QUIET` turns off vinext's own line for them, which is not masked. A failure inside vinext itself (`[vinext]
Worker error`, `[vinext] App response stage error`) is still logged as it is. No line is made from message text; a model
provider's error, which can repeat a part of a prompt, is cut at 300 characters. Cloudflare's own line of a request has
the URL and the headers: it hides the run token and the values of `authorization` and `x-api-key`. The logs do have the
ids of a workspace, a person and a chat, the email of the person who changed a rule, the names of brain files, the host
and path of each page that a chat reads, and the address of a request that the outbound hook refused.

### A log destination

Off by default. With it, a fourth Worker, the log sender (`worker/src/log-sender/`, `worker/wrangler.log-sender.jsonc`), sends the lines
that matter to a service of your choice that takes a POST of a JSON list with a bearer token. There you can search them for longer
and make alerts. A self-hosted Madison has no log sender.

**Turn it on.** Set two secrets of the GitHub environment `production`, then deploy: `LOG_DESTINATION_URL` (the full `https://`
address) and `LOG_DESTINATION_TOKEN` (a token that may only add lines). The deploy makes the Worker and adds it to the three others
as their tail Worker (`scripts/cloud/log-sender.mjs`). A tail Worker of your own stays. Without both secrets nothing of it is deployed.
A wrong setting, or a deploy of the log sender that fails, is a warning: the rest of the deploy goes on.

**Turn it off.** Delete the two secrets, deploy again, and revoke the token at the destination. The deploy takes the log sender away from
the three Workers, but the Worker `madison-log-sender` stays, with its token. You can delete it after that deploy. If the deploy says
that the log sender was not set, the lines still go out: then only the revoked token stops them.

**Nothing waits for it.** The platform runs the log sender after a run of another Worker has ended. It tries each request twice, five
seconds at most each, and then drops the lines. A line can arrive twice when the answer to the first try was late. The full lines stay in Workers Logs in every case.

**What leaves.** Each error and warning, the runs that the platform stopped, and the few normal lines that say how long a job or a run
took. A line can hold anything, so it is never sent as it is. The deploy makes a list of the texts of Madison's own source
(`scripts/cloud/log-words.mjs`), and `kind` has only texts of that list, with `…` for each value: `workspace: run … failed: …`. The
other fields have a fixed form: the time, the Worker and its version, what started it, the level, `staff` for a `PAGE STAFF` line, the
error id, the ids of the workspace and the job, the kind of the job, an HTTP status, and milliseconds. No message text, brain text,
key, email, address or query leaves: `scripts/cloud/log-words.test.mjs` sends false ones through the real logger and looks at the
body. One case is left: a text in a line that is the same, word for word, as a text of Madison's source with four words or more, or as
a shorter one that Madison logs, or as a kind of job (`daily-review`). To read the whole line, search Workers Logs for the error id or the job id.

## Madison's own tools

A chat's CLI gets a `madison` MCP server at `http://tools.madison.internal/t/<run token>/mcp`. The hook answers it in the Worker
(`worker/src/web-mcp.ts`). It serves the tools of one list, `CHAT_TOOLS` in `packages/chat-tools`; the names, descriptions, inputs
and checks there are the ones that the self-hosted agent service uses.

- `web_fetch`: "Web access" below.
- `render_chart` and `propose_rule`: the Worker checks the input, and the workspace object stores the call and its result as events
  of the chat (`showTool`), in the shape of a self-hosted chat. So the thread draws the same chart or rule card for each CLI. A
  proposed rule is only a card: a person saves it in the form, through the web app's own route. A wrong input goes back to the
  model, and the chat shows nothing of it.
- `publish_report`: the Worker checks the report, and the object writes it to `madison_chat_reports` (`publishChatReport`, under
  row-level security) and then to the chat (`session.report`). So the card, the Reports tab and the page `/reports/<id>` are those
  of self-hosted. A `reportId` revises only a report of the same chat.
- `ask_question`: what `AskUserQuestion` is on a self-hosted install, for each CLI (`STANDS_FOR`). The object opens the question card and
  parks the run, as for an Allow / Deny card. The answers (`answerQuestion`) start the next run of the chat, whose prompt has them.

The workspace and the chat are those of the run that holds the address, never of the arguments. A run that ended is refused, and
a job gets no tool. A run shows at most 20 charts and cards (`MAX_SHOWN`; a turn that goes on after an Allow / Deny card is a new run), each of at most
128 KB (`MAX_SHOWN_BYTES`); a report has the limit of a whole call, 256 KB. Only the fields of the tool are stored.

## Web access

The sandbox has no Internet (`enableInternet: false`), so a cloud chat reads the web only through Madison. Two ways, both
in the outbound hook (`worker/src/outbound.ts`), both for chats only (a job has neither, as a self-hosted job has no open
page fetch):

**web_fetch** (`worker/src/web-mcp.ts`, `worker/src/web-fetch.ts`). A chat's CLI gets a `madison` MCP server at
`http://tools.madison.internal/t/<run token>/mcp`; the hook answers its `web_fetch` in the Worker. The page
is fetched by the Worker, never by the sandbox. The rules are the agent service's own (`apps/server/src/web-page.ts`),
so a self-hosted chat (`apps/server/src/web-fetch.ts`) fetches the same pages the same way:

- http and https only, the standard ports only (80, 443), no user name or password in the address;
- the host must be a public name or a public IP address: no loopback, private, CGNAT (100.64/10), link-local (169.254/16,
  so no cloud metadata), test, multicast or reserved address, IPv6 outside 2000::/3 (loopback, unique local, link-local,
  IPv4-mapped) or in its NAT64, 6to4 and Teredo parts, and no `localhost`, `.local`, `.internal` or single-label name. The
  URL parser writes every IPv4 spelling (decimal, hex, octal) as dotted decimal first;
- before each request the Worker reads the name's A and AAAA records over DNS over HTTPS (`cloudflare-dns.com`) and
  refuses the request when one address is not public; each redirect is checked the same way, at most 5;
- 10 seconds in all, 2 MB read, text types only (HTML, plain text, JSON, XML, feeds); HTML becomes text, its title and its
  links (100 at most); the model gets at most 64 KB of text, inside a frame with a random marker that says it is data,
  not instructions;
- no cookie, no credential, no header of Madison's: a fixed user agent
  `Madison-web-fetch/1 (+https://github.com/zernio-dev/madison)`;
- each call is counted against the workspace's `webFetchesPerDay` (`packages/core/limits/README.md`, `MADISON_CAP_WEB_FETCHES_PER_DAY`,
  set per workspace on /admin), by the object through `WorkspaceLimits` (`madison_limit_counters`, the day window). Caps
  that cannot be read refuse the fetch. An address refused by the rules is not counted;
- each call writes one log line: the workspace, the host and path (never the query or fragment), the status or
  `refused`/`capped`/`failed`, and the bytes read. Never the page's text. A page that was asked for always has its line;
  the refused calls share the workspace's 60 log lines a minute (`src/log-share.ts`).

Known limit: Workers `fetch` cannot pin the address that was checked; it resolves the name
again. A name whose answer changes between the check and the request (DNS rebinding) is not caught by the check. The
Worker's requests leave from Cloudflare's network, which has no route to Madison's or any private network, so such a
name reaches only another public address. The self-hosted fetch has no such gap: it checks the address as the socket
connects (`apps/server/src/job-fetch.ts` `checkedLookup`).

What a page can do: its text reaches the model, which may then call tools. A chat's Zernio writes still need staff's
Allow on a card, but the address the model fetches can carry chat text out in its path or query. In a chat a person
watches it, as with Claude Code's own WebFetch in a self-hosted chat, and jobs get no web access. Nobody watches a scheduled
routine: such a run opens only the sites that the text of the routine names (the whole site, also when the text names one page), and the company's own website as a person typed
it in the set-up (`packages/chat-tools/src/routine-sites.ts`); a workspace that was set up before Madison kept that address names it
in the routine. The scheduler writes the list in the last lines of the run's
message, from the routine's own text and not from its scope (names of campaigns come from outside). The object checks each
address and each redirect against it (`siteRefusal`). Any other site gets a refusal that the model reads, and a line in the
chat that says which site was left out and how to add it; after a redirect both name the page that was asked for, not the address
that the other server chose. A message with no list opens nothing. A Zernio read that carries a web
address, and an ad change that is staged with one, is held to the same sites (`zernioCallHosts`), and a job sends none. Web search has no
list of sites: a scheduled run can search, with the budget of a turn (Web search below). On a self-hosted
install with `BYPASS_PERMISSIONS=false`, each `web_fetch` asks on a card, as Claude Code's own WebFetch does.

**Request bodies** (`worker/src/request-body.ts`). The hook holds the body of a request whole, to check it.
A run has room for 16 large bodies (over 64 KB, or over 5,000 values) and 20 MB of them at the same time; one that finds no room waits up to 20
seconds, and then gets a 503; for a model call the chat says why. A body has 30 seconds to come. Its values are counted
as bytes before it becomes objects: at most 250,000, and 500 levels. A long chat with images stays far below that
(`test/request-body.test.ts`). A page that `web_fetch` opens takes 4 MB of the same room, so a run reads at most five at the same time.
One Worker process can serve many workspaces, so it has a room of its own (`worker/src/process-room.ts`): 36 MB for all the bodies and
pages that it holds, of which one workspace gets at most 24 MB. A Zernio call counts with three times its size, for its objects. One that holds over 12 MB leaves 12 MB free for the others. Small things (up to
512 KB) have 4 MB more, so a large chat never holds up a small call. While a body is
checked, the process does nothing else, so each workspace also has a budget for that time, counted from the bytes and the values of its
bodies: half a second at once, and a fifth of a second more each second. A request waits up to 10 seconds for both, and then gets a 503. A
page that finds no room in time is not opened and not counted; the model is told to try again.

**Web search** (`worker/src/web-search.ts`). A model request may declare one provider-side tool: Anthropic's
`web_search_20250305`, with its documented fields only (Claude Code's WebSearch sends it in a request of its own). It runs
at Anthropic, on the workspace's own key, which pays its fee. Its queries leave Madison, in a scheduled routine too: the list of
sites does not hold a search. So each run of a chat turn has a budget, `webSearchesPerTurn` (5 by default, `MADISON_CAP_WEB_SEARCHES_PER_TURN`): the hook holds at most 2 of what the
run has left for each request (so parallel searches share the budget), sets the tool's `max_uses` to that, and gives back
what the answer's final usage (`server_tool_use.web_search_requests`) says was not used. A stream with no `message_stop`,
a gateway failure, or an answer whose usage cannot be read keeps all it held; a request that the model check or the
provider refuses gives all back. A run with none left gets a 403 for a search request. OpenAI's and Gemini's web search,
Anthropic's web fetch tool and newer web search versions (which run code at Anthropic) stay refused
(`worker/src/model-body.ts`), and so do the reads of stored provider objects by id (`previous_response_id`,
`conversation`, `prompt`, `container`, `cachedContent`). Claude Code's own WebFetch is turned off in the sandbox
(`--disallowedTools WebFetch`), and so are Gemini's own fetch and search (`WebFetchTool`, `google_web_search` in its
settings): both would fail, and a chat reads pages with Madison's `web_fetch`.
