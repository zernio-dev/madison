# The Claude login

Madison runs the Claude Code program (`claude`) that is installed on your computer. Claude Code uses its own login. Madison has no login of its own, and it never reads Claude Code's login files.

You can also give Claude Code a token or a key in an environment variable. The agent service then passes that variable on to Claude Code. Madison does not save it or log it.

## The rule

**A subscription login (Claude or ChatGPT) is for the one person who runs Madison. A team or a company uses an API key.** The same rule holds for every model provider ([model providers](model-providers.md)).

- An Anthropic API key is the recommended login, also for one person. Anthropic says that products built on the Agent SDK "should use API key authentication" ([Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview)). An API key is for "the customer's own authorized users", so a company's staff may share one install with it ([legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)).
- A subscription login or token (`claude auth login`, `claude setup-token`) is only for the one person who owns the subscription, on their own computer, for their own work. Anthropic allows "an end user ... signing in to the unmodified Claude Code binary with their own Claude subscription", and says that plan limits assume "ordinary, individual usage". Anthropic does not confirm this use for an app like Madison: if you need certainty, use an API key.
- Never share a subscription login or token. A team on one subscription is not allowed: "You may not share your Account login information" ([consumer terms](https://www.anthropic.com/legal/consumer-terms)).
- Log in only through Anthropic's own flow: `claude auth login` (which **Use your Claude subscription** in the page and `scripts/setup --claude-login` start for you), `/login` inside `claude`, or `claude setup-token`. Madison has no claude.ai login page of its own, and never collects, stores or reads a subscription token. The only field in its page is for an API key.

Anthropic's terms apply to your login: [legal and compliance](https://code.claude.com/docs/en/legal-and-compliance).

## Log in with your Claude subscription

For the one person who runs Madison, on a Madison in Docker.

### In the page

For a browser on the computer that runs Madison (`http://127.0.0.1:3000` or `http://localhost:3000`).

1. In the panel **Choose your model** (**Choose a model** on Monitoring opens it, and so does your first chat message), or in **Settings > Connections**, press **Use your Claude subscription**. A window opens with Anthropic's own login page, for Claude Code. If your browser blocks the window, the page has a button that opens it.
2. Log in at Anthropic, and authorize Claude Code. You can then close that window.
3. Madison checks the login with one short message to Claude. The row then says **Connected** by itself: press **Continue**. With no clear answer the page says that the login was not checked. It goes on too, or it has **Try again** when Claude refused a login before.

You have 10 minutes. **Cancel** stops the login, and so does leaving the page. If the login does not work, the page says why in one line, with **Try again**. The field for an API key stays there.

**How the login in the page works.** Madison starts the unmodified `claude auth login` in a small container of its own, `madison-claude-login`, as the user that runs Claude Code. The page opens the link that this program made. After the login, Anthropic sends your browser back to that program, at `http://localhost:<port>/callback` on your computer. The program gets the login from Anthropic and keeps it in its own file, on Madison's data volume.

- That last request passes through Madison's container, because the program listens only inside it. Madison passes on its address line only, with no cookie of your browser. It does not use, keep or log what is in it.
- The way back is open only while a login runs, on `127.0.0.1` only, for one request to `/callback`. At all other times nothing answers there.
- The container has no model key, no Zernio key and no database, and only the folder of the Claude login. Only the web app can start a login, for the signed-in owner, from Madison's own page.
- A hosted Madison does not have this login. It takes API keys only.

**The ports.** The program chooses its port, so the container has eight: 28470 to 28477. When another program uses one of them, `scripts/setup` takes eight others and writes them in `.env` (`MADISON_LOGIN_PORT_FIRST`, `MADISON_LOGIN_PORT_LAST`). If the container cannot start, `scripts/setup` and `npx @zernio/madison start` start Madison without it: use an API key, or the command below. With Docker Compose alone, that is `docker compose up -d --wait --scale claude-login=0`.

### In a terminal

For a Madison on another computer than your browser, such as a server, also through an SSH tunnel: Anthropic would send your browser back to your own computer, so the login in the page does not work there, and the page says so. One command, in a terminal on the computer that runs Madison:

| install                  | command                            |
| ------------------------ | ---------------------------------- |
| `npx @zernio/madison`    | `npx @zernio/madison claude-login` |
| a clone, or `install.sh` | `scripts/setup --claude-login`     |

1. The command starts Anthropic's own program, `claude auth login`, in the agent's container. It shows a link.
2. Open the link, log in at Anthropic, and copy the code that Anthropic shows.
3. Paste the code in the terminal. Madison then checks the login with one short message to Claude. The page goes on by itself.

Madison's code reads nothing of what you type.

### Both ways

Claude Code keeps the login in its own file, on Madison's data volume. Madison never reads that file. The login is not in a backup, so log in again after a restore.

An `ANTHROPIC_API_KEY` or a `CLAUDE_CODE_OAUTH_TOKEN` in `.env` wins over this login, and then the page does not offer it. The command asks before it turns that line off, with a `#` in front, and does it only after Claude answered with the new login. A key that is saved in the page wins too: the page says so, and has **Remove key**. If you stop the command before that, or Claude refuses the login, nothing in `.env` changes. You can run it again at any time.

## Which logins work

Any login that Claude Code accepts. All of them work for chats and for scheduled jobs.

| login                                   | how to set it up                                                                                                   |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Your Claude subscription                | in Docker, the page or the command above; else `claude auth login` (one person only)                               |
| A long-lived token of your subscription | `claude setup-token`, then set `CLAUDE_CODE_OAUTH_TOKEN` (one person only)                                         |
| An API key (recommended)                | set `ANTHROPIC_API_KEY`                                                                                            |
| Amazon Bedrock                          | set `CLAUDE_CODE_USE_BEDROCK=1` and your AWS credentials                                                           |
| Google Vertex AI                        | set `CLAUDE_CODE_USE_VERTEX=1`, `ANTHROPIC_VERTEX_PROJECT_ID`, `CLOUD_ML_REGION` and your Google Cloud credentials |

With Docker, put a key or a token of Anthropic in `.env`, and cloud credentials in `.env.claude` ([the Claude login](self-hosting.md#the-claude-login)). Without Docker, set the variables in the environment of the agent service, for example in its env file (`~/.config/madison-agentd/env`). Do not put them in `~/.claude/settings.json`: Madison starts Claude Code without your personal settings file.

Without Docker, commands that the agent runs can see these variables. In both cases, use a token or a key that you can revoke.

If you set more than one, Claude Code chooses. An API key wins over a subscription login or token, so with both set, Madison uses the key. The order is in [Anthropic's authentication page](https://code.claude.com/docs/en/authentication#authentication-precedence).

### A machine with no browser

Use `claude setup-token`. Anthropic's page says: "For CI pipelines, scripts, or other environments where interactive browser login isn't available, generate a one-year OAuth token with `claude setup-token`" ([authentication](https://code.claude.com/docs/en/authentication)).

1. Run `claude setup-token` on a computer with a browser, and approve it there.
2. The command prints the token. It does not save it.
3. Set it as `CLAUDE_CODE_OAUTH_TOKEN` for the agent service on the other machine. Keep it secret, like a password.

### With `AGENT_USER`

With `AGENT_USER` set, Claude Code runs as a separate Linux user (`docs/user/agent-user.md`). Tokens and keys in the service's environment do not reach it. Log in as that user instead: `sudo -u <agent user> -i claude`, then `/login`. A token or an API key in an environment variable does not work in this setup. For Bedrock, set `CLAUDE_CODE_USE_BEDROCK=1` in the service's env file, and put the AWS credentials and the region in the agent user's own `~/.aws`. Vertex is not supported in this setup, because its project and region variables do not reach that user.

### In the container image

The agent image ([`Dockerfile`](https://github.com/zernio-dev/madison/blob/main/Dockerfile), target `agent`) has no login, and no Claude Code: the service `claude-code` of `compose.yaml` gets that from Anthropic on the first start. Give it one of these in the container's environment: `ANTHROPIC_API_KEY` (recommended), or `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token`, for personal use by the one person who runs Madison, or cloud credentials for a team. Do not put it in an image. Or log in with your subscription, as above.

`compose.yaml` passes it from `.env` (or `.env.claude`, for a team) (`docs/user/self-hosting.md`), and starts the container as it must be started. Without compose, use `--cap-drop ALL --cap-add SETUID --cap-add SETGID` and a Docker volume on `/data`, and install Claude Code first as the service `claude-code` does. Without these, the image refuses to start.

Claude Code and the agent's commands are two Linux users there. The login goes from the service to Claude Code only. The agent's commands run without it, and cannot read it from Claude Code or from the service. `docs/user/self-hosting.md` ("The agent's commands") says what is closed and what stays open.

Two things to know:

- `docker compose exec agent claude auth login` does not help: that command runs as the service's user, and Claude Code runs as another one. `scripts/setup --claude-login` runs it as the right one.
- For Google Vertex, the key file that `GOOGLE_APPLICATION_CREDENTIALS` names must be readable for the user `claude` and for no other. A file that everybody can read is open to the agent's commands too.

## When there is no login that works

The agent service does not stop. Madison shows how to log in, and waits.

- **In the chat:** a card, "Log in to Claude", takes the place of the error. It has what the panel of the model has: the field for an Anthropic API key, and the login with your subscription. When a setting holds the wrong key, it gives the name of the setting, never the value.
- **The card goes on by itself** when the login works: the message that failed goes out again, once. After a reload it has **Send again** in its place. An image is the exception: the web page cannot send it again after a reload, so you attach it again. (A self-hosted Madison keeps the image on your computer and shows it in the chat; it only cannot resend it by itself.)
- **Scheduled jobs and routines wait** (on a Codex or a Gemini install, for its own login instead: see "The Claude login in Settings" below). The scheduler starts no routine. It does not ask again for a review of an old signal, or for new ideas: a later run asks for them. All other jobs go to the agent service, which keeps them in its queue. Work starts again after you log in. The first routine that meets an expired login does not wait, because only its failure shows that the login expired: open its chat, log in, and press **Send again**.
- **A review that you start by hand** is refused, and the message names the login of each runtime.

You log in on Anthropic's own page, through Claude Code, or you put a key or a token in `.env`.

## The Claude login in Settings (a self-hosted Madison)

The panel **Model provider** (**Change** in the row of the model) chooses Claude (the default), OpenAI or Gemini (`docs/user/model-providers.md`). With OpenAI chosen (in the panel, once it passed its start check, or `MADISON_PROVIDER=codex`) everything runs on Codex, and with Gemini on Gemini: chats, titles, jobs, rule drafts and the start check. Then no Claude login and no Claude Code are needed, and the rules of "When there is no login that works" above apply to the login of the runtime in place of the Claude login. The app asks for it at the first chat or review: for Codex, `OPENAI_API_KEY` or a key typed in the page, or a login of `codex login`; for Gemini, `GEMINI_API_KEY` or a key typed in the page. The app refuses the jobs started by hand, and holds the routines and the jobs that a sweep asks for again (the hourly triage of moved or stale signals), until the runtime has its login. Unlike on Claude, the agent service does not hold a job that the app asks for once: without the login it runs and fails. A chat that started on Claude before the switch stays on Claude, and still needs the Claude login.

The Claude row of Settings shows whether Claude is logged in, and has the field of the API key. It never shows a value.

The agent's Claude credential comes from `.env`: `ANTHROPIC_API_KEY` (recommended) or `CLAUDE_CODE_OAUTH_TOKEN`. `scripts/setup` asks for it (`docs/user/self-hosting.md`). With no credential in `.env` (or `.env.claude`), the app asks for an Anthropic API key at the first chat or review, and the Claude row of Settings takes one too. The key must be for one workspace: Madison does not save a key for the whole organization, because Anthropic wants a workspace named in each request of such a key, and Madison does not send one. Madison checks it with Anthropic (the list of models, which costs nothing), stores it encrypted with `MADISON_SECRET_KEY`, and shows only that a key is saved; Settings can replace or remove it. The agent asks the web app for it over its callback route, keeps it in memory, and gives it to Claude Code only. A credential in `.env` always wins, and then the agent does not ask. The page never takes a subscription token: to use a subscription, log in as "Log in with your Claude subscription" above says, or set `CLAUDE_CODE_OAUTH_TOKEN` in `.env`.

## The check

When the agent service starts, it asks `claude auth status` if there is a login. It reads only that answer, never the token.

- With a login, the log says which kind.
- With no login, the service stays up and reports that it needs one.
- When `claude` gives no clear answer, the log says so and the service works as usual.
- With `AGENT_USER` outside a container, the login is also part of the agent user check at start (`docs/user/agent-user.md`). That check still stops the service when it fails. In the container image the service stays up.

`claude auth status` does not test that the login still works. Claude Code finds an expired or wrong login when it answers a message. After that, each check sends Claude one short message, because only an answer proves that the login works. The service checks again by itself, at first after one minute, then less often, up to once an hour. The login with a subscription, in the page or with the command, checks at once. Without Docker, an open "Log in to Claude" step checks every 10 seconds.
