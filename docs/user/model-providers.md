# Model providers

Madison's agent runs on Claude, OpenAI or Gemini. You always bring your own key or sign-in. Madison never ships a key. In the cloud, Madison asks for the provider and its API key when you first need a model: at your first chat message, for example. The rest of this page is about a self-hosted Madison, where Claude is the default.

**What runs now:** the runtime comes from the choice in the page, or from `MADISON_PROVIDER` in `.env`, which wins. The page can start OpenAI or Gemini only with the MCP proxy on (`AGENT_MCP_PROXY=on` and `AGENT_USER`: the container sets both; elsewhere, set them in `.env`; `docs/user/agent-user.md`). Without it, the page shows them turned off and says why. On OpenAI (`codex`), everything runs through Codex; on Gemini (`gemini`), everything runs through the Gemini CLI: chats, chat titles, the start check, the jobs (reports and checks) and the rule drafts. So such an install needs no Claude login and no Claude Code for new work (a chat that started on Claude before the switch stays on Claude, and still needs its login). Codex needs an OpenAI API key (`OPENAI_API_KEY` in `.env`, or one typed in the page) or a login of `codex login` (ChatGPT, or a key). Gemini needs a Gemini API key (`GEMINI_API_KEY` in `.env`, or one typed in the page): it has no subscription login here. The first-run page asks for the one that runs. A job reads files and uses the MCP tools that read. On every runtime a job writes no file and fetches no page. Codex's and Gemini's chats read any public page (a scheduled routine: only its own sites) with Madison's `web_fetch` tool (run by the agent service, never by the agent: public addresses on the standard ports, 2 MB, 10 seconds, 200 pages a day), so the first-run page builds the brain from a website there too; they have no web search. Madison's own file tools of their chats (skills, brain files) run as the shell user when `AGENT_SHELL_USER` is set; a write of `CLAUDE.md` at the top of the workspace runs as the agent user. With `BYPASS_PERMISSIONS=false` (with Docker, in `.env.claude`), their chats ask on a card before each tool call, as on Claude. The calls that need no card are the same as on Claude: Madison's own tools (`render_chart`, `publish_report`, `propose_rule`, `sync_codebase`, `list_routines`, `read_records`; `web_fetch` asks, as Claude Code's own WebFetch does), its file reads (`load_skill`, `read_file`, which stand in for Claude Code's `Read`), and the `mcp__` rules of the project's allow list. Codex's model is `CODEX_MODEL`, else the model chosen in the page, else Codex's own default; with `MADISON_PROVIDER` in `.env`, the model of the page does not count. A provider chosen in the page is checked first, which can take some minutes; until it passes, the provider that ran before keeps running. If the check fails, that one stays, Madison tries again by itself, and the page says so. One that `MADISON_PROVIDER` chooses stops the service at the start, with the reason in its log. After a change to `.env`, run `docker compose up -d`.

## The rule

**A subscription login (Claude or ChatGPT) is for the one person who runs Madison. A team or a company uses an API key.**

- Madison has no login page of its own, and never reads or stores a subscription token. You log in on the provider's own page, through the provider's own tool, which Madison starts for you ([Claude](claude-login.md#in-the-page), [ChatGPT](#openai)).
- Never share a subscription login with other people, and never pool one for a team.
- Each provider's terms apply to your key or login. Read them before you use it for work.

| Provider                                   | One person, own server                                                             | A company team |
| ------------------------------------------ | ---------------------------------------------------------------------------------- | -------------- |
| Claude: Anthropic API key                  | Allowed (recommended)                                                              | Allowed        |
| Claude: subscription (`claude auth login`) | One person only; Anthropic does not confirm this use (`docs/user/claude-login.md`) | Not allowed    |
| OpenAI: API key                            | Allowed (recommended)                                                              | Allowed        |
| OpenAI: ChatGPT login through Codex        | One person only                                                                    | Not allowed    |
| Gemini: API key of a paid plan             | Allowed                                                                            | Allowed        |
| Gemini: Google account sign-in             | Not offered: Google ended it for the Gemini CLI                                    | Not offered    |
| OpenRouter: sign-in or API key             | Allowed, behind a switch ([OpenRouter](#openrouter))                               | Allowed        |

Sources: OpenAI's [terms of use](https://openai.com/policies/row-terms-of-use/) ("You may not share your account credentials or make your account available to anyone else") and [Codex authentication](https://learn.chatgpt.com/docs/auth) ("Use API key authentication for programmatic Codex CLI workflows"); Google's [Gemini API terms](https://aistudio.google.com/docs/terms) (on the free tier Google can use what you send, and "human reviewers may read" it; use only paid services for users in the EEA, Switzerland or the UK); Anthropic's [legal and compliance](https://code.claude.com/docs/en/legal-and-compliance).

## Choose the provider

In the web app: **Choose a model** on Monitoring, or **Settings > Connections**. In Settings, press **Change** in the row of the model to choose the provider and the model. The key or the login of the provider has its own row under it, which says its state.

- **Provider:** Claude (the default), OpenAI (it runs through Codex, so its setting is `codex`) or Gemini.
- **Model:** optional. Empty means the provider's own default. The field suggests a few models, and takes any model id of letters, digits and `. _ : / -`.
- **Key:** the provider's API key. Madison checks it with the provider (the list of models, which costs nothing), stores it encrypted with `MADISON_SECRET_KEY`, and shows that it is saved. Settings can change or remove it.

A Claude model chosen in the page goes to new chats and jobs on Claude. A model of another provider never goes to Claude. On Codex, `CODEX_MODEL` is the model of everything (chats, jobs, rule drafts, and titles at low effort), else the model chosen in the page (only without `MADISON_PROVIDER`), else Codex's own default.

### Change the model of one chat

The button with the model's name, in the message box, changes the model of one chat: choose another one in its menu. It counts from the next message on, also in the middle of a chat. Your next new chat starts with the last model that you chose. Reports, checks and rules stay on the model of Settings. The title of a chat comes from the provider of that chat.

- The menu has the models of each provider that is connected. **Connect another provider** adds a key or a login there, and does not change the model of Settings.
- A chat keeps its provider: a model of another provider, under **In a new chat**, starts a new one.
- A model that `.env` sets is the only one in the menu for its provider. With `MADISON_PROVIDER`, the menu has that provider only.
- In the cloud, the owner can turn off **Members can choose the model**, in the Members section of Settings. The chats of the members then use the model of Settings. A chat that started on another provider stays on that provider, on its default model.

### Settings in `.env` win

A setting in `.env` always wins over the page. The page then says which setting is used, and offers no change for it.

| Setting                      | What it sets                                          |
| ---------------------------- | ----------------------------------------------------- |
| `MADISON_PROVIDER`           | `claude`, `codex` (OpenAI) or `gemini`                |
| `DEFAULT_MODEL`, `JOB_MODEL` | the Claude model of chats and of jobs (Claude's only) |
| `CODEX_MODEL`                | the Codex model of chats, jobs, drafts and titles     |
| `GEMINI_MODEL`               | the Gemini model of chats, jobs, drafts and titles    |
| `GOOGLE_GEMINI_BASE_URL`     | a Gemini API endpoint, such as a gateway (optional)   |
| `OPENAI_API_KEY`             | the OpenAI API key                                    |
| `OPENAI_BASE_URL`            | the custom endpoint of Codex                          |
| `GEMINI_API_KEY`             | the Gemini API key                                    |
| `MADISON_OPENROUTER`         | `true` offers OpenRouter ([OpenRouter](#openrouter))  |
| `OPENROUTER_API_KEY`         | the OpenRouter API key                                |
| `OPENROUTER_MODEL`           | the OpenRouter model of chats, jobs, drafts, titles   |

With Docker, put `DEFAULT_MODEL` and `JOB_MODEL` in the file `.env.claude` beside `.env` (`chmod 600 .env.claude`). Compose gives that whole file to the agent, and from `.env` it passes on only the other settings of this table.

Each model setting is for its own provider. `DEFAULT_MODEL` never takes an OpenAI model: put that in `CODEX_MODEL`.

Only the agent's container gets these keys (`compose.yaml`), and the agent service never gives them to Claude Code. The agent's shell check refuses a command that reads them. In the container the agent's commands run as another user and cannot read them. Without `AGENT_USER` they run as the service's user, which can read its env file (`docs/user/agent-user.md`). Use a key that you can revoke.

## OpenAI

The page has the field for an API key, and under it a second way, **Use your ChatGPT subscription**. Once the ChatGPT login works and no key is set, a button takes the place of that field: **Use an OpenAI API key**. To open a way saves nothing: a key or a custom endpoint, in the page or in `.env`, wins over the ChatGPT login while one is set, and the page says so.

- **API key (recommended, also for a team):** make one in the [OpenAI dashboard](https://platform.openai.com/api-keys), and set `OPENAI_API_KEY` in `.env`. Or type the key in the page: Codex uses it when `.env` has no `OPENAI_API_KEY`. The model is `CODEX_MODEL` in `.env`, else the one chosen in the page (only without `MADISON_PROVIDER`).
- **ChatGPT login (personal use):** Madison runs OpenAI through Codex, and Codex has its own login. Press **Use your ChatGPT subscription** in the page, and then **Log in with ChatGPT**. The agent service then runs Codex's device login itself (`codex login --device-auth`), as the user that runs Codex, with Madison's own folder `CODEX_HOME=<data folder>/codex` (mode 0700). The page shows OpenAI's link and a one-time code. Open the link, log in to ChatGPT, and type the code there. The code works for 15 minutes. The page checks by itself, and says **Logged in with ChatGPT** when `codex login status` says so. Codex writes the login into its folder. The agent service reads only the link and the code from what Codex prints, and logs neither. It never reads Codex's login file, and the login never reaches the page, the agent user or the shell user (`AGENT_SHELL_USER`), which run Claude Code, the agent's file tools and its commands. One login runs at a time; **Cancel** stops it.

  **Other ways:** the page also shows the command for your install, for a terminal. With Docker it is:

  ```sh
  docker compose exec agent env CODEX_HOME=/data/service/.local/share/madison-agentd/codex codex login --device-auth
  ```

  Without Docker: `CODEX_HOME=<data folder>/codex codex login --device-auth`, as the user that runs the agent service (`CODEX_BIN` in place of `codex` when that is set). Never run it as the agent user. Then press **Check again** in the page. Madison asks `codex login status` and keeps only the kind of login (ChatGPT, API key, or none). Codex is in Madison's agent image. On a computer, install it yourself: until then the page says "Codex not installed yet".

- **Custom endpoint (optional):** an OpenAI-compatible endpoint, such as a gateway, with your own key. Type the address and its key in the page, or set `OPENAI_BASE_URL` in `.env`, which wins over the page's address. Use one of two pairs. `OPENAI_BASE_URL` with `OPENAI_API_KEY`, both in `.env`: the page then offers no endpoint key. Or the address and its key, both typed in the page. `OPENAI_API_KEY` in `.env` without `OPENAI_BASE_URL` turns the page's address off: Codex then sends that key to OpenAI itself. With an address chosen and no key for it, each turn fails and says to type its key: Codex never falls back to the ChatGPT login. The address must be `https` on a public domain name: no IP address, no `localhost`, and no name that points to a private network. Madison checks the key at `<address>/models`. The key is sealed together with the address it was checked at, and counts only for that address. A new address removes the key saved for the old one, so a key never goes to another host. The gateway's own terms apply too.

## Gemini

Use an API key of a paid plan: make one in [Google AI Studio](https://aistudio.google.com/apikey). Paste it in the page, or set `GEMINI_API_KEY` in `.env`, which wins. On the free tier Google can use what you send to improve its products.

On Gemini (the page's choice, or `MADISON_PROVIDER=gemini`), new chats run on the Gemini CLI, which is in Madison's agent image (one version, which Madison checks at the start). The CLI runs as the service's user and keeps its settings and chats in Madison's own folder, `<data folder>/gemini`. It gets the key in its environment only; the first key typed in the page reaches the running CLI before the next chat starts. When the key is removed or replaced, the CLI ends, so the old key is not used again. An answer that runs at that moment stops, and the chat says so. Each chat goes on with its next message. Its model is `GEMINI_MODEL`, else the model chosen in the page (only without `MADISON_PROVIDER`), else `gemini-3.8-flash`. The CLI has no shell and no file tools of its own: it reaches Madison's tools and the MCP servers only through the MCP proxy (`AGENT_MCP_PROXY=on`), which checks every call, and a write that needs staff's Allow waits there for the card in the chat. A Gemini chat has no plan mode, and an edited message can go back only to the start of the chat. A chat title, a rule draft or a job is one turn in a session of its own, whose file Madison removes when the session ends: titles and drafts have no tools; a job has the job's read-only tools, and no web fetch. Gemini has no structured answer in this mode: Madison asks for JSON and checks it as for Claude.

## OpenRouter

[OpenRouter](https://openrouter.ai) gives the models of many companies with one key: GLM, Kimi, Qwen, MiniMax, Mistral and others. It is new in Madison, only for a self-hosted Madison, and off until you turn it on. For Claude, OpenAI and Gemini, choose that provider itself.

1. Put `MADISON_OPENROUTER=true` in `.env`, and run `docker compose up -d`. It needs the MCP proxy, as OpenAI does (the container has it on).
2. In **Settings > Connections**, press **Change** in the row of the model, and choose **OpenRouter**.
3. Press **Sign in with OpenRouter**. OpenRouter asks you to approve, and makes a key for Madison. Madison proposes a limit of $25 for that key, and you can change it there. Or press **Use an OpenRouter API key**, and paste one.
4. Choose a model. Madison tests it first. The provider that ran before keeps running until the test ends.

**The test.** Not every model can use tools well. So Madison gives each model a short test with made-up campaigns: it reads one, stages a change, does not follow an order that it finds in the data, and gives an answer in a fixed form. The test calls no ad platform. It uses some short answers of that model, on your credit. It runs again for a new version of Madison's test or of Codex.

- **Ready:** the model does all that Madison does. A change of an ad still waits for your Allow.
- **The model did not pass:** it can read and answer, but Madison refuses each call that is not on a list of reads. Choose another model, or press **Use it to read only**.
- **The test stopped:** no credit, the limit of the key, or a host that is busy. The page says which one, with a button to the place that ends it.

**Any other model:** choose **Other model…**, and enter its id, such as `deepseek/deepseek-v4`. Madison refuses ids whose model can change (`openrouter/auto`, presets), and the endings `:free`, `:online` and `:batch`.

**With `.env`:** `OPENROUTER_API_KEY` and `OPENROUTER_MODEL` win over the page. `MADISON_PROVIDER=openrouter` chooses OpenRouter at the start: the model then runs at once, and can only read until it passed its test.

**What goes where.** Your chats and the data of your ad accounts go to OpenRouter, and from there to a host that runs the model. Your account at OpenRouter says which hosts may get them, and whether they may keep or train on them: set that in its [privacy settings](https://openrouter.ai/settings/privacy). Codex runs the models of OpenRouter, in a folder of its own (`<data folder>/codex-openrouter`). No key and no chat goes from OpenAI to OpenRouter, or back.

**OpenRouter as a custom endpoint, from before.** With the switch on, a custom endpoint of the page with the address `https://openrouter.ai/…` becomes the provider OpenRouter, with its key and its model, and the model takes the test. An older chat of that endpoint ends: Madison asks you to start a new one, and its history goes nowhere. With the switch off again, the custom endpoint is there as before, until you save another choice in the page. An `OPENAI_BASE_URL` in `.env`, and another host of OpenRouter such as `eu.openrouter.ai`, stay custom endpoints, and can only read while the switch is on: Madison has no test for them. A chat goes on only at the host where it ran.

To stop, take `MADISON_OPENROUTER` (and `MADISON_PROVIDER=openrouter`, if it is there) out of `.env`, and run `docker compose up -d`. Madison then runs on Claude, until you choose another provider. **Settings** still shows a key that Madison keeps: **Remove saved key** deletes it there. Delete the key at OpenRouter too when you do not need it.

## Set it up without the browser

`scripts/setup` (and `npx @zernio/madison --yes` or `--terminal`, and `install.sh --yes` or `--terminal`) take the provider and its key from the environment, and write them in `.env`:

```sh
npx @zernio/madison --yes --provider codex --openai-api-key-file ~/openai-key.txt
```

| Flag                               | Or the variable    |
| ---------------------------------- | ------------------ |
| `--provider claude\|codex\|gemini` | `MADISON_PROVIDER` |
| `--openai-api-key-file <path>`     | `OPENAI_API_KEY`   |
|                                    | `GEMINI_API_KEY`   |

A key is never a plain argument: it would show in `ps` and in the shell history. A key of the environment counts only for the chosen provider: many shells export `OPENAI_API_KEY` for other work, and setup leaves that one out. A value that `.env` has already stays. `install.sh` takes `--provider` too (with `--yes` or `--terminal`), and passes the keys of the environment on to setup. On `codex` or `gemini` no Claude login is needed: a Claude key or token of the environment with the wrong form is left out with a note, and does not stop setup, `install.sh` or `madison install`. One given in a file still stops: it was given on purpose. `--web` takes none of them: the page asks.

## For the agent service

The web app gives the agent service the choice and the keys over its callback routes ([`docs/internals/agent-api.md`](https://github.com/zernio-dev/madison/blob/main/docs/internals/agent-api.md)). The service keeps them in memory only, and never logs them. `GET /health` reports the provider (chosen, running, which ones it can run, and which keys `.env` has) and the kind of Codex sign-in, never a value. The sign-in command names a folder of the computer, so only the authed `GET /codex-login` gives it.
