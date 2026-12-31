# Madison docs

## Use Madison

- [Run Madison on your own computer](user/self-hosting.md): the Docker setup, updates, and what the agent may do.
- [The Claude login](user/claude-login.md) and [the other model providers](user/model-providers.md) (OpenAI, Gemini).
- [The agent's own Linux user](user/agent-user.md): read it first when Madison runs without Docker.
- [Your own MCP servers](user/mcp-servers.md) (experimental).
- [Connect another program to Madison](user/connect-an-app.md), for example Claude Code.
- [Pictures and videos in the chat](user/chat-files.md).
- [Back up and restore](user/backup.md).
- [What each check does by default](user/check-defaults.md), and the setting that changes it.
- [Build your own on Zernio](internals/building-on-zernio.md), with a small working example.

An agent that installs or runs Madison starts with [`AGENTS.md`](../AGENTS.md).

## Work on Madison

- [`CONTRIBUTING.md`](../CONTRIBUTING.md): how to set up, test and send a change.
- [The agent service's API](internals/agent-api.md): the contract between `apps/server` and the web app.
- [The brain store](internals/brain-store.md): how the company's files are read, exported, imported and published.

## Operations

- [Release](operations/release.md): the number, the notes and the npm package.
- [Release notes](releases/), and [their template](releases/template.md).
