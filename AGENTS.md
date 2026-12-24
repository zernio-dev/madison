# Madison, for agents

Madison watches ad accounts through Zernio. This file has what an agent needs to run it, test it and send a change. The README says what Madison is.

## Layout

| folder                      | what it is                                                                                                                                   |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web/`                 | the web app (Next.js): monitoring, rules, chat                                                                                               |
| `apps/server/`              | the agent service. It runs Claude Code                                                                                                       |
| `apps/scheduler/`           | the timer that starts the sweeps and the chat routines                                                                                       |
| `apps/cli/`                 | the launcher `npx @zernio/madison`: it gets the release and runs `scripts/setup`                                                             |
| `apps/landing/`             | the public landing page, a static Next.js export                                                                                             |
| `packages/core/`            | the logic and the database tables that the web app and the scheduler share                                                                   |
| `packages/config/`          | every setting of Madison, in `.env.schema` (varlock), and the check that each app runs at start                                              |
| `packages/errors/`          | what a person reads when something fails: the error id, the plain texts, the log line, the leak list                                         |
| `packages/jobs/`            | what each agent job kind asks: the task blocks and the prompt frame, for the agent service and cloud                                         |
| `packages/chat-tools/`      | Madison's own tools of a chat: name, description, input and check, for the agent service and cloud                                           |
| `infra/`                    | `worker` and `sandbox`: the parts that only the hosted Madison has. `docker`: what the images start with                                     |
| `defaults/`                 | the agent's instructions, skills and knowledge that are the same for every company                                                           |
| `examples/company/`         | a made-up company's settings, to copy                                                                                                        |
| `examples/build-on-zernio/` | a first script on Zernio's API                                                                                                               |
| `scripts/`                  | `setup` (writes the config and starts everything), `backup`, `restore`, `new-owner`. In subfolders: `cloud`, `release`, `checks` (the scans) |
| `e2e/`                      | the browser suite. It starts the whole stack in Docker                                                                                       |
| `docs/`                     | `docs/README.md` lists them: `user` (the guides), `internals`, `operations` and `releases`                                                   |

Node 24 and pnpm. One pnpm workspace (`pnpm-workspace.yaml`: `apps/*`, `packages/*`, `infra/*`, `e2e`), one lock file (the root `pnpm-lock.yaml`). A version that two workspaces share is in the `catalog:` of `pnpm-workspace.yaml`. pnpm is the version of `packageManager` in `package.json`: `corepack enable` (it comes with Node 24) or `npm install --global pnpm@<that version>`. The workspace names are `@madison/server` (apps/server, the service `madison-agentd`), `@madison/web`, `@madison/scheduler`, `@madison/core`, `@madison/config`, `@madison/errors`, `@madison/jobs`, `@madison/chat-tools`, `@madison/landing`, `@madison/cloud-worker`, `@madison/e2e` and `@zernio/madison` (apps/cli).

## Settings and limits

Every setting is in `packages/config/.env.schema`. Add a new one there first, with its comment and its tags; a test fails when the code reads one that is not there.

- `company/madison.yaml` has the ad accounts, the thresholds and the schedules. Its comments explain each value. Restart Madison after a change. A wrong value stops the scheduler, and the error names it.
- The agent knows nothing about a company until its folder has files (`examples/company/` has the templates, `company/README.md` the order). Madison reports numbers and does not measure the return; the company's own goals and targets are in its knowledge folder.
- Three hourly checks need hourly numbers, and Zernio keeps those for a few ad accounts only: ads that stopped showing, a sudden jump of the click price, and money spent too fast or too slow. Google Ads gets more checks than Meta Ads. `docs/user/self-hosting.md#madisons-rules` says what runs when.
- Madison commits what it learns to the `main` branch of `company/`, a git repository with no remote. `scripts/backup` keeps a copy of it. Do not add a private remote with Docker: the container has no access to it, so the push fails (`docs/user/self-hosting.md#the-company-folder`).

## Install it (an agent, no browser)

Needs Docker 28+ with Compose 2.26+, git, bash, Node 20+. A Mac, or Linux with a normal user (not root) of the id 1000: with another id, use a clone, run `ANTHROPIC_API_KEY="$(cat anthropic.txt)" MADISON_COMPANY_NAME="Acme Co" scripts/setup --yes`, and log in with the key as under "Connect Google Ads or Meta Ads". The user must be allowed to run Docker. On Windows, use WSL.

```sh
(umask 077; echo "$ZERNIO_API_KEY" > key.txt; echo "$ANTHROPIC_KEY" > anthropic.txt)
npx @zernio/madison install --yes --company "Acme Co" --zernio-key-file key.txt --claude-api-key-file anthropic.txt
npx @zernio/madison status
```

- A secret comes only from a file or the env (`ZERNIO_API_KEY`, `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `MADISON_COMPANY_NAME`). In the command line it is refused (exit 2).
- The keys come from the person: the Zernio API key, and the model key (or they log in themselves: never log in for them). Have them write each key in a file of its own, in bash or zsh, in the folder where you run the commands here, for example `(umask 077; printf 'Paste the key, then press Enter: '; read -rs k && printf '%s\n' "$k" > key.txt; echo)`, and the same for `anthropic.txt` (or `gemini.txt`); then leave out the first line of the block above, which writes the same files from the env. Nothing shows, and the key stays out of the shell history and out of your chat. Never ask them to paste a key to you. When `status` is healthy, delete the model key files: setup keeps those keys in `.env` (mode 600), so run `install --yes` again without `--claude-api-key-file`, `--claude-token-file`, `--openai-api-key-file` or the `GEMINI_API_KEY=` prefix. Keep `key.txt` until the last step that logs in (connect an ad account, `--starter-rules`, `install --yes` again), then delete it: Madison keeps the Zernio key only encrypted in its database, and each login needs it again.
- `install --yes` starts Madison, makes you the owner with the key, and prints `Madison is at <url>`. A wrong key, a missing tool or a failed set-up prints one line and exits non-zero (1, or the exit code of `scripts/setup`). Run it again: it goes on where it stopped.
- The brain, optional: `--brain-zip brain.zip` imports a zip of a brain (Export of the Brain page) with Merge, through the import's checks; `--brain-website acme.com --brand "Acme Co"` starts the company-brain skill on that website in a chat (the brand defaults to `--company`). With the cookie of the login below, `POST $URL/api/setup/brain` with `{"brand","website"}` does the same and answers `{"sessionId"}`; the run reads outside web pages, so a person reads its staged files in that chat and publishes them there; never approve them unread. Without the login of the runtime that runs it (Claude's, Codex's login or a Gemini key) it is refused (409), and the set-up still ends; the CLI waits up to a minute for that login, then says which one is missing. Codex and Gemini read the site with Madison's `web_fetch` tool. A brain that is not the example any more is left as it is; when the CLI cannot read the brain's state, it changes nothing and exits 1.
- The starter rules, optional: `--starter-rules accept-all` saves each suggested alert rule in Zernio, turned on (the Accept of the set-up page, one by one); `--starter-rules skip` saves none. The suggestions need a chosen ad account, so on a first install it prints that there is none yet: run the install again after the person chose one.
- `status` exits 0 only when postgres, scheduler, web and agent are healthy and the web app answers. `stop`, `start`, `update` (backs up first), `uninstall` (keeps the data).
- The Claude login: an Anthropic API key (`--claude-api-key-file`, recommended), or for personal use by the one person who runs Madison, a token of `claude setup-token` (`--claude-token-file`). With both, the API key wins. Without either, Madison runs. A person can then log in with their own Claude subscription in a terminal (`npx @zernio/madison claude-login`: it needs a person, so do not run it for them). Or an Anthropic API key can be typed later on the first page or in Settings, and a token goes in `.env`.
- The model provider, optional: `--provider claude|codex|gemini` (or `MADISON_PROVIDER`; `codex` is OpenAI), with `--openai-api-key-file` (or `OPENAI_API_KEY`, which counts only for `codex`; a Gemini key goes in `GEMINI_API_KEY`, for example `GEMINI_API_KEY="$(cat gemini.txt)"` before the command, or in the page or in `.env`), with `--yes` or `--terminal`. On `codex` everything runs on Codex, and on `gemini` everything runs on Gemini (on both, as on Claude, a job only reads: no file write and no web fetch), and no Claude login is needed: Codex needs `OPENAI_API_KEY` or its own login; Gemini needs `GEMINI_API_KEY` or a key typed in the page. A subscription login (Claude or ChatGPT) is for one person; a team or a company uses an API key. Never log Codex in to ChatGPT for a person: they press **Log in with ChatGPT** in the page, which runs Codex's device login on the server and shows OpenAI's link and a one-time code, or they run the command under "Other ways" (`codex login --device-auth` with Madison's `CODEX_HOME`, as the service's user) themselves (`docs/user/model-providers.md`).
- `apps/cli` is the program. `scripts/setup --browser` does the work. With no `--yes`, a person gets the browser flow (`scripts/setup --web --open`); `--terminal` asks in the terminal. `docs/user/self-hosting.md` ("Install with one command") has the rest.

**With no Node** (curl and tar only), the same install is a file of the GitHub release:

```sh
curl -fsSL https://github.com/zernio-dev/madison/releases/latest/download/install.sh | sh -s -- --yes --company "Acme Co" --zernio-key-file key.txt --claude-api-key-file anthropic.txt
```

- `install.sh` is pinned to its release. It checks the archive against `SHA256SUMS`, takes out only the install files, and runs `scripts/setup --browser --yes` of the release. It has no `status`, `update` or `uninstall` of its own: use `docker compose` in the folder, and `npx @zernio/madison@latest update --dir <folder>` to change the release (needs Node).
- The same rules for secrets: only a file or the env, and a secret in the command line is refused (exit 2). It prints `Madison is at <url>` when Madison started (with a key, after it logged in), and exits non-zero with one line on a problem. Run it again: it goes on where it stopped.
- `scripts/install.sh` is the script, `scripts/release/release-assets` makes the release files, `scripts/install.test.mjs` tests both.

## Connect Google Ads or Meta Ads (an agent, for a person)

Madison cannot connect an ad platform alone: a person logs in to the ad platform on Zernio's page. An agent can make the link and give it to them. Log in with the key (it gives a cookie), then ask for the link. `Origin` must be the address of Madison, which is on this computer (`127.0.0.1` or `localhost`).

```sh
URL=http://127.0.0.1:3000   # the address that "Madison is at" printed
umask 077   # the cookie file is a session
printf '{"key":"%s"}' "$(cat key.txt)" | curl --noproxy '*' -s -c jar.txt -X POST "$URL/api/auth/sign-in/local" -H 'content-type: application/json' -H "origin: $URL" -d @- > /dev/null
curl --noproxy '*' -s -b jar.txt -X POST "$URL/api/setup/connect" -H 'content-type: application/json' -H "origin: $URL" -d '{"platform":"google"}'   # or "meta"
```

- The answer is `{"url":"<Zernio's login link>","state":"…"}`. Give `url` to the person, who opens it in a browser on this computer. Zernio then sends them to Madison's Ad accounts page (`"from":"setup"` sends them to the set-up page, `/setup`), where the choice of the ad account opens by itself (or they press **Choose ad account**). Delete `jar.txt` afterwards.
- `GET "$URL/api/setup/connect?state=<state>"` (with the cookie) says `connected`, `failed` or `pending`.
- Only the logged-in owner can ask. Zernio refuses when the workspace has no ads add-on, and Madison relays its message. Never open the link for the person, and never connect against an account that is not theirs. `docs/user/self-hosting.md#how-the-connect-button-works` has the API calls.

**Starter rules** (with the same cookie): `GET "$URL/api/rules/suggestions"` lists the suggested alert rules per ad account, each with `why` (the numbers behind its limits); `POST "$URL/api/rules/suggestions"` with `{"customerId":"…","key":"…","decision":"accept"|"deny","requestId":"<uuid>"}` saves it turned on, or stops suggesting it (`docs/internals/agent-api.md`). Only on the person's word.

**A rule in plain words** (same cookie): `POST "$URL/api/rules/draft"` with `{"customerId":"…","text":"tell me when a campaign spends twice its usual in a day"}` answers one rule as `{draft, why}`, or `{problem}` in one line. It saves nothing: show the draft to the person, and on their yes send it to `POST "$URL/api/rules"` with `{"requestId":"<uuid>","active":true,"draft":…}` (a draft with a `change` needs `"active":false`: it is saved paused, and asks before each change).

## The set-up steps (an agent)

The first-run page is one step at a time, in this order. `GET $URL/api/setup` (with the cookie above) answers `story.current`, the step to do now, and `story.steps`, each with its `outcome` (`done`, `skipped`, `no_ad_account` or null) and `ready` (Continue may be pressed).

**Until the step `done` is done the app is closed.** Every page leads to `/setup`, and a call that changes something answers 409 (`Finish the set-up of Madison first.`), but for the calls of these steps, and those that remove a member, cancel an invite or stop all automatic rules on the ad accounts that Madison has. So an agent finishes the set-up before it starts a chat. An install that was in use before this rule (a saved key, and a check or a chat) is open.

1. `connect`: Zernio (a key, or the login of the person) and one ad account (above). Madison needs it. A person whose Zernio has no ad account goes on with the outcome `no_ad_account`: the chat and the brain work without one.
2. `brain`, optional: import a zip, or build from a website (`--brain-zip`, `--brain-website`). It is a step only when Madison has a model.
3. `rules`, optional: accept or deny the starter rules (`--starter-rules accept-all|skip`).
4. `done`: `POST $URL/api/setup/done` ends the set-up and opens the app. It answers 409 while Zernio does not work, or while there is an ad account to choose and none is chosen. The first call starts the first hourly check, when an ad account is chosen. `nextRuns` of `GET /api/setup` has the times of the reports.

**The model is not a step.** Give its login with the install (`--claude-api-key-file` or `--claude-token-file`, or with `--provider codex|gemini`, Codex's or Gemini's, above). Without one the app opens, and a chat, a review and a routine wait for it: they answer 409 with `details.reason` = `model_needed`, and nothing is stored.

`POST $URL/api/setup/story` with `{"step":"<id>","outcome":"done"|"skipped"|"no_ad_account"}` and the `Origin` of the login stores a step, as Continue and Skip do. Only `brain` and `rules` take `skipped`. `done` on `connect` needs its live state to work, and `no_ad_account` is for `connect` only, with Zernio connected and no ad account there (else a 409). A step that was done and stops working (a key that Zernio refuses) is the current step again.

## Export and import the brain (an agent)

The Brain page has **Export** and **Import**. On a self-hosted Madison, an agent can call the same two routes, with the cookie and the `Origin` of the login above.

```sh
curl --noproxy '*' -s -b jar.txt -OJ "$URL/api/brain/export"   # <workspace-id>-brain.zip
curl --noproxy '*' -s -b jar.txt -X POST "$URL/api/brain/import?mode=preview" -H "origin: $URL" -H 'content-type: application/zip' --data-binary @brain.zip
curl --noproxy '*' -s -b jar.txt -X POST "$URL/api/brain/import?mode=merge&token=<token>" -H "origin: $URL" -H 'content-type: application/zip' --data-binary @brain.zip
```

- The export has the files of the company folder: no `.git`, no hidden file (so no `.env`), no file that git ignores, no `*.env`, no link.
- `mode=preview` changes nothing. It answers `{"preview":{"added","changed","unchanged","removed","skipped","workspace","mergeConflict","token",…}}`. Then send the same zip with `mode=merge` (add and update, keep the rest) or `mode=replace` (the folder becomes the zip; `madison.yaml`, hidden and git-ignored files stay) and the preview's `token`. A 409 means that the zip or the brain changed since the preview.
- The import is one commit on `main` of the company folder, pushed when the folder has a remote. `mode=undo&commit=<the result's commit>`, with no body, takes it back with one more commit while it is still the last commit (else a 409). `workspace.id` in `madison.yaml` never changes, nor the workspace id line of `CLAUDE.md`; the name can. A changed `madison.yaml` is used after a restart.
- Refused, whole: a path with `..`, an absolute path or a drive letter, a link or a device, an encrypted or damaged zip, a zip over 50 MB, over 200 MB unpacked or over 5000 files, settings that Madison would not start with, and a company folder with changes that are not committed.

## Build a company brain (an agent)

The skill `defaults/skills/company-brain/SKILL.md` writes a company folder in the layout of `examples/company/`. It asks a few questions, reads the website (and in Madison the ad accounts), and the person confirms each file. An unknown fact becomes a bullet under `## Open questions for staff`; `workspace.id` never changes.

- In Madison: the chat runs it on "build my brain" or `/company-brain`, and the Brain page has a **Build my brain** button while the company files are still the example. The set-up page has the same as its optional Brain step (an import of a zip or a folder, or a brand and its website). The edits are staged; one publish is one commit.
- Without Madison: copy the skill folder to `.claude/skills/company-brain/` in Claude Code, and run `/company-brain` in an empty folder. Then check the folder from a clone of this code, after `pnpm install`:

```sh
node scripts/check-brain.mjs <folder>   # exit 0: it passes; 1: each problem on its own line
```

It checks `madison.yaml` against the schema of the start, the files and headings of the layout, the imports of `CLAUDE.md`, the frontmatter, the indexes and the links of the Brain map. Then zip the folder without `madison.yaml`, `knowledge/business/facts.md` and `knowledge/business/keyword-research.md` (Madison keeps its own settings and logs), and import it (above) with Merge, not Replace (Replace removes what the zip leaves out). Then delete the template product, `knowledge/products/example-product.md`, from the chat.

## Run it

With Docker, one command writes the config and starts all parts: `scripts/setup`. It asks for your Claude login and your company's name, and ends with the address. It edits no file by hand. `docs/user/self-hosting.md` has the steps, and what it asks for.

Without Docker (Node 24, Docker for the database only, git and Claude Code):

```sh
pnpm install
scripts/setup --company        # asks for the company's name; writes company/madison.yaml (git ignores company/)
```

Give Claude Code a login: `ANTHROPIC_API_KEY` (recommended), `claude auth login` (a subscription, for your own use), or `claude setup-token` on a computer with a browser and then `CLAUDE_CODE_OAUTH_TOKEN` on this one (a machine with no browser). `docs/user/claude-login.md` has more. Madison does not store these.

Then two settings files in `~/.config/madison-agentd/` (`mkdir -p` it; mode 600), each secret from `openssl rand -hex 32`:

- `web.env` (web app and scheduler): `DATABASE_URL=postgres://madison:madison@127.0.0.1:5432/madison`, `MADISON_AUTH=local`, `BETTER_AUTH_SECRET`, `MADISON_SECRET_KEY` (it encrypts the Zernio login or key that the page stores), `CRON_SECRET` and `MADISON_SCHEDULER_URL=http://127.0.0.1:8788` (for the buttons that run the checks now), `MADISON_AGENT_URL=http://127.0.0.1:8787`, `MADISON_AGENT_TOKEN`, `MADISON_AGENT_CALLBACK_TOKEN`. Optional: `ZERNIO_API_KEY`. With it, only that key logs in, and the page has no **Log in with Zernio**.
- `env` (agent service): the same `MADISON_AGENT_TOKEN` and `MADISON_AGENT_CALLBACK_TOKEN`, `APP_CALLBACK_URL=http://127.0.0.1:3000`, `MADISON_AUTH=local`, `ZERNIO_API_KEY`, `CODE_REPO_URL=` (empty), and, if you use one, `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` (a login by `claude auth login` needs neither); `CLAUDE_EXECUTABLE` only if `claude` is not at `~/.local/bin/claude`. `.env.example` lists the settings of the Docker setup.

The agent service gets no key of the web app: keep the two files apart. Its `ZERNIO_API_KEY` is needed also when you log in with Zernio. The agent's shell runs as your user here: read `docs/user/agent-user.md` before you start it. Commit what you wrote in `company/` (`git -C company add -A && git -C company commit -m "My company"`), because the chats read the last commit.

The scheduler, the agent service and the web app each stay in the foreground: use one shell for each.

```sh
MADISON_POSTGRES_PASSWORD=madison docker compose up -d --wait postgres
set -a; . ~/.config/madison-agentd/web.env; set +a; pnpm start        # scheduler; makes the tables, so first
pnpm --filter @madison/server start                                 # agent service, in a shell without web.env
set -a; . ~/.config/madison-agentd/web.env; set +a
pnpm --filter @madison/web build && pnpm --filter @madison/web start
```

Open `http://127.0.0.1:3000`, press **Log in with Zernio** or paste a Zernio API key (with `ZERNIO_API_KEY` in `web.env`, paste that key). Local login is for one person on one computer: no proxy, no public tunnel. On a server, use `ssh -L 3000:127.0.0.1:3000 <user>@<server>`.

## Test

```sh
pnpm lint                                   # oxlint, a warning fails (.oxlintrc.json)
pnpm fmt                                    # oxfmt writes the format (.oxfmtrc.json); `pnpm fmt:check` is what CI runs
pnpm knip                                   # unused files, exports and dependencies (knip.json)
pnpm --filter @madison/core test
pnpm --filter @madison/scheduler test
pnpm --filter @madison/web test
pnpm --filter @madison/server test
pnpm --filter @zernio/madison test
node --test 'scripts/**/*.test.mjs'
```

Type check what you changed: `pnpm --filter @madison/core typecheck` (or `scheduler`, `web`), `pnpm --filter @madison/server typecheck`. `e2e/` needs Docker and runs in CI after a merge. `scripts/checks/secret-scan .` looks for keys. Never commit a key, a token or a real company's data.

## Rules

- The company's own data is not in this repository. A company has its own folder (`company/`), its own repository, and its own settings. Keep example data made up.
- The agent never changes an ad by itself: a change is staged, and a person approves it in the web app. Keep that.
- The setup stays one command and one Zernio key. Change `scripts/setup` and its tests (`scripts/setup.test.mjs`, which also runs on bash 3.2) together.
- Branding stays as it is: no new logo, mark or colour.
- README stays short. Configuration text goes into scripts, `.env.example`, `defaults/` or this file, not into the README.

## Where changes come from

This repository is an export of a private development repository. Each release is one commit here, `Export <sha>`, with no history and no private message. Between two releases only the website (`apps/landing/`) can change here, as an `Export <sha> (website only)` that needs no release. Nothing else is committed here. So:

- Do not push to `main`. A pull request that fixes a bug is welcome, and names its issue: the rules are in [`CONTRIBUTING.md`](CONTRIBUTING.md#what-we-take). A maintainer ports its diff to the development repository with the trailer `Public-PR: zernio-dev/madison#<number> <full 40-character head sha>` and a `Co-authored-by` line of the contributor. The next export names the pull request, and the maintainer closes it with a link to that export.
- Keep one idea in a pull request, and run the tests above first.
