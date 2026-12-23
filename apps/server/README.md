# server: Madison's agent service

The agent service of a self-hosted Madison (`madison-agentd`). It runs the agent CLI (Claude Code by default, or Codex or
Gemini) for the chat and for the jobs that the scheduler sends. Only the web app and the scheduler call it. It is a Node
process with a Hono server on port 8787. The cloud does not use it: there, the workspace Worker runs the agent (`infra/worker/`).

[`docs/internals/agent-api.md`](../../docs/internals/agent-api.md) is its contract with the web app: the routes, the events, the tools and the settings.

## Layout

| path               | what it is                                                                                |
| ------------------ | ----------------------------------------------------------------------------------------- |
| `src/main.ts`      | the entry: it reads the settings, checks the agent's Linux user and starts the server     |
| `src/app.ts`       | the routes                                                                                |
| `src/agent.ts`     | the chat sessions                                                                         |
| `src/runtime/`     | one runtime for each model provider: Claude Code, Codex, Gemini                           |
| `src/jobs.ts`      | the jobs of the scheduler; their prompts come from `@madison/jobs` (`src/job-prompts.ts`) |
| `mcp-servers.json` | the MCP servers that every install has, with no secret in it                              |
| `scripts/`         | programs to run by hand on the computer of the service (`pnpm mcp-status`)                |
| `test/`            | the tests (`node --test`)                                                                 |

## Run and test

From the repo root, after `pnpm install`:

```sh
pnpm --filter @madison/server start       # needs the settings of AGENTS.md, "Run it"
pnpm --filter @madison/server test
pnpm --filter @madison/server typecheck
```

Every setting is in `packages/config/.env.schema`. [`docs/user/agent-user.md`](../../docs/user/agent-user.md) says why the agent
runs as a Linux user of its own.
