# The agent's own Linux user

The agent has a shell. What it reads, such as ad data and web pages, can try to misuse that shell. Two settings keep the service's keys away from it:

- `AGENT_USER`: Claude Code and its shell commands run as a Linux user of their own, not as the service's user.
- `AGENT_MCP_PROXY=on`: Claude Code reaches the MCP servers, Zernio included, through the agent service, with a temporary key. The real tokens stay in the service, and the service checks each call.

**Use both for the strongest setup.** The container image does, and adds a third user for the shell, so with Docker there is nothing to do: [`self-hosting.md`](self-hosting.md), "The agent's commands". Without Docker both are off, and the agent's shell can read what your user can read, the service's keys included. While the agent runs, every other user of the computer can see your Zernio key too. So run Madison on a computer that you share with nobody and that holds nothing the agent must not read, and use keys that you can revoke (the list below).

## Without Docker

The agent has a shell on your computer, and it runs as your user. Madison refuses a command that names its settings folder, the agent service's keys or the Zernio API. That is a check of the command's text, not a wall. Other commands can still get around it: the agent can open the local database, see the list of processes, and reach a file by another path. That includes the ChatGPT sign-in of Codex, in the service's data folder. So:

- Run Madison on a computer, or as a user, that holds nothing the agent must not read.
- Do not share that computer with people you do not trust. While the agent runs, your Zernio key is in the list of processes, where every user of the computer can see it.
- Use a Zernio key that you can revoke.

On a Linux server, `AGENT_USER` and `AGENT_MCP_PROXY` close most of this, as below.

## What `AGENT_USER` closes

The agent's user cannot read:

- the service's env file and its folder;
- the service's data folder: the database of the chats, the logs, and the login of Codex;
- the environment of the service's process;
- the home of the service's user, apart from what the agent needs.

Alone, this setting leaves the keys of the MCP servers open: Claude Code gets them, so the agent's commands can read them. `AGENT_MCP_PROXY` closes that.

The code is in [`apps/server/src/agent-user.ts`](https://github.com/zernio-dev/madison/blob/main/apps/server/src/agent-user.ts) and [`apps/server/src/agent-workspaces.ts`](https://github.com/zernio-dev/madison/blob/main/apps/server/src/agent-workspaces.ts).

- **Start:** the service starts each Claude Code process (chats, jobs, the check at the start, titles) with `sudo`, as the agent's user. The sudo rule goes from the service's user to the agent's user. The user that runs the shell commands has no rule of its own.
- **Environment:** an allow list. It has the switches of Claude Code, the locale, and the agent's own `HOME`, `USER`, `SHELL` and `PATH`. A name that can hold a secret, such as one with `TOKEN` or `KEY`, never passes. The Claude login is the one exception, and only in the setup of the container image.
- **MCP settings:** they go to Claude Code in a file that only the two users can read. The service deletes it when the process ends.
- **Files:** each chat has a plain folder that the agent's user owns, with no `.git`. The service keeps its own git worktree for each one, in its data folder, and the two exchange data only. The service takes in plain files under `CLAUDE.md`, `knowledge`, `assets` and `.claude/skills`. It refuses links, devices and git repositories by name, and then commits nothing.
- **Newer files on `main`:** the service knows from which commit each folder came, and brings the agent's copy up to date before it reads it. When `main` and a chat both changed one file, the service does not choose. The staged list of that chat stops until a person discards it, and the log names the file.
- **What is left over:** at its start, the service ends every process that the agent's user still has.
- **Jobs, with `AGENT_SHELL_USER`:** no job writes now, and every job reads the live checkout. The service still makes the jobs' folder, `<WORKTREES_DIR>/.jobs`, which the agent's user owns with mode `0700`; it stays empty. The service still refuses a chat's file tool a path into it, as a check, not a boundary. Jobs never get Bash. Codex runs as the service's user: in a job it reads its instructions and its files from the live checkout.

## What the MCP proxy does

The code is [`apps/server/src/mcp-proxy.ts`](https://github.com/zernio-dev/madison/blob/main/apps/server/src/mcp-proxy.ts). It needs `AGENT_USER`: the service does not start with the proxy and without that user.

- Each Claude Code process gets each HTTP server as an address of the service, with a random key of its own in place of the token. The key ends with the process, or after two days without use.
- The service sends a request on with the real token, and passes the answer back.
- Only the methods that Claude Code uses pass. Each tool call gets the same rules as Claude Code's own tool calls: a chat can stage an ad change and never confirm it, a job only reads, and the check at the start calls no tool. A refused call never reaches the server.
- The service reads each message, builds it again from the known fields, and sends on only that copy. It refuses names that another reader could take for a different one, a body that is not plain JSON in UTF-8 (400), and a body over 8 MB (413).
- So a shell command that uses such a key can do no more than a tool call of a chat.
- A tool call whose answer takes more than 300 seconds is cut.

**What stays open:**

- The other chats. The agent's commands can read and change the files of every chat, staged changes included, so read a change before you approve it. Without `AGENT_SHELL_USER` they can also read Claude's copies of all the conversations.
- The jobs: nothing is open now. No job writes or works in a folder of its own, so a chat has no job folder to reach.
- The git settings of the company folder, without `AGENT_SHELL_USER` and `AGENT_USER`. The shell commands can then change them, and the service's git reads them.
- The Claude login, without `AGENT_SHELL_USER`. The shell commands then run as the same user as Claude Code, and can read its login. The container image has a separate user for them.
- Madison's database, when it listens on the same computer with a password that can be guessed. With it, the agent could approve its own ad changes. Without Docker the steps of [`AGENTS.md`](https://github.com/zernio-dev/madison/blob/main/AGENTS.md) use the password `madison`. To use another one, put `MADISON_POSTGRES_PASSWORD` in a file `.env` next to `compose.yaml` before the first start of Postgres, run `chmod 600 .env`, and write the same password in `DATABASE_URL` in `web.env`. If Postgres has started before, change the password in Postgres too.
- A server that runs as a program on the computer (stdio) gets its token in its environment, and the agent's user can read it. The proxy covers HTTP servers only.
- The network. The agent's commands can use the internet, and can reach other programs that listen on the same computer. Each of those must check its own login.

## The check at the start

With `AGENT_USER`, the service runs these checks as that user before any Claude Code process starts. They test access only, and never read a file's contents.

- `sudo` works without a password.
- `/usr/bin/python3` is there. The service writes the folders of the chats with it.
- The agent's user cannot read the service's env file, data folder, Claude settings and environment.
- It owns the folder of the chats (`WORKTREES_DIR`) and can write in it.
- With `AGENT_SHELL_USER`: it owns the jobs' folder (`<WORKTREES_DIR>/.jobs`, which the service makes) and each `job-*` in it, none is a link, and none is open to its group or others. Nobody else may write in `WORKTREES_DIR`, the folder above. The line names the command that fixes it, such as `sudo -u <user> chmod 700 <folder>`. The shell's user cannot list or enter `.jobs`. At the start, the service also removes the jobs' folders that an older version left in `WORKTREES_DIR`: only folders named `job-` and a job id.
- It can read the agent's `CLAUDE.md` and `.claude/settings.json`, and the mirror of the code when there is one.
- Its Claude Code runs and has a login ([`claude-login.md`](claude-login.md)).
- Its git works in the company folder (git's `safe.directory`).
- In the home of the service's user, on the way to what the agent needs, nothing else is open to other users. The service closes such files itself, and does not start when it cannot.
- No file in the company folder that the agent's user can read looks like a secret (`.env*`, `*.pem`, `*credentials*`), unless git tracks it. The check does not search Madison's own folder, so keep the keys out of it, or closed to the agent's user.

When a check fails, the log says `FATAL agent user check failed`, with what is wrong, and the service stops. In the container image, the check of git and the search for files that look like secrets do not run, because only the service can enter the company folder. There, a missing login does not stop the service: the web app asks for it.

## Settings

| setting                   | default                                                                                                                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `AGENT_USER`              | unset: Claude Code runs as the service's user                                                                                                                                                                |
| `AGENT_HOME`              | `/home/$AGENT_USER`                                                                                                                                                                                          |
| `AGENT_CLAUDE_EXECUTABLE` | `$AGENT_HOME/.local/bin/claude`                                                                                                                                                                              |
| `AGENT_PATH`              | `$AGENT_HOME/.local/bin:/usr/local/bin:/usr/bin:/bin`. Never the service's own `PATH`, so Claude Code does not run the programs of the service's user. If `node` is in another folder, add that folder here. |
| `AGENT_RUN_DIR`           | `~/.local/share/madison-agent-run` of the service's user. Its group is the agent's, with mode 2750                                                                                                           |
| `AGENT_MCP_PROXY`         | unset or `off`: Claude Code gets the servers with their tokens                                                                                                                                               |
| `AGENT_SHELL_USER`        | unset: the user of Claude Code also runs the shell commands                                                                                                                                                  |
| `AGENT_CLAUDE_LOGIN`      | `own`: Claude Code uses the login of `AGENT_USER`. `service`: it gets the login from the service's environment. This needs `AGENT_SHELL_USER`                                                                |

The last two are for the container image. There `CLAUDE_CODE_SHELL_PREFIX=/app/agent-shell` starts each shell command as the shell's user. The hooks in the files of a chat (its `.claude/settings.json`, a skill) do not run. The two users share a group, and the service opens to it only the files of a chat that the agent may change. At the start, the service also checks, as the shell's user, that the keys, the data, the company folder and the home of Claude Code are closed, and that this user has no sudo rule.

## Without Docker

[`Dockerfile`](https://github.com/zernio-dev/madison/blob/main/Dockerfile), [`infra/docker/sudoers`](https://github.com/zernio-dev/madison/blob/main/infra/docker/sudoers) and [`infra/docker/agent-start`](https://github.com/zernio-dev/madison/blob/main/infra/docker/agent-start) are a complete example of the users, the rights and the sudo rule. On a server of your own you need the same parts: a new user for the agent, a sudo rule from the service's user to it, its own Claude Code and login, read access to the company folder and to the folder that the service merges for the agent (`<WORKTREES_DIR>-live`), the run folder, and a folder for the chats (`WORKTREES_DIR`) that the agent's user owns. The service makes the merged folder next to the folder for the chats. So the folder above both must let the service write and the agent's user enter. Give the agent's user no rights on Madison's own folder that it does not need: a file with keys there must stay closed to it. Then set `AGENT_USER` and `AGENT_MCP_PROXY=on`.

**The agent's user must not have a way to become another user:** no sudo rule of its own, and no group such as `sudo`, `wheel`, `docker` or the group of the service's user, which can often write in Madison's own folder. The check at the start does not test this. It finds most other mistakes, and then the service does not start. Add only the one sudo rule to your system: [`infra/docker/sudoers`](https://github.com/zernio-dev/madison/blob/main/infra/docker/sudoers) replaces the whole file of the image, so do not copy it.

Do this before your first chat. Chats from before the change do not go on after it: their files and Claude's copy of the conversation belong to the old user. So publish or discard every staged change first, and give the agent's user a new, empty folder for the chats (`WORKTREES_DIR`).
